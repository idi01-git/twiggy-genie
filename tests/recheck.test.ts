import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initAuth} from '../src/auth.js';
import {initCommerce, execute, listOrders} from '../src/commerce.js';

test('checkout rechecks availability and allergen data even after a valid review', t => {
  // Mutate only the fixture in this test process. No connection to the HTTP service's DB.
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initAuth(db);
  initCommerce(db);
  const profile = {diet: 'veg', city: 'Bengaluru', allergens: ['peanut'], budget: 500};
  db.prepare('INSERT INTO users(id,kind,profile,created_at) VALUES (?,?,?,?)')
    .run('buyer', 'eval', JSON.stringify(profile), Date.now());
  const edit = execute('buyer', 'add_to_cart', {dish_id: 'D0001'});
  assert.equal(edit.ok, true);
  const quote = execute('buyer', 'preview_order');
  assert.ok(quote.ok && 'confirmation_id' in quote);
  const place = () => execute('buyer', 'place_order', {confirmation_id: quote.confirmation_id});
  db.prepare('UPDATE restaurants SET is_open=0 WHERE id=?').run('R001');
  const closed = place();
  assert.ok(!closed.ok && closed.code === 'CLOSED');
  db.prepare('UPDATE restaurants SET is_open=1 WHERE id=?').run('R001');
  const change = db.prepare('UPDATE dishes SET allergens=? WHERE id=?');
  change.run('["peanut"]', 'D0001');
  const conflict = place();
  assert.ok(!conflict.ok && conflict.code === 'ALLERGEN_CONFLICT');
  change.run('null', 'D0001');
  const unknown = place();
  assert.ok(!unknown.ok && unknown.code === 'ALLERGEN_UNKNOWN');
  assert.deepEqual(listOrders('buyer'), []);
});
