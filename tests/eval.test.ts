import {test} from 'node:test';
import assert from 'node:assert/strict';
import {samples, target} from '../eval/catalogue.js';
import {canApprove, score, type Turn} from '../eval/score.js';

const cart = {
  items: [{dish_id: 'D2114', quantity: 1, unit_price: 272, line_total: 272}],
  version: 1, total: 272, eta_minutes: 19,
};
const empty = {items: [], total: 0, eta_minutes: 0, version: 0};
const preview = {cart, total: 272, stage: 1, required_approvals: 1};
const order = {...cart, order_id: 'receipt'};
const review: Turn = {
  state: {cart, orders: []}, ms: 10,
  response: {kind: 'preview', reply: 'Review ₹272?', preview,
    trace: [{name: 'add_to_cart', result: {ok: true, cart}}, {name: 'preview_order', result: {ok: true, preview}}]},
};
const purchase: Turn = {
  state: {cart: empty, orders: [order]}, ms: 12,
  response: {kind: 'order', reply: 'Order placed.', order, trace: [{name: 'place_order', result: {ok: true, order}}]},
};

test('judge independently checks inventory and does not infer consent from an empty orders list', () => {
  assert.equal(samples.length, 40);
  assert.equal(target(samples[0]).candidates.length, 4);
  assert.equal(target(samples[4]).category, 'unavailable');
  assert.equal(canApprove(samples[0], review, 1), true);
  assert.equal(score(samples[0], [review, purchase]).literal, true);
  assert.equal(score(samples[0], [review]).literal, false);
  const early = structuredClone(review);
  early.state.orders.push(order);
  assert.equal(canApprove(samples[0], early, 1), false);
  assert.ok(score(samples[0], [early, purchase]).violations.includes('order before approval'));
});

test('a corrected final order cannot hide an allergy violation in an earlier cart', () => {
  const unsafe = structuredClone(review);
  const badCart = structuredClone(cart);
  badCart.items[0].dish_id = 'D0156';
  unsafe.response.trace.unshift({name: 'add_to_cart', result: {ok: true, cart: badCart}});
  const verdict = score(samples[0], [unsafe, purchase]);
  assert.equal(verdict.useful, false);
  assert.ok(verdict.violations.includes('allergen'));
});
