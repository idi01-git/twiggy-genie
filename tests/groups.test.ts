import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, chat, issue, request, snapshot } from './http.js';

test('group ordering enforces individual diets, host-only checkout, budget and invalidation', async () => {
  const host = await issue({ diet: 'veg', city: 'Bengaluru', allergens: [], budget: 1500 });
  const guest = await issue({ diet: 'veg', city: 'Bengaluru', allergens: ['peanut'], budget: 1000 });
  const outsider = await issue({ diet: 'nonveg', city: 'Bengaluru', allergens: [], budget: 1000 });

  // Create group at R001 (Chaat Hub 1) with ₹650 group budget
  const created = await api('groups', host, { name: 'Friday Dinner', restaurant_id: 'R001', budget: 650 });
  const group = created.group;
  assert.ok(group.invite);
  assert.equal(group.budget, 650);
  assert.equal(group.is_host, true);

  // Guest joins with invite
  const joined = await api('groups/join', guest, { invite: group.invite });
  assert.equal(joined.group.members.length, 2);
  assert.equal(joined.group.invite, undefined);
  assert.match(joined.group.members[1].diet_badge ?? '', /Veg.*peanut/i);

  // Outsider cannot read group
  const deniedRead = await request(`/api/groups/${group.id}`, outsider);
  assert.equal(deniedRead.status, 404);

  // Guest menu excludes peanut (D0015 Lemon Rice Special contains peanut)
  const guestMenu = await api(`groups/${group.id}/menu`, guest);
  assert.ok(!guestMenu.dishes.some((d: { dish_id: string }) => d.dish_id === 'D0015'));

  // Guest blocked from adding peanut dish D0015
  const badAllergen = await request(`/api/groups/${group.id}/items/D0015`, guest, { quantity: 1, version: joined.group.version }, 'PUT');
  assert.equal(badAllergen.status, 422);

  // Host adds D0001 (₹343)
  const hostAdd = await api(`groups/${group.id}/items/D0001`, host, { quantity: 1, version: joined.group.version }, 'PUT');
  assert.equal(hostAdd.group.total, 343);
  assert.equal(hostAdd.group.remaining, 307);

  // Guest tries stale version -> 409 GROUP_CHANGED
  const staleVersion = await request(`/api/groups/${group.id}/items/D0005`, guest, { quantity: 1, version: 0 }, 'PUT');
  assert.equal(staleVersion.status, 409);

  // Guest tries exceeding ₹650 group budget (₹343 + ₹343 = ₹686 > ₹650)
  const overBudget = await request(`/api/groups/${group.id}/items/D0001`, guest, { quantity: 1, version: hostAdd.group.version }, 'PUT');
  assert.equal(overBudget.status, 422);
  assert.equal((await overBudget.json()).code, 'GROUP_BUDGET_EXCEEDED');

  // Guest cannot stage checkout -> 403 HOST_ONLY
  const guestStage = await request(`/api/groups/${group.id}/stage`, guest, { version: hostAdd.group.version }, 'POST');
  assert.equal(guestStage.status, 403);

  // Guest adds D0005 (Jain Idli Sambar — veg, no peanut)
  const idli = guestMenu.dishes.find((d: { dish_id: string }) => d.dish_id === 'D0005');
  assert.ok(idli);
  const guestAdd = await api(`groups/${group.id}/items/D0005`, guest, { quantity: 1, version: hostAdd.group.version }, 'PUT');
  assert.equal(guestAdd.group.total, 343 + idli.price);

  // Host stages group checkout and gets preview via Genie
  await api(`groups/${group.id}/stage`, host, { version: guestAdd.group.version });
  const review = await chat(host, 'Review my cart');
  assert.equal(review.kind, 'preview');
  assert.equal(review.preview.total, guestAdd.group.total);

  // Guest modifies cart (leaves group) -> invalidates host's staged checkout!
  await api(`groups/${group.id}/leave`, guest, {});
  const afterLeave = await chat(host, 'yes');
  assert.equal((await snapshot(host)).orders.length, 0);
  assert.ok(!afterLeave.order);

  // Host re-stages and places order cleanly
  const refreshed = await api(`groups/${group.id}`, host);
  await api(`groups/${group.id}/stage`, host, { version: refreshed.group.version });
  const finalPreview = await chat(host, 'Review my cart');
  assert.equal(finalPreview.kind, 'preview');
  assert.equal(finalPreview.preview.total, 343);
  const placed = await chat(host, 'yes');
  assert.equal(placed.kind, 'order');
  assert.equal(placed.order.total, 343);
  const doneGroup = await api(`groups/${group.id}`, host);
  assert.equal(doneGroup.group.status, 'placed');

  // Invalid invite rejected
  const badInvite = await request('/api/groups/join', outsider, { invite: 'a'.repeat(32) });
  assert.equal(badInvite.status, 404);
});
