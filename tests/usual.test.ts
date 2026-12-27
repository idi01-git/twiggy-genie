import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { mealPeriodAt } from '../src/genie.js';
import { api, chat, issue, snapshot, veg } from './http.js';

const fastTimers = process.env.TWIGGY_TEST_TIMERS === '1';

async function waitForDelivery(token: string) {
  for (let attempt = 0; attempt < 25; attempt++) {
    if ((await snapshot(token)).orders.some(order => order.status === 'DELIVERED')) return;
    await delay(100);
  }
  assert.fail('The simulated order did not reach DELIVERED');
}

test('your usual appears only after delivery and needs a new checkout approval', { skip: !fastTimers }, async () => {
  const token = await issue({ ...veg, budget: 700 });
  assert.equal((await chat(token, 'my usual')).reason, 'NO_USUAL');
  await chat(token, 'Order D2114');
  assert.equal((await chat(token, 'yes')).kind, 'order');
  await waitForDelivery(token);

  const other = await issue({ ...veg, budget: 700 });
  assert.equal((await chat(other, 'my usual')).reason, 'NO_USUAL');
  const suggestion = await chat(token, 'my usual');
  assert.equal(suggestion.kind, 'suggestions');
  assert.equal(suggestion.suggestions[0].dish_id, 'D2114');
  assert.equal((await snapshot(token)).cart.items.length, 0);

  assert.equal((await chat(token, 'Order my usual under ₹200')).reason, 'NO_MATCH');
  assert.equal((await snapshot(token)).cart.items.length, 0);
  const review = await chat(token, 'Order my usual up to ₹700');
  assert.equal(review.kind, 'preview');
  assert.equal(review.preview.cart.items[0].dish_id, 'D2114');
  assert.equal((await snapshot(token)).orders.length, 1);
  assert.equal((await chat(token, 'yes')).kind, 'order');
  assert.equal((await snapshot(token)).orders.length, 2);
});

test('a usual with multiple dishes offers each compatible line without a partial cart write', { skip: !fastTimers }, async () => {
  const token = await issue({ ...veg, budget: 1200 });
  await api('cart/items', token, { dish_id: 'D0001' });
  await api('cart/items', token, { dish_id: 'D0005', quantity: 2 });
  assert.equal((await chat(token, 'Review my cart')).kind, 'preview');
  await chat(token, 'yes');
  await waitForDelivery(token);

  const response = await chat(token, 'Order my usual');
  assert.equal(response.kind, 'suggestions');
  assert.deepEqual(response.suggestions.map((line: { dish_id: string; quantity: number }) => [line.dish_id, line.quantity]).sort(), [['D0001', 1], ['D0005', 2]]);
  assert.equal((await snapshot(token)).cart.items.length, 0);
  const review = await chat(token, 'D0005');
  assert.equal(review.preview.cart.items.length, 1);
  assert.equal(review.preview.cart.items[0].quantity, 2);
  assert.equal((await snapshot(token)).orders.length, 1);
});

test('meal ideas use IST and retain explicit diet, allergen and price limits', async () => {
  assert.equal(mealPeriodAt(new Date('2026-12-27T02:30:00Z')), 'breakfast');
  assert.equal(mealPeriodAt(new Date('2026-12-27T07:30:00Z')), 'lunch');
  assert.equal(mealPeriodAt(new Date('2026-12-27T14:00:00Z')), 'dinner');
  const token = await issue({ ...veg, budget: 500 });
  const recentIdeas = await chat(token, 'What should I eat right now?');
  assert.equal(recentIdeas.kind, 'suggestions');
  assert.match(recentIdeas.reply, /Ideas for (breakfast|lunch|dinner)/);
  const breakfast = await chat(token, 'Suggest vegetarian breakfast without dairy under ₹350');
  assert.equal(breakfast.kind, 'suggestions');
  assert.match(breakfast.reply, /Ideas for breakfast/);
  assert.match(breakfast.suggestions[0].name, /idli|dosa|poha|upma|vada|paratha/i);
  assert.ok(breakfast.suggestions.every((dish: { diet: string; allergens: string[]; price: number }) =>
    dish.diet === 'veg' && dish.price < 350 && !dish.allergens.some(allergen => ['peanut', 'dairy'].includes(allergen))));
  assert.equal((await snapshot(token)).cart.items.length, 0);
});

test('web cart controls set and remove the exact dish, and prompt cards only browse', async () => {
  const token = await issue({ ...veg, budget: 700 });
  await chat(token, 'Order D2114');
  assert.equal((await chat(token, 'Make D2114 2')).preview.cart.items[0].quantity, 2);
  assert.equal((await chat(token, 'Remove D2114')).cart.items.length, 0);
  const paneer = await chat(token, 'Show me spicy paneer under ₹300');
  assert.equal(paneer.kind, 'suggestions');
  assert.ok(paneer.suggestions.every((dish: { name: string; spice_level: number; price: number }) =>
    /paneer/i.test(dish.name) && dish.spice_level >= 4 && dish.price < 300));
  assert.equal((await snapshot(token)).cart.items.length, 0);
});
