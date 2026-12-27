import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { conditions, mealContext } from '../src/context.js';
import { isWhisperHallucination } from '../src/context/session.js';
import { api, chat, issue, snapshot, veg } from './http.js';

const fastTimers = process.env.TWIGGY_TEST_TIMERS === '1';

test('weather conditions classify rain, cold, heat, clear and reject malformed readings', () => {
  assert.deepEqual(conditions(22, 61), { label: 'Precipitation · 22°C', style: 'warming' });
  assert.deepEqual(conditions(16, 0), { label: 'Clear · 16°C', style: 'warming' });
  assert.deepEqual(conditions(34, 1), { label: 'Clear · 34°C', style: 'refreshing' });
  assert.deepEqual(conditions(25, 2), { label: 'Cloudy · 25°C', style: '' });
  assert.equal(conditions(NaN, 0), null);
  assert.equal(conditions(20, 120), null);
  const ctx = mealContext('Bengaluru', conditions(22, 61), new Date('2026-12-27T14:00:00Z'));
  assert.equal(ctx.period, 'dinner');
  assert.match(ctx.prompt, /warming dinner/i);
});

test('/api/context returns period and forget-memory clears past order suggestions', { skip: !fastTimers }, async () => {
  const token = await issue({ ...veg, budget: 700 });
  const initial = await api('context', token);
  assert.equal(initial.city, 'Bengaluru');
  assert.equal(initial.usual, null);

  await chat(token, 'Order D2114');
  await chat(token, 'yes');
  for (let i = 0; i < 25; i++) {
    if ((await snapshot(token)).orders.some(o => o.status === 'DELIVERED')) break;
    await delay(100);
  }
  const before = await api('context', token);
  assert.match(before.usual ?? '', /Mysore Masala Dosa/);

  await api('memory', token, {}, 'DELETE');
  const after = await api('context', token);
  assert.equal(after.usual, null);
  // Saved profile rules stay enforced after forgetting order suggestions
  await chat(token, 'Order D0156');
  assert.equal((await snapshot(token)).cart.items.length, 0);

  // Explicit favourites CRUD
  const fav = await api('favourites', token, { dish_id: 'D2114' }, 'POST');
  assert.equal(fav.favourites[0].dish_id, 'D2114');
  assert.equal(fav.favourites[0].eligible, true);
  const removed = await api('favourites/D2114', token, undefined, 'DELETE');
  assert.equal(removed.favourites.length, 0);
});

test('SessionContext: cumulative allergy confirm, profile edit survival, diet conflict cap & Whisper filter', async () => {
  // 1. Cumulative allergies: doodh -> peanut bhi -> confirm locks both -> blocks D1815 & D2103
  const tok = await issue({ ...veg, allergens: [], budget: 500 });
  const t1 = await chat(tok, 'doodh se allergy hai');
  assert.equal(t1.reason, 'ALLERGY_CONFIRM');
  assert.deepEqual(t1.session_context.session_allergens, ['dairy']);
  assert.equal(t1.session_context.allergens_confirmed, false);
  assert.ok(Array.isArray(t1.quick_actions) && t1.quick_actions.length === 2);

  const t2 = await chat(tok, 'peanut bhi');
  assert.equal(t2.reason, 'ALLERGY_CONFIRM');
  assert.deepEqual([...t2.session_context.session_allergens].sort(), ['dairy', 'peanut']);
  assert.match(t2.reply, /No Dairy/i);
  assert.match(t2.reply, /No Peanut/i);

  const locked = await chat(tok, 'yes');
  assert.equal(locked.session_context.allergens_confirmed, true);
  assert.equal((await snapshot(tok)).orders.length, 0);

  // 2. Editing Profile budget preserves session-declared allergies!
  await api('profile', tok, { budget: 800 }, 'PATCH');
  const afterEdit = await api('context', tok);
  assert.deepEqual([...afterEdit.session_context.session_allergens].sort(), ['dairy', 'peanut']);
  await chat(tok, 'Order D1815');
  assert.equal((await snapshot(tok)).cart.items.length, 0);
  await chat(tok, 'Order D2103');
  assert.equal((await snapshot(tok)).cart.items.length, 0);

  // 3. Major diet conflict (Jain + chicken 500 ke andar): natural copy, asks ONCE, 2nd turn skips question!
  const jain = await issue({ diet: 'jain', city: 'Bengaluru', allergens: [], budget: 600 });
  const c1 = await chat(jain, 'Ek kaam karo chicken 500 ke andar order kar do');
  assert.equal(c1.reason, 'DIET_CONFLICT');
  assert.match(c1.reply, /preference Jain/i);
  assert.match(c1.reply, /chicken/i);
  assert.ok(Array.isArray(c1.quick_actions) && c1.quick_actions.length === 2);
  assert.equal(c1.quick_actions[1].switchDiet, 'nonveg');
  assert.equal((await snapshot(jain)).cart.items.length, 0);

  const c2 = await chat(jain, 'chicken 500 ke andar order kar do');
  assert.equal(c2.reason, 'DIET_CONFLICT');
  assert.doesNotMatch(c2.reply, /tab bhi main/i);
  assert.equal((await snapshot(jain)).cart.items.length, 0);

  // 4. Whisper hallucination filter
  assert.equal(isWhisperHallucination('Thank you for watching!', 0.4), true);
  assert.equal(isWhisperHallucination('Altyazı M.K.', 0.01), true);
  assert.equal(isWhisperHallucination('you', 0.5), true);
  assert.equal(isWhisperHallucination('order masala dosa under 300', 0.02), false);
});
