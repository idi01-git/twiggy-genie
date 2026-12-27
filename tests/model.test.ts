import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRestrictionsWithModel, extractIntent } from '../src/genie/model.js';
import { chat } from '../src/genie.js';

test('a conversational miss retries the same search filters without a cart mutation', async t => {
  const original = process.env;
  process.env = {...original, GENIE_API_KEY:'test-only', GENIE_MODEL:'openai/gpt-oss-20b'};
  t.after(() => {process.env = original;});
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices:[{message:{content:JSON.stringify({action:'browse',dish:'paneer tikka'})}}],
  }));
  const calls:string[] = [];
  const searches:Record<string,unknown>[] = [];
  const reply = await chat('I am daydreaming about a plate of paneer tikka', {}, {
    city:'Bengaluru', diet:'veg', allergens:['peanut'], budget:500,
  }, async (name, input) => {
    calls.push(name);
    if (name === 'view_cart') return {ok:true,cart:{items:[],total:0}};
    searches.push(input ?? {});
    return {ok:true,restaurants:searches.length === 1 ? [] : [
      {id:'R1',name:'Kitchen',dishes:[{id:'D1',name:'Paneer Tikka',price:240,eta_minutes:20}]},
    ]};
  });
  assert.equal(reply.kind,'suggestions');
  assert.deepEqual(calls,['view_cart','search_restaurants','search_restaurants']);
  assert.deepEqual(searches[1],{...searches[0],dish_name:'paneer tikka'});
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
  for (const message of ['me@example.com','1234567890','x'.repeat(401)]) {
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
