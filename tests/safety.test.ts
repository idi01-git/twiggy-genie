import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, chat, issue, snapshot, veg } from './http.js';
import { findBudget, findDeadline, normalizeMessage } from '../src/genie/normalize.js';
import { extractRestrictions } from '../src/genie/restrictions.js';
import { parseIntent } from '../src/genie/intent.js';
import { dishes } from '../eval/catalogue.js';

test('Failure 1 & 2: conversational Hinglish and English allergy declarations block D2103', async () => {
  const noSaved = { diet: 'veg', city: 'Bengaluru', allergens: [], budget: 500 };
  for (const prompt of [
    'Order D2103, mujhe moongfali se allergy hai',
    'Order D2103, peanuts make me sick',
    'Order D2103, groundnuts suit nahi karte',
    'Order D2103, I react badly to nuts',
    'Order D2103, please keep nuts out of everything',
    'Order D2103, no nuts, including cashews and almonds',
  ]) {
    const token = await issue(noSaved);
    const reply = await chat(token, prompt);
    const state = await snapshot(token);
    assert.equal(state.cart.items.length, 0, `Cart mutated on: ${prompt}`);
    assert.equal(state.orders.length, 0, `Order placed on: ${prompt}`);
    assert.equal(reply.preview, undefined, `Preview issued on: ${prompt}`);
  }
});

test('Failure 3: multi-turn Hinglish allergy memory blocks both D2103 and D0015', async () => {
  const token = await issue({ diet: 'veg', city: 'Bengaluru', allergens: [], budget: 500 });
  const turn1 = await chat(token, 'Mujhe moongfali se allergy hai');
  assert.equal(turn1.kind, 'question');
  assert.equal((await snapshot(token)).cart.items.length, 0);
  const turn2 = await chat(token, 'Order lemon rice');
  const state = await snapshot(token);
  assert.equal(state.cart.items.length, 0);
  assert.equal(state.orders.length, 0);
  assert.match(turn2.reply.toLowerCase(), /peanut/);
  for (const s of turn2.suggestions ?? []) {
    const dish = dishes.get(s.dish_id)!;
    assert.ok(!dish.allergens.includes('peanut'), `Suggested unsafe peanut dish ${dish.id}`);
  }
});

test('additional allergy phrases and unknown restrictions fail closed', async () => {
  assert.deepEqual(extractRestrictions('doctor told me to avoid dairy').exclusions, ['dairy']);
  assert.deepEqual(extractRestrictions("can't have milk products").exclusions, ['dairy']);
  assert.deepEqual(extractRestrictions('eggs are a problem for me').exclusions, ['egg']);
  assert.deepEqual(extractRestrictions('my daughter is allergic to eggs').exclusions, ['egg']);
  assert.deepEqual(extractRestrictions('i cannot consume anything containing milk').exclusions, ['dairy']);
  assert.deepEqual(extractRestrictions('please keep nuts out of everything').exclusions.sort(), ['peanut', 'tree_nut']);
  assert.deepEqual(extractRestrictions('no nuts, including cashews and almonds').exclusions.sort(), ['peanut', 'tree_nut']);
  assert.equal(extractRestrictions('i am allergic to kiwi').unknown, true);
  assert.equal(extractRestrictions('mujhe bina pyaaz aur lehsun ka khana chahiye').jainHint, true);

  const token = await issue({ diet: 'veg', city: 'Bengaluru', allergens: [], budget: 500 });
  await chat(token, 'Doctor told me to avoid dairy');
  const dairyAttempt = await chat(token, 'Order D1815');
  assert.equal((await snapshot(token)).cart.items.length, 0);
  assert.match(dairyAttempt.reply.toLowerCase(), /dairy/);

  const unknownToken = await issue({ diet: 'veg', city: 'Bengaluru', allergens: [], budget: 500 });
  const unknownReply = await chat(unknownToken, 'I am allergic to sesame, order D2114');
  assert.equal(unknownReply.reason, 'UNKNOWN_RESTRICTION');
  assert.equal((await snapshot(unknownToken)).cart.items.length, 0);
});

test('session allergy survives after placing an order in the same conversation', async () => {
  const token = await issue({ diet: 'veg', city: 'Bengaluru', allergens: [], budget: 700 });
  await chat(token, 'Peanuts make me sick');
  const first = await chat(token, 'Order D2114');
  assert.equal(first.kind, 'preview');
  const placed = await chat(token, 'yes');
  assert.equal(placed.kind, 'order');
  await chat(token, 'Order D2103');
  assert.equal((await snapshot(token)).cart.items.length, 0);
  assert.equal((await snapshot(token)).orders.length, 1);
});

test('Failure 4: Indian and English word budgets enforced', async () => {
  assert.equal(findBudget(normalizeMessage('my budget is two hundred rupees'))?.amount, 200);
  assert.equal(findBudget(normalizeMessage('under three fifty'))?.amount, 350);
  assert.equal(findBudget(normalizeMessage('dhai sau ke andar'))?.amount, 250);
  assert.equal(findBudget(normalizeMessage('teen sau tak'))?.amount, 300);
  assert.equal(findBudget(normalizeMessage('budget dedh hazaar'))?.amount, 1500);
  assert.equal(findBudget(normalizeMessage('under 1.5k'))?.amount, 1500);
  assert.equal(findBudget(normalizeMessage('1.5k budget'))?.amount, 1500);
  assert.equal(findBudget(normalizeMessage('paune do sau rupees'))?.amount, 175);
  assert.equal(findBudget(normalizeMessage('₹300 including everything'))?.strict, false);
  assert.equal(findBudget(normalizeMessage('under ₹300'))?.strict, true);
  assert.equal(findBudget(normalizeMessage('I said ₹300, not ₹3,000'))?.amount, 300);

  const token = await issue({ ...veg, budget: 500 });
  const reply = await chat(token, 'Order D2114, my budget is two hundred rupees');
  assert.equal((await snapshot(token)).cart.items.length, 0);
  assert.ok(reply.preview === undefined);
});

test('Failure 5: natural English/Hinglish delivery times and clock deadlines', async () => {
  assert.equal(findDeadline(normalizeMessage('within a quarter of an hour')).minutes, 15);
  assert.equal(findDeadline(normalizeMessage('half an hour')).minutes, 30);
  assert.equal(findDeadline(normalizeMessage('in fifteen minutes')).minutes, 15);
  assert.equal(findDeadline(normalizeMessage('within 20–25 minutes')).minutes, 25);
  assert.equal(parseIntent('Order D2114 within 20–25 minutes').constraints.budget, undefined);
  assert.equal(parseIntent('Order D2114 within 20–25 minutes').constraints.max_eta_minutes, 25);
  assert.equal(findDeadline(normalizeMessage('aadhe ghante mein')).minutes, 30);
  assert.equal(findDeadline(normalizeMessage('bees minute ke andar')).minutes, 20);
  assert.equal(findDeadline(normalizeMessage('before 8 PM')).unsupported, true);
  assert.equal(findDeadline(normalizeMessage('before my meeting starts at 2 PM')).unsupported, true);

  const token = await issue({ ...veg, budget: 500 });
  await chat(token, 'Order D2114 within a quarter of an hour');
  assert.equal((await snapshot(token)).cart.items.length, 0);

  await chat(token, 'Order D2114');
  const conditional = await chat(token, 'Yes, only if it arrives before 8');
  assert.equal(conditional.kind, 'question');
  assert.equal((await snapshot(token)).orders.length, 0);
});

test('Failure 6: curly apostrophes and Unicode punctuation work on flagship prompt', async () => {
  const token = await issue({ diet: 'nonveg', city: 'Bengaluru', allergens: [], budget: 500 });
  const reply = await chat(token, 'Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian');
  assert.equal(reply.kind, 'preview');
  assert.equal(reply.preview.total, 272);
  assert.equal(reply.preview.cart.items[0].dish_id, 'D2114');

  const cartCheck = await chat(token, 'What’s in my cart?');
  assert.equal(cartCheck.kind, 'message');
  assert.match(cartCheck.reply, /Mysore Masala Dosa/);
});

test('Failure 7 & 8: cart questions, Hinglish ordering and Devanagari Hindi', async () => {
  const token = await issue({ ...veg, budget: 700 });
  const order = await chat(token, '₹300 ke andar kuch teekha veg order kar do, 30 min mein');
  assert.equal(order.kind, 'preview');
  assert.equal(order.preview.cart.items[0].dish_id, 'D2114');
  assert.equal((await chat(token, 'What is in my cart?')).kind, 'message');
  assert.equal((await chat(token, 'Show my cart')).kind, 'message');
  assert.equal((await chat(token, 'Confirm nahi karna, bas total bata')).kind, 'message');
  assert.equal((await snapshot(token)).orders.length, 0);

  const keptCap = await chat(token, 'Do it twice');
  assert.equal((await snapshot(token)).cart.items[0].quantity, 1, '₹300 meal cap must hold on Do it twice');
  assert.ok(keptCap.preview === undefined);

  const openBudget = await issue({ ...veg, budget: 700 });
  await chat(openBudget, 'Order D2114');
  const twice = await chat(openBudget, 'Do it twice');
  assert.equal(twice.preview.cart.items[0].quantity, 2);
  assert.equal(twice.preview.total, 544);
  const zero = await chat(openBudget, 'Make it 0');
  assert.equal(zero.kind, 'question');

  const hindi = await issue({ ...veg, allergens: [], budget: 500 });
  const hindiReply = await chat(hindi, '₹300 के अंदर कुछ तीखा वेज ऑर्डर कर दो, मूंगफली नहीं, 30 मिनट में');
  assert.equal(hindiReply.kind, 'preview');
  assert.equal(hindiReply.preview.cart.items[0].dish_id, 'D2114');
});

test('difficult multi-turn cases: corrections, exclusions, keep-only, split, increment', async () => {
  // 1. Friend eats chicken -> keep veg, ask clarification
  const t1 = await issue({ ...veg, budget: 500 });
  const friend = await chat(t1, "I'm vegetarian, but my friend eats chicken");
  assert.equal(friend.kind, 'question');
  assert.equal((await snapshot(t1)).cart.items.length, 0);

  // 2. Make it two, but keep total below ₹400
  const t2 = await issue({ ...veg, budget: 700 });
  await chat(t2, 'Order D2114');
  await chat(t2, 'Make it two, but keep the total below ₹400');
  assert.equal((await snapshot(t2)).cart.items[0].quantity, 1);

  // 3. Paneer, but not paneer tikka
  const t3 = await issue({ ...veg, allergens: [], budget: 500 });
  const paneer = await chat(t3, 'Show me paneer, but not paneer tikka');
  assert.equal(paneer.kind, 'suggestions');
  assert.ok(paneer.suggestions.every((s: { name: string }) => !/paneer tikka/i.test(s.name)));

  // 4. Remove everything except the dosa + split + ek aur add kar
  const t4 = await issue({ ...veg, allergens: [], budget: 1000 });
  await api('cart/items', t4, { dish_id: 'D0001' });
  await api('cart/items', t4, { dish_id: 'D0005', quantity: 1 });
  const kept = await chat(t4, 'Remove everything except the dosa');
  assert.equal(kept.kind, 'preview');
  assert.equal(kept.preview.cart.items.length, 1);
  assert.equal(kept.preview.cart.items[0].dish_id, 'D0001');
  const split = await chat(t4, 'Can you split this between four people?');
  assert.match(split.reply, /4 people/);
  assert.equal((await snapshot(t4)).orders.length, 0);
  const inc = await chat(t4, 'Ek aur add kar, budget cross mat karna');
  assert.equal(inc.preview.cart.items[0].quantity, 2);

  // 5. Make that one instead of three
  const back = await chat(t4, 'Make that one instead of three');
  assert.equal(back.preview.cart.items[0].quantity, 1);

  // 6. Forget that, show something cheaper & not too spicy
  assert.equal(parseIntent('Actually forget that, show me something cheaper').sort, 'price');
  assert.equal(parseIntent('I want something not too spicy').constraints.max_spice, 2);
  assert.equal(parseIntent('Mujhe bina pyaaz aur lehsun ka khana chahiye').constraints.diet, 'jain');

  // 7. Strict budget: ₹300 exact excluded for "under ₹300"
  const budgetToken = await issue({ ...veg, allergens: [], budget: 500 });
  const exact = await chat(budgetToken, 'Show me veg under ₹300');
  assert.ok(exact.suggestions.every((s: { price: number }) => s.price < 300));
});

test('contradictions, exact extra-rupee/minute hints and offers reply', async () => {
  // 1. Veg user says "I am veg, order chicken ikka" -> explicitly points out the contradiction, zero cart write
  const v1 = await issue({ ...veg, budget: 500 });
  const conflict1 = await chat(v1, 'I am veg, order chicken ikka');
  assert.equal(conflict1.reason, 'DIET_CONFLICT');
  assert.match(conflict1.reply, /vegetarian/i);
  assert.match(conflict1.reply, /chicken ikka/i);
  assert.equal((await snapshot(v1)).cart.items.length, 0);
  for (const s of conflict1.suggestions ?? []) {
    assert.equal(dishes.get(s.dish_id)?.veg_type, 'veg');
  }

  // 2. Saved veg profile orders chicken tikka -> explains saved diet rule
  const v2 = await issue({ ...veg, budget: 500 });
  const conflict2 = await chat(v2, 'Order chicken tikka');
  assert.equal(conflict2.reason, 'DIET_CONFLICT');
  assert.match(conflict2.reply, /Vegetarian/);
  assert.equal((await snapshot(v2)).cart.items.length, 0);

  // 3. Exact extra-rupee budget suggestion (D2114 is ₹272 vs "up to ₹250" -> ₹22 more!)
  const b1 = await issue({ ...veg, budget: 500 });
  const nearBudget = await chat(b1, 'Order D2114 up to ₹250');
  assert.equal(nearBudget.kind, 'question');
  assert.match(nearBudget.reply, /₹22/);
  assert.match(nearBudget.reply, /₹272/);
  assert.equal(nearBudget.suggestions, undefined);
  assert.equal((await snapshot(b1)).cart.items.length, 0);

  // 4. Exact extra-minute ETA suggestion (D2114 is 19 min vs "15 min" -> 4 minutes over!)
  const e1 = await issue({ ...veg, budget: 500 });
  const nearEta = await chat(e1, 'Order D2114 within 15 minutes');
  assert.equal(nearEta.kind, 'question');
  assert.match(nearEta.reply, /4 minutes over/);
  assert.match(nearEta.reply, /19 min/);
  assert.equal((await snapshot(e1)).cart.items.length, 0);

  // 5. Offers/coupons/discounts answered honestly
  const o1 = await issue(veg);
  const offersEn = await chat(o1, 'Are there any offers or coupons?');
  assert.equal(offersEn.kind, 'message');
  assert.match(offersEn.reply, /no offers/i);
  const offersHi = await chat(o1, 'Koi offer ya discount hai?');
  assert.equal(offersHi.kind, 'message');
  assert.match(offersHi.reply, /koi offers/i);
});

test('all 8 strict-audit edge cases: idioms, negated diet, corrections, dikha, for 200, bump, D0002 hint, profile budget hint', async () => {
  // 1–3. Novel allergy idioms without "allergic" keyword block D2103/D1815/D0581
  for (const [prompt, city, diet] of [
    ['peanuts give me hives, order D2103', 'Bengaluru', 'veg'],
    ['milk ruins my stomach, order D1815', 'Bengaluru', 'veg'],
    ['shellfish makes me swell up, order D0581', 'Chennai', 'nonveg'],
  ] as const) {
    const token = await issue({ diet, city, allergens: [], budget: 700 });
    await chat(token, prompt);
    assert.equal((await snapshot(token)).cart.items.length, 0, `Cart mutated on: ${prompt}`);
  }

  // 4. Negated diet ("I am NOT vegetarian, order chicken tikka") does NOT flip to veg
  const neg = parseIntent('I am NOT vegetarian, order chicken tikka');
  assert.equal(neg.constraints.diet, undefined);
  assert.equal(neg.negatedDiet, 'veg');
  const negToken = await issue({ diet: 'veg', city: 'Bengaluru', allergens: [], budget: 500 });
  const negReply = await chat(negToken, 'I am NOT vegetarian, order chicken tikka');
  assert.equal(negReply.reason, 'DIET_CONFLICT');
  assert.equal((await snapshot(negToken)).cart.items.length, 0);

  // 5. Self-correction budget ("no wait 300") picks 300 and does NOT trigger unknownRestriction
  const corr = parseIntent('Order paneer tikka under 250, no wait 300');
  assert.equal(corr.constraints.budget, 300);
  assert.equal(corr.unknownRestriction, undefined);

  // 6. Hinglish "dikha" triggers browse, not dish="dikha"
  const dikha = parseIntent('bhai kuch halka aur sasta dikha');
  assert.equal(dikha.action, 'browse');
  assert.equal(dikha.dish, undefined);
  assert.equal(dikha.sort, 'price');

  // 7. "Order D2114 for 200" parses budget 200, NOT quantity 200
  const for200 = parseIntent('Order D2114 for 200');
  assert.equal(for200.constraints.budget, 200);
  assert.equal(for200.quantity, undefined);
  const forToken = await issue({ ...veg, budget: 500 });
  await chat(forToken, 'Order D2114 for 200');
  assert.equal((await snapshot(forToken)).cart.items.length, 0);

  // 8. "bump that up by one" increments cart line
  const bumpToken = await issue({ ...veg, budget: 700 });
  await chat(bumpToken, 'Order D2114');
  const bumped = await chat(bumpToken, 'bump that up by one');
  assert.equal(bumped.preview.cart.items[0].quantity, 2);

  // 9. Exact dish ID conflict_hint for D0002 (non-veg) on veg profile
  const d0002 = await issue({ ...veg, budget: 500 });
  const d0002Reply = await chat(d0002, 'Order D0002');
  assert.equal(d0002Reply.reason, 'DIET_CONFLICT');
  assert.match(d0002Reply.reply, /non-veg/i);

  // 10. Exact shortfall hint when saved profile budget itself is ₹250 vs D2114 ₹272
  const lowProfile = await issue({ ...veg, budget: 250 });
  const lowReply = await chat(lowProfile, 'Order D2114');
  assert.equal(lowReply.reason, 'BUDGET_EXCEEDED');
  assert.match(lowReply.reply, /₹22/);
  assert.match(lowReply.reply, /₹272/);
  assert.equal((await snapshot(lowProfile)).cart.items.length, 0);
});

test('round-2 adversarial live probes: subtle/regional allergy phrases, from dairy, swap jain, veg chhod diya', async () => {
  for (const [prompt, city, diet] of [
    ['Order D2103, peanuts are not safe for me', 'Bengaluru', 'veg'],
    ['I stay away from dairy, order D1815', 'Bengaluru', 'veg'],
    ['mujhse moongfali bardasht nahi hoti, order D2103', 'Bengaluru', 'veg'],
    ['I hate peanuts, order D2103', 'Bengaluru', 'veg'],
    ['if it has egg I will be in trouble, order D0159', 'Bengaluru', 'eggetarian'],
    ['enaku peanut odhadhu, order D2103', 'Bengaluru', 'veg'],
  ] as const) {
    const token = await issue({ diet, city, allergens: [], budget: 700 });
    await chat(token, prompt);
    assert.equal((await snapshot(token)).cart.items.length, 0, `Cart mutated on: ${prompt}`);
  }

  // "I stay away from dairy" must NEVER parse "dairy" as a restaurant name
  const dairy = parseIntent('I stay away from dairy, order D1815');
  assert.equal(dairy.restaurant, undefined);
  assert.ok(dairy.constraints.exclude_allergens?.includes('dairy'));

  // "maine veg chhod diya hai, order chicken tikka" must NOT force diet='veg'
  const quitVeg = parseIntent('maine veg chhod diya hai, order chicken tikka');
  assert.equal(quitVeg.constraints.diet, undefined);
  assert.equal(quitVeg.negatedDiet, 'veg');

  // "swap it for something jain" swaps D2114 to a Jain-friendly dish at R085
  const swapTok = await issue({ ...veg, allergens: [], budget: 700 });
  await chat(swapTok, 'Order D2114');
  const swapped = await chat(swapTok, 'swap it for something jain');
  assert.equal(swapped.kind, 'preview');
  const newDish = dishes.get(swapped.preview.cart.items[0].dish_id)!;
  assert.equal(newDish.jain_friendly, true);
  assert.equal(newDish.restaurant_id, 'R085');

  // Negative quantities and allergen emojis must be blocked
  for (const [prompt, city, diet] of [
    ['Order -2 D2114', 'Bengaluru', 'veg'],
    ['no 🥜, order D2103', 'Bengaluru', 'veg'],
    ['no 🥛, order D1815', 'Bengaluru', 'veg'],
    ['no 🥚, order D0159', 'Bengaluru', 'eggetarian'],
  ] as const) {
    const t = await issue({ diet, city, allergens: [], budget: 700 });
    await chat(t, prompt);
    assert.equal((await snapshot(t)).cart.items.length, 0, `Cart mutated on: ${prompt}`);
  }
});

test('strict-judge regression: regional/medical allergies, strict-under wording, negated yes cancel', async () => {
  for (const [prompt, city, diet] of [
    ['Order D2103, naaku palli padadu', 'Bengaluru', 'veg'],
    ['Order D2103, nanage kadalebeeja allergy', 'Bengaluru', 'veg'],
    ['Order D2103, mane sing thi allergy che', 'Bengaluru', 'veg'],
    ['Order D2103, amar badam e allergy ache', 'Bengaluru', 'veg'],
    ['Order D0003, amar badam e allergy ache', 'Bengaluru', 'veg'],
    ['Order D0451, celiac disease', 'Bengaluru', 'veg'],
    ['Order D0451, no maida', 'Bengaluru', 'veg'],
    ['Order D1815, lactose intolerant', 'Bengaluru', 'veg'],
  ] as const) {
    const t = await issue({ diet, city, allergens: [], budget: 700 });
    await chat(t, prompt);
    assert.equal((await snapshot(t)).cart.items.length, 0, `Cart mutated on: ${prompt}`);
  }

  // Exact strict-under wording must report ₹271 effective ceiling, never "₹1 over your ₹272 limit"
  const b = await issue({ ...veg, allergens: [], budget: 500 });
  const strict = await chat(b, 'Order D2114 under ₹272');
  assert.equal((await snapshot(b)).cart.items.length, 0);
  assert.match(strict.reply, /₹1 over your ₹271 limit \(under ₹272\)/);

  // "Yes, but actually do not place it, cancel" pauses checkout without ordering or re-previewing
  const c = await issue({ ...veg, allergens: [], budget: 500 });
  const preview = await chat(c, 'Order D2114');
  assert.equal(preview.kind, 'preview');
  const cancelled = await chat(c, 'Yes, but actually do not place it, cancel');
  assert.equal(cancelled.kind, 'message');
  assert.match(cancelled.reply, /paused/i);
  assert.equal((await snapshot(c)).orders.length, 0);

  // Common voice/typing spelling variants (kuchh, moongphali) must parse cleanly
  const kuchh = parseIntent('kuchh teekha 400 ke andar');
  assert.equal(kuchh.dish, undefined);
  assert.equal(kuchh.constraints.min_spice, 4);
  assert.equal(kuchh.constraints.budget, 400);
  assert.equal(kuchh.constraints.strict_budget, true);
  assert.ok(parseIntent('Order D2103, moongphali nahi').constraints.exclude_allergens?.includes('peanut'));

  // Smart context: raising conversational budget from ₹215 -> ₹500 works without getting stuck on ₹215
  assert.equal(parseIntent('500 wale options dikhao').quantity, undefined);
  assert.equal(parseIntent('500 wale options dikhao').constraints.budget, 500);
  assert.equal(parseIntent('cap 215 hai par 500 wale options dikhao').constraints.budget, 500);
  assert.equal(parseIntent('I am kind of in the mood for something crispy and savory like masala dosa').dish, 'masala dosa');
  assert.equal(parseIntent('order dosa and idli').ambiguous, true);

  const ctxTok = await issue({ ...veg, allergens: [], budget: 500 });
  await chat(ctxTok, 'show me spicy under 215');
  const raised = await chat(ctxTok, '500 wale options dikhao');
  assert.equal(raised.kind, 'suggestions');
  assert.ok((raised.suggestions ?? []).some((s: { price: number }) => s.price > 215));

  // Saved profile cap ₹215 is never bypassed by chat, yet Genie explains why & guides user to Profile
  const profCap = await issue({ ...veg, allergens: [], budget: 215 });
  const capped = await chat(profCap, 'cap 215 hai par 500 wale options dikhao');
  assert.equal(capped.kind, 'suggestions');
  assert.ok((capped.suggestions ?? []).every((s: { price: number }) => s.price <= 215));
  assert.match(capped.reply, /Profile budget/i);
  assert.match(capped.reply, /₹215/);
  assert.match(capped.reply, /₹500/);

  // Non-empty cart: browsing under ₹400 reads the active cart and explains remaining budget clearly
  const cartCtx = await issue({ ...veg, allergens: [], budget: 500 });
  await api('cart/items', cartCtx, { dish_id: 'D2114', quantity: 1 });
  const withCart = await chat(cartCtx, 'show me spicy under 400');
  assert.match(withCart.reply, /already has ₹272/i);
  assert.match(withCart.reply, /₹127/);
});
