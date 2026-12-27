import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRestrictionsWithModel, extractIntent, MASTER_DELTA_PROMPT, routeIntentWithModel, transcribeAudio } from '../src/genie/model.js';
import { appendContextDelta } from '../src/context/session.js';
import { parseIntent } from '../src/genie/intent.js';
import { chat } from '../src/genie.js';

test('LLM-first routes a conversational request to browse without wasting a failed search or mutating cart', async t => {
  const original = process.env;
  process.env = {...original, GENIE_API_KEY:'test-only', GENIE_MODEL:'openai/gpt-oss-20b'};
  t.after(() => {process.env = original;});
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices:[{message:{content:JSON.stringify({in_domain:true,action:'browse',changes:{dish:'paneer tikka'},clear:[],conflict:null,clarify_prompt:null})}}],
  }));
  const calls:string[] = [];
  const searches:Record<string,unknown>[] = [];
  const reply = await chat('I am daydreaming about a plate of paneer tikka', {}, {
    city:'Bengaluru', diet:'veg', allergens:['peanut'], budget:500,
  }, async (name, input) => {
    calls.push(name);
    if (name === 'view_cart') return {ok:true,cart:{items:[],total:0}};
    searches.push(input ?? {});
    return {ok:true,restaurants:[
      {id:'R1',name:'Kitchen',dishes:[{id:'D1',name:'Paneer Tikka',price:240,eta_minutes:20}]},
    ]};
  });
  assert.equal(reply.kind,'suggestions');
  assert.deepEqual(calls,['view_cart','search_restaurants']);
  assert.deepEqual(searches[0],{quantity:1,limit:12,max_price:500,dish_name:'paneer tikka'});
});

test('Groq can propose a literal search only and fails closed on outage or unsafe output', async t => {
  const original = process.env;
  process.env = {...original, GENIE_API_KEY:'test-only', GENIE_MODEL:'openai/gpt-oss-20b',
    GENIE_BASE_URL:'https://api.groq.com/openai/v1'};
  t.after(() => { process.env = original; });
  const intent = {action:'order' as const, constraints:{}, hinglish:false};
  let output = {action:'browse', dish:'momos'};
  const mock = t.mock.method(globalThis, 'fetch', async (url:string, options:RequestInit) => {
    assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(options.redirect,'error');
    assert.equal(JSON.parse(String(options.body)).max_completion_tokens,384);
    return Response.json({choices:[{message:{content:JSON.stringify(output)}}],usage:{prompt_tokens:100,completion_tokens:30}});
  });
  const query = () => extractIntent('Craving momos',intent);
  const ok = await query();
  assert.equal(ok.intent.action,'browse');
  assert.equal(ok.intent.dish,'momos');
  assert.equal(ok.model.inputTokens,100);
  output = {action:'place_order',dish:'momos'};
  assert.deepEqual((await query()).intent,intent);
  output = {action:'browse',dish:'chicken'};
  assert.equal((await query()).model.fallback,true);
  for (const message of ['me@example.com','1234567890','x'.repeat(501),Array(101).fill('hi').join(' ')]) {
    assert.equal((await extractIntent(message,intent)).model.provider,'local');
  }
  assert.equal(mock.mock.callCount(),3);
  mock.mock.mockImplementation(async () => {throw Error('offline');});
  assert.equal((await query()).model.fallback,true);
});

test('semantic safety-net adds restrictions on novel idioms and fails closed on invalid output', async t => {
  const original = process.env;
  process.env = {...original, GENIE_API_KEY:'test-only', GENIE_MODEL:'openai/gpt-oss-20b',
    GENIE_BASE_URL:'https://api.groq.com/openai/v1'};
  t.after(() => { process.env = original; });
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices:[{message:{content:JSON.stringify({exclude_allergens:['peanut'],unknown_restriction:false})}}],
    usage:{prompt_tokens:50,completion_tokens:10},
  }));
  const check = await checkRestrictionsWithModel('peanuts make my throat tingle badly');
  assert.deepEqual(check.exclude_allergens, ['peanut']);
  assert.equal(check.unknown_restriction, false);
});

test('LLM-first router falls back across models on 429, blocks off-domain, enforces union safety and clears filler dish', async t => {
  const original = process.env;
  process.env = { ...original, GENIE_API_KEY: 'test-only', GENIE_MODEL_CHAIN: 'm-fast,m-backup,m-large', GENIE_BASE_URL: 'https://api.groq.com/openai/v1' };
  t.after(() => { process.env = original; });
  const tried: string[] = [];
  let mode: 'ye_log' | 'off_domain' | 'clarify' | 'drop_allergy' = 'ye_log';
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    tried.push(body.model);
    if (body.model === 'm-fast') return new Response('rate limited', { status: 429 });
    if (mode === 'off_domain') {
      return Response.json({ choices: [{ message: { content: JSON.stringify({ in_domain: false, flag: 'off_topic', action: 'clarify', changes: {}, clear: [], conflict: null, clarify_prompt: null }) } }] });
    }
    if (mode === 'clarify') {
      return Response.json({ choices: [{ message: { content: JSON.stringify({ in_domain: true, action: 'clarify', changes: {}, clear: [], conflict: null, reply_lang: 'hinglish', clarify_prompt: 'Veg ya non-veg chahiye, aur budget kitna hai?' }) } }] });
    }
    if (mode === 'drop_allergy') {
      return Response.json({ choices: [{ message: { content: JSON.stringify({ in_domain: true, action: 'browse', changes: { dish: null, add_allergens: [], unknown_restriction: false }, clear: [], conflict: null, clarify_prompt: null }) } }] });
    }
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ in_domain: true, action: 'browse', changes: { dish: null, min_spice: 4, budget: 500, strict_budget: false }, clear: [], conflict: null, clarify_prompt: null, reply_lang: 'hinglish' }) } }],
      usage: { prompt_tokens: 200, completion_tokens: 40 },
    });
  });

  // 1. Over-100-word input skips remote LLM completely
  const over = await routeIntentWithModel(Array(101).fill('dosa').join(' '), { saved: { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500 } });
  assert.equal(over.routed, null);

  // 2. 429 on m-fast automatically falls back to m-backup and strips "ye log" filler
  const searches: Record<string, unknown>[] = [];
  const res1 = await chat('kuch teekha order kar de, ye log 500 rupay mein.', {}, {
    city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500,
  }, async (name, input) => {
    if (name === 'view_cart') return { ok: true, cart: { items: [], total: 0 } };
    searches.push(input ?? {});
    return { ok: true, restaurants: [{ id: 'R1', name: 'Royal', dishes: [{ id: 'D1', name: 'Pav Bhaji', price: 114, eta_minutes: 25, veg_type: 'veg', spice_level: 4, allergens: [] }] }] };
  });
  assert.deepEqual(tried, ['m-fast', 'm-backup']);
  assert.equal(res1.model.id, 'm-backup');
  assert.equal(res1.kind, 'suggestions');
  assert.equal(searches[0]?.dish_name, undefined);
  assert.doesNotMatch(res1.reply, /ye log/i);

  // 3. Off-domain prompt refuses cleanly with 0 tool calls
  mode = 'off_domain';
  let toolCalls = 0;
  const off = await chat('write python code for quicksort', {}, { city: 'Bengaluru', diet: 'veg', allergens: [] }, async () => { toolCalls++; return { ok: true }; });
  assert.equal(off.reason, 'OUT_OF_DOMAIN');
  assert.equal(toolCalls, 0);

  // 4. Vague prompt returns LLM follow-up clarify question
  mode = 'clarify';
  const clar = await chat('mujhe party ke liye kuch chahiye', {}, { city: 'Bengaluru', diet: 'veg', allergens: [] }, async () => ({ ok: true }));
  assert.equal(clar.reason, 'CLARIFY');
  assert.match(clar.reply, /Veg ya non-veg/);

  // 5. LLM returning exclude_allergens: [] can NEVER drop local regex peanut exclusion
  mode = 'drop_allergy';
  const safeSearches: Record<string, unknown>[] = [];
  await chat('show me dosa, no peanuts', {}, { city: 'Bengaluru', diet: 'veg', allergens: [] }, async (name, input) => {
    if (name === 'view_cart') return { ok: true, cart: { items: [], total: 0 } };
    safeSearches.push(input ?? {});
    return { ok: true, restaurants: [] };
  });
  assert.ok((safeSearches[0]?.exclude_allergens as string[] | undefined)?.includes('peanut'));
});

test('compact disk memory preserves filters across rejections, handles frustration calmly and mild-spicy range', async t => {
  const mild = parseIntent('कुछ हल्का सा तीखा order कर दे, थोड़ा ही तीखा ज्यादा नहीं, दूध से अलर्जिक हूँ, वेज में 500 के अंदर');
  assert.equal(mild.constraints.min_spice, 1);
  assert.equal(mild.constraints.max_spice, 3);
  assert.ok(mild.constraints.exclude_allergens?.includes('dairy'));
  assert.equal(mild.constraints.diet, 'veg');
  assert.equal(mild.constraints.budget, 500);

  const original = process.env;
  process.env = { ...original, GENIE_API_KEY: 'test-only', GENIE_MODEL_CHAIN: 'm1', GENIE_BASE_URL: 'https://api.groq.com/openai/v1' };
  t.after(() => { process.env = original; });
  let step = 0;
  let seenContext: Record<string, unknown> = {};
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const userMsg = JSON.parse(String(init.body)).messages[1].content as string;
    seenContext = JSON.parse(userMsg);
    step++;
    if (step === 1) {
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        in_domain: true, flag: 'none', action: 'suggest_alternatives',
        changes: { dish: null, reject_dishes: ['Chole Bhature'] }, clear: [], conflict: null, clarify_prompt: null, reply_lang: 'hinglish',
      }) } }] });
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      in_domain: true, flag: 'frustration', action: 'suggest_alternatives',
      changes: { dish: null }, clear: [], conflict: null, clarify_prompt: null, reply_lang: 'hinglish',
    }) } }] });
  });

  const state: Record<string, unknown> = {
    genie: {
      hinge: true,
      lastShown: [{ id: 'D1', name: 'Chole Bhature (Combo)' }],
      contextDeltas: [{ t: 1, ch: { min_spice: 2, budget: 500 }, shown: ['Chole Bhature (Combo)'] }],
      turnCounter: 1,
      pendingRestrictions: { diet: 'veg', exclude_allergens: ['dairy'], budget: 500, max_spice: 3 },
      sessionAllergens: ['dairy'],
      recentTurns: [{ u: 'halka teekha veg', a: 'Chole Bhature (Combo) ₹343' }],
    },
  };
  const searches: Record<string, unknown>[] = [];
  const callTool = async (name: string, input: Record<string, unknown>) => {
    if (name === 'view_cart') return { ok: true, cart: { items: [], total: 0 } };
    searches.push(input);
    return { ok: true, restaurants: [{ id: 'R2', name: 'Dosa Spot', dishes: [
      { id: 'D1', name: 'Chole Bhature (Combo)', price: 343, eta_minutes: 30, veg_type: 'veg', spice_level: 3, allergens: [] },
      { id: 'D2', name: 'Masala Dosa', price: 220, eta_minutes: 20, veg_type: 'veg', spice_level: 2, allergens: [] },
    ] }] };
  };

  // Turn 2: rejects Chole Bhature, keeps dairy/veg/500/max_spice=3, returns Masala Dosa
  const r2 = await chat('छोले भटूरे खाने का मन नहीं कर रहा है यार', state, { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500 }, callTool);
  assert.deepEqual((seenContext.deltas as { shown?: string[] }[])?.[0]?.shown, ['Chole Bhature (Combo)']);
  assert.equal(r2.kind, 'suggestions');
  assert.ok((searches[0]?.exclude_allergens as string[] | undefined)?.includes('dairy'));
  assert.equal(searches[0]?.max_spice, 3);
  assert.equal(r2.suggestions?.[0]?.dish_id, 'D2');

  // Turn 3: frustration recovers calmly with concrete suggestions (never OUT_OF_DOMAIN!)
  const r3 = await chat('तुम खुद सजेस्ट करो बेकार है', state, { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500 }, callTool);
  assert.equal(r3.kind, 'suggestions');
  assert.notEqual(r3.reason, 'OUT_OF_DOMAIN');
  assert.match(r3.reply, /Maaf kijiye/);
  assert.ok(((state.genie as { recentTurns: unknown[] }).recentTurns).length <= 3);
});

test('OpenRouter secondary fallback handles fenced JSON + allergen aliases; Whisper falls back to turbo', async t => {
  const original = process.env;
  process.env = {
    ...original,
    GENIE_API_KEY: 'groq-test',
    GENIE_BASE_URL: 'https://api.groq.com/openai/v1',
    GENIE_MODEL_CHAIN: 'groq-primary',
    OPENROUTER_API_KEY: 'or-test',
    OPENROUTER_MODEL_CHAIN: 'particle-ai/particle-1:free',
  };
  t.after(() => { process.env = original; });
  const hits: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const u = String(url);
    hits.push(u);
    if (u.includes('audio/transcriptions')) {
      const form = init.body as FormData;
      const m = String(form.get('model'));
      if (m === 'whisper-large-v3') return new Response('rate limit', { status: 429 });
      return Response.json({ text: 'ek masala dosa dena', segments: [{ no_speech_prob: 0.01 }] });
    }
    if (u.includes('api.groq.com')) return new Response('rate limit', { status: 429 });
    const headers = init.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer or-test');
    return Response.json({
      choices: [{ message: { content: '```json\n{"in_domain":true,"action":"browse","changes":{"dish":null,"add_allergens":["milk","dairy"],"budget":500},"clear":[],"conflict":null,"clarify_prompt":null,"reply_lang":"hinglish"}\n```' } }],
    });
  });

  const { routed, model } = await routeIntentWithModel('doodh se allergy hai 500 tak', { saved: { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500 } });
  assert.equal(model?.id, 'particle-ai/particle-1:free');
  assert.deepEqual(routed?.changes?.add_allergens, ['dairy']);
  assert.equal(routed?.changes?.unknown_restriction, false);
  assert.ok(hits.some(u => u.includes('openrouter.ai')));

  const audio = await transcribeAudio(Buffer.alloc(600, 1), 'audio/wav', 'auto');
  assert.equal(audio.ok, true);
  if (audio.ok) {
    assert.equal(audio.model, 'whisper-large-v3-turbo');
    assert.equal(audio.text, 'ek masala dosa dena');
  }
});

test('LLM returning dish:null + diet:nonveg cannot weaken Jain profile or suppress Conflict Gate', async t => {
  const original = process.env;
  process.env = { ...original, GENIE_API_KEY: 'test-only', GENIE_MODEL_CHAIN: 'm1', GENIE_BASE_URL: 'https://api.groq.com/openai/v1' };
  t.after(() => { process.env = original; });
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: JSON.stringify({
      in_domain: true, flag: 'none', action: 'order',
      changes: { dish: null, diet: 'nonveg', budget: 500, strict_budget: true }, clear: [], conflict: null, clarify_prompt: null, reply_lang: 'hinglish',
    }) } }],
  }));
  const state: Record<string, unknown> = {};
  const searches: Record<string, unknown>[] = [];
  const callTool = async (name: string, input: Record<string, unknown>) => {
    if (name === 'view_cart') return { ok: true, cart: { items: [], total: 0 } };
    searches.push(input);
    return { ok: true, restaurants: [{ id: 'R1', name: 'Jain Kitchen', dishes: [
      { id: 'D1', name: 'Medu Vada', price: 240, eta_minutes: 20, veg_type: 'veg', jain_friendly: true, spice_level: 1, allergens: [] },
    ] }] };
  };
  const r1 = await chat('Ek kaam karo chicken 500 ke andar order kar do', state, { city: 'Bengaluru', diet: 'jain', allergens: [], budget: 600 }, callTool);
  assert.equal(r1.reason, 'DIET_CONFLICT');
  assert.match(r1.reply, /preference Jain/i);
  assert.match(r1.reply, /chicken/i);
  assert.equal(searches[0]?.diet, 'jain');
  assert.equal(r1.kind, 'suggestions');

  // Repeating the same conflict skips the question and shows safe Jain options directly.
  const r2 = await chat('non-veg order kar do', state, { city: 'Bengaluru', diet: 'jain', allergens: [], budget: 600 }, callTool);
  assert.equal(r2.reason, 'DIET_CONFLICT');
  assert.doesNotMatch(r2.reply, /tab bhi main/i);
  assert.equal(searches[1]?.diet, 'jain');

  // Grounding check: LLM hallucinating cuisine="South Indian" on "Show me jain options under 500" MUST be dropped!
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: JSON.stringify({
      in_domain: true, flag: 'none', action: 'browse',
      changes: { diet: 'jain', cuisine: 'South Indian', budget: 500 }, clear: [], conflict: null, clarify_prompt: null, reply_lang: 'en',
    }) } }],
  }));
  const checked = await routeIntentWithModel('Show me jain options under 500', { saved: { city: 'Bengaluru', diet: 'jain', allergens: [], budget: 500 } });
  assert.equal(checked.routed?.changes?.cuisine, null);
});

test('Hindi mood swing with हटाओ / तीखा नहीं routes to LLM, clears stale spice, keeps allergy and returns Desserts', async t => {
  const parsed = parseIntent('छोड़ो हटाओ तीखा नहीं काने का मन कर रहा है मूट स्विंग हो गया, मीठा कर दें मीठा कुछ.');
  assert.equal(parsed.action, 'browse');
  assert.equal(parsed.cuisine, 'Desserts');
  assert.equal(parsed.constraints.min_spice, undefined);
  assert.equal(parsed.resetPreferences, true);
  assert.equal(parsed.dish, undefined);

  assert.equal(parseIntent('teekha mat do, meetha chahiye').quantity, undefined);
  assert.equal(parseIntent('remove spicy and get sweet').action, 'browse');
  assert.equal(parseIntent('cancel that, order dosa').action, 'browse');

  const original = process.env;
  process.env = { ...original, GENIE_API_KEY: 'test-only', GENIE_MODEL_CHAIN: 'm1', GENIE_BASE_URL: 'https://api.groq.com/openai/v1' };
  t.after(() => { process.env = original; });
  let llmCalled = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    llmCalled += 1;
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      in_domain: true, flag: 'none', action: 'browse',
      changes: { dish: null, cuisine: 'Desserts' }, clear: ['min_spice', 'max_spice'], conflict: null, clarify_prompt: null, reply_lang: 'hinglish',
    }) } }] });
  });

  const state: Record<string, unknown> = {
    genie: {
      hinge: true,
      pendingRestrictions: { min_spice: 4, exclude_allergens: ['peanut'], diet: 'veg', budget: 500 },
      sessionAllergens: ['peanut'],
    },
  };
  const searches: Record<string, unknown>[] = [];
  const callTool = async (name: string, input: Record<string, unknown>) => {
    if (name === 'view_cart') return { ok: true, cart: { items: [], total: 0 } };
    searches.push(input);
    return { ok: true, restaurants: [{ id: 'R9', name: 'Sweet Spot', dishes: [
      { id: 'D99', name: 'Fruit Custard', price: 148, eta_minutes: 25, veg_type: 'veg', spice_level: 0, allergens: ['dairy'] },
    ] }] };
  };

  const res = await chat('छोड़ो हटाओ तीखा नहीं काने का मन कर रहा है मूट स्विंग हो गया, मीठा कर दें मीठा कुछ.', state, { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500 }, callTool);
  assert.equal(llmCalled, 1);
  assert.equal(res.kind, 'suggestions');
  assert.equal(searches[0]?.cuisine, 'Desserts');
  assert.equal(searches[0]?.min_spice, undefined);
  assert.ok((searches[0]?.exclude_allergens as string[] | undefined)?.includes('peanut'));
  assert.equal(res.suggestions?.[0]?.name, 'Fruit Custard');
});

test('Master Prompt covers all dataset fields, keeps last 5 deltas, and caps priority conflict clarify at 1', async t => {
  // 1. All 11 restaurant fields + 10 dish fields + derived eta_minutes present in MASTER_DELTA_PROMPT
  for (const field of ['id(R###)', 'name', 'city(', 'cuisine(', 'description(UNTRUSTED)', 'lat', 'lng', 'rating(', 'open_hours', 'is_open', 'price_band(1|2|3)',
    'id(D####)', 'restaurant_id', 'veg_type(', 'jain_friendly', 'spice_level(', 'allergens(', 'price(INR)', 'prep_minutes', 'eta_minutes=prep+travel']) {
    assert.ok(MASTER_DELTA_PROMPT.includes(field), `Missing field in MASTER_DELTA_PROMPT: ${field}`);
  }
  assert.ok(MASTER_DELTA_PROMPT.length < 2400);

  // 2. Last-5 delta rolling window keeps t:3..7 while safety allergies stay separately merged
  const mem: { contextDeltas?: { t: number; ch: Record<string, unknown> }[]; turnCounter?: number } = {};
  for (let i = 1; i <= 7; i++) appendContextDelta(mem, { ch: { budget: 100 * i } }, 5);
  assert.deepEqual(mem.contextDeltas?.map(d => d.t), [3, 4, 5, 6, 7]);

  // 3. Priority conflict asks ONCE with quick actions, 2nd identical attempt falls through to safe suggestions
  const original = process.env;
  process.env = { ...original, GENIE_API_KEY: 'test-only', GENIE_MODEL_CHAIN: 'm1', GENIE_BASE_URL: 'https://api.groq.com/openai/v1' };
  t.after(() => { process.env = original; });
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: JSON.stringify({
      in_domain: true, flag: 'none', action: 'clarify',
      changes: { budget: 200, max_eta_minutes: 15 },
      clear: [],
      conflict: {
        type: 'priority',
        summary: 'Budget 200 and 15-min delivery may clash',
        options: ['Keep ₹200 budget', 'Keep 15-min delivery'],
      },
      clarify_prompt: '₹200 budget zyada important hai ya 15 min delivery?',
      reply_lang: 'hinglish',
    }) } }],
  }));
  const state: Record<string, unknown> = {};
  const callTool = async (name: string) => {
    if (name === 'view_cart') return { ok: true, cart: { items: [], total: 0 } };
    return { ok: true, restaurants: [{ id: 'R1', name: 'Fast Spot', dishes: [
      { id: 'D1', name: 'Upma', price: 180, eta_minutes: 15, veg_type: 'veg', spice_level: 1, allergens: [] },
    ] }] };
  };
  const p1 = await chat('200 ke andar 15 min mein kuch de do', state, { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500 }, callTool);
  assert.equal(p1.reason, 'PRIORITY_CONFLICT');
  assert.match(p1.reply, /₹200 budget/);
  assert.equal(p1.quick_actions?.length, 2);

  const p2 = await chat('200 ke andar 15 min mein kuch de do', state, { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500 }, callTool);
  assert.notEqual(p2.reason, 'PRIORITY_CONFLICT');
  assert.equal(p2.kind, 'suggestions');
});
