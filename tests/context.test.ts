import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { conditions, mealContext } from '../src/context.js';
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
