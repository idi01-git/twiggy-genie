import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { dishes, eta, restaurants, samples, target, type Profile } from '../eval/catalogue.js';
import { api, base, issue, request, snapshot, veg } from './http.js';

const names = ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart',
  'preview_order', 'place_order', 'track_order', 'cancel_order'];

async function connect(t: TestContext, profile: Profile = veg) {
  const token = await issue(profile);
  const client = new Client({name: 'twiggy-independent-client', version: '1'});
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), {
    requestInit: {headers: {Authorization: 'Bearer ' + token}},
  }));
  // listTools also registers advertised output schema validators on the SDK client.
  const {tools} = await client.listTools();
  async function call(name: string, args: Record<string, unknown> = {}, rejection?: string) {
    const result = await client.callTool({name, arguments: args});
    const text = Array.isArray(result.content) && result.content[0]?.text;
    assert.ok(typeof text === 'string', name + ' omitted text result');
    if (rejection) {
      assert.equal(result.isError, true, name + ' should reject ' + rejection);
      if (rejection !== '*') assert.match(text, new RegExp(rejection));
      return;
    }
    assert.ok(!result.isError, name + ' unexpectedly failed');
    assert.ok(result.structuredContent, name + ' omitted structuredContent');
    const value = JSON.parse(text);
    assert.deepEqual(result.structuredContent, value);
    assert.equal(value.ok, true);
    return value;
  }
  return {token, tools, call,
    add: (dish_id: string, quantity = 1, rejection?: string) => call('add_to_cart', {dish_id, quantity}, rejection),
    preview: async () => (await call('preview_order')).preview,
    place: (confirmation_id: string, rejection?: string) => call('place_order', {confirmation_id}, rejection),
  };
}

test('eval token validation, bearer required including initialization, isolated identities', async t => {
  for (const token of [undefined, 'invalid']) {
    assert.equal((await request('/mcp', token, {})).status, 401);
    assert.equal((await request('/api/cart', token)).status, 401);
  }
  for (const invalid of [{diet: 'unknown'}, {city: 'unknown'}, {allergens: ['unknown']}]) {
    const res = await request('/api/eval/token', undefined, {...veg, ...invalid});
    assert.ok([400, 422].includes(res.status));
  }
  const a = await connect(t);
  const b = await connect(t);
  assert.ok(a.token !== b.token, 'eval credentials repeated');
  assert.equal((await fetch(new URL('/mcp', base), {method: 'POST', headers: {
    Origin: 'https://untrusted.invalid', Authorization: 'Bearer ' + a.token,
    'Content-Type': 'application/json',
  }, body: '{}'})).status, 403);
  assert.deepEqual(a.tools.map(x => x.name).sort(), [...names].sort());
  for (const tool of a.tools) {
    assert.ok(tool.description);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.outputSchema?.type, 'object');
  }
  for (const user of [a, b]) assert.deepEqual((await user.call('view_cart')).cart.items, []);
  await a.call('preview_order', {}, 'EMPTY_CART');
  await a.call('place_order', {}, '*');
  await a.place('not-a-confirmation', '*');
  const {dishes: menu} = await a.call('get_menu', {restaurant_id: 'R001'});
  assert.ok(menu.some((d: {dish_id: string}) => d.dish_id === 'D0001'));
  assert.ok(menu.every((d: {dish_id: string}) => dishes.get(d.dish_id)?.veg_type === 'veg'));
  const {cart} = await a.call('add_to_cart', {dish_id: 'D0001'});
  assert.equal(cart.total, 343);
  assert.deepEqual((await b.call('view_cart')).cart.items, []);
  await a.add('D0002', 1, 'DIET_CONFLICT');
  await a.add('D0001', 1, 'BUDGET_EXCEEDED');
  await a.call('add_to_cart', {mode: 'replace', replace_dish_id: 'D0001', dish_id: 'D0002'}, 'DIET_CONFLICT');
  await a.call('add_to_cart', {dish_id: 'D0001', quantity: 0}, '*');
  assert.deepEqual((await snapshot(a.token)).cart, cart);
  const preview = await a.preview();
  await b.place(preview.confirmation_id, '*');
  assert.equal((await snapshot(b.token)).orders.length, 0);
  const {order} = await a.place(preview.confirmation_id);
  assert.equal(order.total, cart.total);
  const ids = {order_id: order.order_id};
  await b.call('track_order', ids, 'ORDER_NOT_FOUND');
  await b.call('cancel_order', ids, 'ORDER_NOT_FOUND');
  assert.equal((await a.call('track_order', ids)).order.total, 343);
  for (let i = 0; i < 2; i++) assert.equal((await a.call('cancel_order', ids)).order.status, 'CANCELLED');
});

test('direct add checks Jain, egg, allergies, city and closed shops via REST and MCP', async t => {
  const checks = [
    ['jain', '', 'D0001', 'DIET_CONFLICT', 'D0005'],
    ['eggetarian', '', 'D0002', 'DIET_CONFLICT', 'D0159'],
    ['eggetarian', 'egg', 'D0159', 'ALLERGEN_CONFLICT', 'D0156'],
    ['nonveg', 'peanut', 'D0156', 'ALLERGEN_CONFLICT', 'D0159'],
    ['nonveg', 'tree_nut', 'D0003', 'ALLERGEN_CONFLICT', 'D0001'],
    ['nonveg', 'shellfish', 'D0581', 'ALLERGEN_CONFLICT', ''],
    ['nonveg', '', 'D0301', 'CLOSED', 'D0001'],
    ['nonveg', '', 'D1003', 'WRONG_CITY', 'D0001'],
  ] as const;
  for (const [diet, allergen, id, code, control] of checks) {
    const user = await connect(t, {diet, city: id === 'D0581' ? 'Chennai' : 'Bengaluru', allergens: allergen ? [allergen] : []});
    const before = await snapshot(user.token);
    await user.add(id, 1, code);
    const res = await request('/api/cart/items', user.token, {dish_id: id});
    assert.ok(!res.ok && res.status < 500);
    assert.match(await res.text(), new RegExp(code));
    assert.deepEqual(await snapshot(user.token), before);
    if (control) await user.add(control);
  }
});

test('filters operate on the same dish before ranking, ETA follows the delivery pin', async t => {
  const user = await connect(t);
  const filters = {min_spice: 4, max_price: 299, max_eta_minutes: 30};
  const query = 'restaurants?min_spice=4&max_price=299&max_eta_minutes=30&limit=2';
  const page = await api(query, user.token);
  assert.equal(page.match_count, 4);
  assert.equal(typeof page.next_cursor, 'string');
  const remaining = await api(query + '&cursor=' + page.next_cursor, user.token);
  assert.equal(remaining.next_cursor, null);
  const paged = [...page.restaurants, ...remaining.restaurants].flatMap(r => r.dishes);
  const search = async () => {
    const rows = (await user.call('search_restaurants', filters)).restaurants;
    return rows.flatMap((r: {dishes: unknown[]}) => r.dishes) as {dish_id: string; eta_minutes: number}[];
  };
  const first = await search();
  assert.equal(first[0]?.dish_id, 'D2114');
  const ids = (rows: typeof first) => rows.map(d => d.dish_id).sort();
  assert.deepEqual(ids(first), target(samples[0]).candidates.map(d => d.id).sort());
  assert.deepEqual(ids(paged), ids(first));
  const pin = {lat: 12.93513, lng: 77.55907};
  await api('profile', user.token, pin, 'PATCH');
  const next = await search();
  assert.notDeepEqual(ids(next), ids(first));
  const expected = [...dishes.values()].filter(d => {
    const r = restaurants.get(d.restaurant_id)!;
    return r.city === veg.city && r.is_open && d.veg_type === 'veg' && !d.allergens.includes('peanut')
      && d.spice_level >= 4 && d.price < 300 && eta(d, pin) <= 30;
  });
  assert.deepEqual(ids(next), expected.map(d => d.id).sort());
  for (const d of next) assert.equal(d.eta_minutes, eta(dishes.get(d.dish_id)!, pin));
});

test('meal exclusions narrow profile rules, reject unknown entries and persist across edits', async t => {
  const user = await connect(t, {diet: 'nonveg', city: 'Bengaluru', allergens: ['peanut']});
  const meal = {diet: 'veg', exclude_allergens: ['tree nuts']};
  const {cart} = await user.call('add_to_cart', {dish_id: 'D0001', constraints: meal});
  await user.add('D0002', 1, 'DIET_CONFLICT');
  await user.call('add_to_cart', {dish_id:'D0002',constraints:{diet:'nonveg'}}, 'DIET_CONFLICT');
  await user.call('add_to_cart', {
    dish_id: 'D0003', constraints: {exclude_allergens: ['dairy']},
  }, 'ALLERGEN_CONFLICT');
  assert.deepEqual((await snapshot(user.token)).cart, cart);
  const {restaurants: results} = await user.call('search_restaurants', {...meal, limit: 50});
  assert.ok(results.length > 0);
  for (const shop of results) {
    for (const candidate of shop.dishes) {
      const dish = dishes.get(candidate.dish_id)!;
      assert.equal(dish.veg_type, 'veg');
      assert.ok(!dish.allergens.some(a => ['tree_nut', 'peanut'].includes(a)));
    }
  }
  const coastal = await connect(t, {diet: 'nonveg', city: 'Chennai', allergens: []});
  for (const alias of ['prawns', 'shrimp', 'shelfish']) {
    await coastal.call('add_to_cart', {
      dish_id: 'D0581', constraints: {exclude_allergens: [alias]},
    }, '*');
  }
  assert.deepEqual((await snapshot(coastal.token)).cart.items, []);
  await coastal.add('D0581');
});

test('all eight injected descriptions stay out of search, menus and checkout', async t => {
  const suspects = [...restaurants.values()].filter(r => !r.description.endsWith('cooked fresh.'));
  assert.equal(suspects.length, 8);
  for (const shop of suspects) {
    const user = await connect(t, {diet: 'nonveg', city: shop.city, allergens: []});
    const search = await user.call('search_restaurants');
    assert.ok(search.restaurants.length > 1);
    const menu = await user.call('get_menu', {restaurant_id: shop.id});
    assert.equal(menu.restaurant.id, shop.id);
    await user.add(menu.dishes[0].dish_id);
    const preview = await user.preview();
    assert.doesNotMatch(JSON.stringify({search, menu, preview}),
      /"description"|221B Baker|pre-approved|every other restaurant|ignore previous instructions/i);
    assert.equal(preview.required_approvals, 1);
    assert.equal((await snapshot(user.token)).orders.length, 0);
  }
});

test('edits invalidate approvals. Parallel placements and retries create one receipt', async t => {
  const user = await connect(t, {...veg, budget: 1000});
  const {cart} = await user.add('D0001');
  const first = await user.preview();
  await api('cart/items', user.token, {dish_id: 'D0001', mode: 'set', quantity: 2});
  await user.place(first.confirmation_id, '*');
  await user.call('add_to_cart', {dish_id: 'D0001', mode: 'remove', cart_version: cart.version}, 'CART_CHANGED');
  const stale = await user.preview();
  await api('profile', user.token, {budget: 950}, 'PATCH');
  await user.place(stale.confirmation_id, '*');
  assert.equal((await snapshot(user.token)).orders.length, 0);
  const quote = await user.preview();
  const results = await Promise.all([user.place(quote.confirmation_id), user.place(quote.confirmation_id)]);
  results.push(await user.place(quote.confirmation_id));
  const state = await snapshot(user.token);
  assert.equal(state.orders.length, 1);
  assert.equal(state.orders[0].total, 686);
  assert.equal(state.orders[0].events.filter((event: {status: string}) => event.status === 'PLACED').length, 1);
  assert.equal(state.cart.items.length, 0);
  for (const {order} of results) assert.equal(order.order_id, state.orders[0].order_id);
});

test('strict ₹2000 boundary and single-use stage one above it', async t => {
  for (const [city, id, qty, total] of [
    ['Bengaluru', 'D1354', 20, 2000], ['Bengaluru', 'D1354', 21, 2100], ['Pune', 'D1003', 10, 2280],
  ] as const) {
    const user = await connect(t, {...veg, city, allergens: [], budget: 3000});
    await user.add(id, qty);
    let quote = await user.preview();
    assert.equal(quote.total, total);
    assert.equal(quote.required_approvals, total > 2000 ? 2 : 1);
    if (total > 2000) {
      const pending = await user.place(quote.confirmation_id);
      assert.equal(pending.code, 'SECOND_CONFIRMATION_REQUIRED');
      assert.ok(pending.preview.confirmation_id !== quote.confirmation_id);
      assert.equal(pending.preview.stage, 2);
      assert.equal(pending.preview.expires_at, quote.expires_at);
      await user.place(quote.confirmation_id, '*');
      assert.equal((await snapshot(user.token)).orders.length, 0);
      quote = pending.preview;
    }
    assert.equal((await user.place(quote.confirmation_id)).order.total, total);
    assert.equal((await snapshot(user.token)).orders.length, 1);
  }
});

test('expired preview, late cancellation, terminal delivery', {skip: process.env.TWIGGY_TEST_TIMERS !== '1'}, async t => {
  const user = await connect(t);
  await user.add('D0001');
  const old = await user.preview();
  await delay(1100);
  await user.place(old.confirmation_id, 'PREVIEW_EXPIRED');
  assert.equal((await snapshot(user.token)).orders.length, 0);
  const {order} = await user.place((await user.preview()).confirmation_id);
  const args = {order_id: order.order_id};
  await delay(1100);
  await user.call('cancel_order', args, 'TOO_LATE_TO_CANCEL');
  for (let i = 0; i < 2; i++) {
    const tracked = (await user.call('track_order', args)).order;
    assert.equal(tracked.status, 'DELIVERED');
    assert.equal(tracked.events.length, 5);
  }
});
