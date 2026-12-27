import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Express, Response } from 'express';
import { z } from 'zod';
import { authenticate } from './auth.js';
import { groupMenu, groupRestaurants, stageGroup, unstageGroup, validateGroupLines } from './commerce.js';

const groupLifetime = 2 * 60 * 60 * 1000;
const memberLimit = 20;
const titleSchema = z.string().trim().min(1).max(48).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const createSchema = z.object({
  name: titleSchema,
  restaurant_id: z.string().regex(/^R\d{3}$/),
  budget: z.number().int().min(1).max(100000).nullable().optional(),
}).strict();
const joinSchema = z.object({ invite: z.string().regex(/^[\w-]{32}$/) }).strict();
const versionSchema = z.object({ version: z.number().int().nonnegative() }).strict();
const lineSchema = versionSchema.extend({ quantity: z.number().int().min(0).max(50) });
const dishSchema = z.string().regex(/^D\d{4}$/);

type Group = {
  id: string;
  host_id: string;
  restaurant_id: string;
  name: string;
  invite: string;
  budget: number | null;
  expires_at: number;
  version: number;
  state: 'open' | 'closed' | 'placed';
};
type Member = { user_id: string; slot: number };
type Selection = { dish_id: string; quantity: number };
type GroupLine = Selection & { user_id: string; name: string; price: number };
class GroupError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export function initGroups(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS group_orders (
      id TEXT PRIMARY KEY, host_id TEXT NOT NULL REFERENCES users(id),
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id), name TEXT NOT NULL, invite TEXT NOT NULL UNIQUE,
      budget INTEGER,
      expires_at INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed', 'placed'))
    );
    CREATE TABLE IF NOT EXISTS group_members (
      group_id TEXT NOT NULL REFERENCES group_orders(id), user_id TEXT NOT NULL REFERENCES users(id),
      slot INTEGER NOT NULL, PRIMARY KEY (group_id, user_id), UNIQUE (group_id, slot)
    );
    CREATE INDEX IF NOT EXISTS group_members_by_user ON group_members(user_id);
    CREATE TABLE IF NOT EXISTS group_lines (
      group_id TEXT NOT NULL, user_id TEXT NOT NULL, dish_id TEXT NOT NULL REFERENCES dishes(id),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50), PRIMARY KEY (group_id, user_id, dish_id),
      FOREIGN KEY (group_id, user_id) REFERENCES group_members(group_id, user_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS group_checkouts (
      user_id TEXT PRIMARY KEY REFERENCES users(id), group_id TEXT NOT NULL UNIQUE REFERENCES group_orders(id),
      group_version INTEGER NOT NULL, lines TEXT NOT NULL
    );
  `);
  const cols = db.prepare('PRAGMA table_info(group_orders)').all() as Array<{ name: string }>;
  if (!cols.some(col => col.name === 'budget')) {
    db.exec('ALTER TABLE group_orders ADD COLUMN budget INTEGER');
  }
}

function groupLines(db: DatabaseSync, id: string) {
  return db.prepare(`SELECT g.user_id, g.dish_id, g.quantity, d.name, d.price FROM group_lines g
    JOIN dishes d ON d.id = g.dish_id WHERE g.group_id = ? ORDER BY g.dish_id, g.user_id`).all(id) as GroupLine[];
}

function aggregate(lines: Array<Selection>): Selection[] {
  const quantities = new Map<string, number>();
  for (const { dish_id, quantity } of lines) quantities.set(dish_id, (quantities.get(dish_id) ?? 0) + quantity);
  return [...quantities].map(([dish_id, quantity]) => ({ dish_id, quantity }));
}

function reviewLines(group: Group, lines: GroupLine[]) {
  const lists = new Map<string, Selection[]>();
  for (const { user_id, dish_id, quantity } of lines) {
    const items = lists.get(user_id) ?? [];
    items.push({ dish_id, quantity });
    lists.set(user_id, items);
  }
  const combined = aggregate(lines);
  const total = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  if (group.budget != null && total > group.budget) {
    return { ok: false as const, code: 'GROUP_BUDGET_EXCEEDED', message: `Group total ₹${total} exceeds the ₹${group.budget} group budget.` };
  }
  if (validateGroupLines(group.host_id, combined)) {
    return { ok: false as const, code: 'CART_CHANGED', message: 'The group selection no longer fits the host’s delivery or food preferences.' };
  }
  for (const [userId, items] of lists) {
    if (userId !== group.host_id && validateGroupLines(userId, items, group.host_id)) {
      return { ok: false as const, code: 'CART_CHANGED', message: 'Ask members to check their selections against their saved preferences.' };
    }
  }
  return undefined;
}

export function validateGroupCheckout(db: DatabaseSync, id: string, version: number, now: number) {
  const group = db.prepare('SELECT * FROM group_orders WHERE id = ?').get(id) as Group | undefined;
  if (!group || group.state !== 'open' || group.version !== version || group.expires_at <= now) {
    return { ok: false as const, code: 'CART_CHANGED', message: 'This group checkout has changed or expired. Open the group to review its current selections.' };
  }
  const lines = groupLines(db, id);
  if (!lines.length) return { ok: false as const, code: 'CART_CHANGED', message: 'The group order is empty.' };
  return reviewLines(group, lines);
}

export function registerGroups(app: Express, db: DatabaseSync) {
  function transaction<T>(callback: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function route(res: Response, callback: (userId: string) => unknown) {
    try {
      return res.json(callback(res.locals.user as string));
    } catch (error) {
      if (error instanceof GroupError) return res.status(error.status).json({ code: error.code, message: error.message });
      throw error;
    }
  }

  function status(group: Group) {
    return group.state === 'open' && group.expires_at <= Date.now() ? 'expired' : group.state;
  }

  function isMember(id: string, userId: string) {
    return Boolean(db.prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?').get(id, userId));
  }

  function findGroup(id: string, userId: string): Group {
    const group = db.prepare('SELECT * FROM group_orders WHERE id = ?').get(id) as Group | undefined;
    if (!group || !isMember(id, userId)) throw new GroupError(404, 'GROUP_NOT_FOUND', 'This group order could not be found.');
    return group;
  }

  function assertOpen(group: Group) {
    if (status(group) !== 'open') throw new GroupError(409, 'GROUP_UNAVAILABLE', 'This group order is no longer open.');
  }

  function assertVersion(group: Group, version: number) {
    if (group.version !== version) throw new GroupError(409, 'GROUP_CHANGED', 'The group order changed. Review the latest selections and try again.');
  }

  function assertHost(group: Group, userId: string) {
    if (group.host_id !== userId) throw new GroupError(403, 'HOST_ONLY', 'Only the host can start or leave group checkout.');
  }

  function touch(group: Group) {
    db.prepare('UPDATE group_orders SET version = version + 1 WHERE id = ?').run(group.id);
    unstageGroup(group.id);
  }

  function summary(group: Group, userId: string) {
    const restaurant = db.prepare('SELECT id, name, cuisine, city, is_open FROM restaurants WHERE id = ?').get(group.restaurant_id) as
      { id: string; name: string; cuisine: string; city: string; is_open: number } | undefined;
    return {
      id: group.id, name: group.name,
      restaurant: restaurant ? { ...restaurant, is_open: Boolean(restaurant.is_open) } : null,
      budget: group.budget ?? null,
      status: status(group),
      version: group.version, expires_at: new Date(group.expires_at).toISOString(), is_host: group.host_id === userId,
    };
  }

  function memberDietBadge(userId: string) {
    const row = db.prepare('SELECT profile FROM users WHERE id = ?').get(userId) as { profile: string } | undefined;
    if (!row) return '';
    try {
      const p = JSON.parse(row.profile) as { diet?: string; allergens?: string[] };
      const dietLabel = p.diet === 'jain' ? 'Jain' : p.diet === 'eggetarian' ? 'Egg' : p.diet === 'veg' ? 'Veg' : 'Non-veg';
      const exclusions = Array.isArray(p.allergens) && p.allergens.length
        ? ` · No ${p.allergens.map(a => a.replaceAll('_', ' ')).join(', ')}`
        : '';
      return `${dietLabel}${exclusions}`;
    } catch { return ''; }
  }

  function view(group: Group, userId: string) {
    const members = db.prepare('SELECT user_id, slot FROM group_members WHERE group_id = ? ORDER BY slot').all(group.id) as Member[];
    const lines = groupLines(db, group.id);
    const details = summary(group, userId);
    const total = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
    const checkProblem = lines.length ? reviewLines(group, lines) : undefined;
    return {
      ...details,
      ...(details.is_host && details.status === 'open' && { invite: group.invite }),
      staged: details.is_host && Boolean(db.prepare('SELECT 1 FROM group_checkouts WHERE group_id = ?').get(group.id)),
      total,
      remaining: group.budget != null ? group.budget - total : null,
      checks: {
        individual_dietary: !checkProblem || checkProblem.code === 'GROUP_BUDGET_EXCEEDED',
        same_restaurant: true,
        restaurant_open: Boolean(details.restaurant?.is_open),
        within_budget: group.budget == null || total <= group.budget,
      },
      members: members.map(member => ({
        slot: member.slot,
        is_self: member.user_id === userId,
        diet_badge: memberDietBadge(member.user_id),
        items: lines.filter(line => line.user_id === member.user_id).map(({ user_id, ...line }) => line),
      })),
    };
  }

  app.get('/api/groups/restaurants', (_req, res) => route(res, userId => ({ restaurants: groupRestaurants(userId) })));
  app.get('/api/groups', (_req, res) => route(res, userId => {
    const groups = db.prepare(`SELECT g.* FROM group_orders g JOIN group_members m ON m.group_id = g.id
      WHERE m.user_id = ? ORDER BY g.expires_at DESC LIMIT 30`).all(userId) as Group[];
    return { groups: groups.map(group => summary(group, userId)) };
  }));

  app.post('/api/groups', (req, res) => route(res, userId => transaction(() => {
    const { name, restaurant_id, budget = null } = createSchema.parse(req.body);
    if (!groupRestaurants(userId).some(restaurant => restaurant.id === restaurant_id)) {
      throw new GroupError(422, 'RESTAURANT_UNAVAILABLE', 'Choose an open restaurant in your delivery city.');
    }
    const id = randomUUID();
    db.prepare('INSERT INTO group_orders (id, host_id, restaurant_id, name, invite, budget, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, restaurant_id, name, randomBytes(24).toString('base64url'), budget, Date.now() + groupLifetime);
    db.prepare('INSERT INTO group_members (group_id, user_id, slot) VALUES (?, ?, 0)').run(id, userId);
    return { group: view(findGroup(id, userId), userId) };
  })));

  app.post('/api/groups/join', (req, res) => route(res, userId => transaction(() => {
    const { invite } = joinSchema.parse(req.body);
    const group = db.prepare('SELECT * FROM group_orders WHERE invite = ?').get(invite) as Group | undefined;
    if (!group || status(group) !== 'open') throw new GroupError(404, 'INVITE_UNAVAILABLE', 'This group invite is unavailable or has expired.');
    if (!isMember(group.id, userId)) {
      const members = db.prepare('SELECT COUNT(*) AS count, MAX(slot) AS last_slot FROM group_members WHERE group_id = ?').get(group.id)!;
      if (Number(members.count) >= memberLimit) throw new GroupError(409, 'GROUP_FULL', 'This group order has reached its member limit.');
      db.prepare('INSERT INTO group_members VALUES (?, ?, ?)').run(group.id, userId, Number(members.last_slot) + 1);
      touch(group);
    }
    return { group: view(findGroup(group.id, userId), userId) };
  })));

  app.get('/api/groups/:id', (req, res) => route(res, userId => ({ group: view(findGroup(req.params.id, userId), userId) })));
  app.get('/api/groups/:id/stream', (req, res) => {
    const userId = res.locals.user as string;
    const id = req.params.id;
    try { findGroup(id, userId); }
    catch (error) {
      if (error instanceof GroupError) { res.status(error.status).json({ code: error.code, message: error.message }); return; }
      throw error;
    }
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    let last = '';
    const send = () => {
      if (res.destroyed || authenticate(req) !== userId) { res.end(); return; }
      try {
        const snapshot = view(findGroup(id, userId), userId);
        const signature = JSON.stringify([snapshot.version, snapshot.status, snapshot.staged, snapshot.total, snapshot.restaurant?.is_open]);
        if (signature !== last) {
          last = signature;
          res.write('event: group\ndata: ' + JSON.stringify(snapshot) + '\n\n');
        }
      } catch { res.end(); }
    };
    const timer = setInterval(send, 1500);
    res.once('close', () => clearInterval(timer));
    send();
  });
  app.get('/api/groups/:id/menu', (req, res) => route(res, userId => {
    const group = findGroup(req.params.id, userId);
    assertOpen(group);
    return { dishes: groupMenu(group.host_id, userId, group.restaurant_id) };
  }));

  app.put('/api/groups/:id/items/:dish', (req, res) => route(res, userId => transaction(() => {
    const { quantity, version } = lineSchema.parse(req.body);
    const dishId = dishSchema.parse(req.params.dish);
    const group = findGroup(req.params.id, userId);
    assertOpen(group);
    const lines = groupLines(db, group.id);
    const previous = lines.find(line => line.user_id === userId && line.dish_id === dishId)?.quantity ?? 0;
    if (previous === quantity) return { group: view(group, userId) };
    assertVersion(group, version);
    if (quantity > previous) {
      const dish = db.prepare('SELECT restaurant_id FROM dishes WHERE id = ?').get(dishId);
      if (dish?.restaurant_id !== group.restaurant_id) {
        throw new GroupError(422, 'RESTAURANT_MISMATCH', 'Choose a dish from this group’s restaurant.');
      }
      const others = lines.filter(line => line.user_id !== userId || line.dish_id !== dishId);
      const own = [...others.filter(line => line.user_id === userId), { dish_id: dishId, quantity }];
      if (userId !== group.host_id) {
        const problem = validateGroupLines(userId, own, group.host_id);
        if (problem) throw new GroupError(422, problem.code, problem.message);
      }
      const combined = aggregate([...others, { dish_id: dishId, quantity }]);
      const proposedTotal = combined.reduce((sum, line) => {
        const d = db.prepare('SELECT price FROM dishes WHERE id = ?').get(line.dish_id) as { price: number } | undefined;
        return sum + (d?.price ?? 0) * line.quantity;
      }, 0);
      if (group.budget != null && proposedTotal > group.budget) {
        throw new GroupError(422, 'GROUP_BUDGET_EXCEEDED', `That would bring the group total to ₹${proposedTotal}, over the ₹${group.budget} group budget.`);
      }
      const problem = validateGroupLines(group.host_id, combined);
      if (problem) {
        const message = userId === group.host_id ? problem.message : 'That selection would exceed the group’s limits or conflict with the host’s food preferences.';
        throw new GroupError(422, userId === group.host_id ? problem.code : 'GROUP_LIMIT', message);
      }
    }
    if (quantity === 0) {
      db.prepare('DELETE FROM group_lines WHERE group_id = ? AND user_id = ? AND dish_id = ?').run(group.id, userId, dishId);
    } else {
      db.prepare(`INSERT INTO group_lines VALUES (?, ?, ?, ?)
        ON CONFLICT (group_id, user_id, dish_id) DO UPDATE SET quantity = excluded.quantity`).run(group.id, userId, dishId, quantity);
    }
    touch(group);
    return { group: view(findGroup(group.id, userId), userId) };
  })));

  app.post('/api/groups/:id/leave', (req, res) => route(res, userId => transaction(() => {
    const group = findGroup(req.params.id, userId);
    assertOpen(group);
    if (group.host_id === userId) db.prepare("UPDATE group_orders SET state = 'closed' WHERE id = ?").run(group.id);
    else db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(group.id, userId);
    touch(group);
    return { ok: true };
  })));

  app.post('/api/groups/:id/stage', (req, res) => route(res, userId => transaction(() => {
    const { version } = versionSchema.parse(req.body);
    const group = findGroup(req.params.id, userId);
    assertHost(group, userId);
    assertOpen(group);
    assertVersion(group, version);
    const lines = groupLines(db, group.id);
    if (!lines.length) throw new GroupError(422, 'EMPTY_GROUP', 'Add a dish before reviewing the group order.');
    const problem = reviewLines(group, lines);
    if (problem) throw new GroupError(422, problem.code, problem.message);
    stageGroup(userId, group.id, group.version, aggregate(lines));
    return { group: view(group, userId) };
  })));

  app.post('/api/groups/:id/unstage', (req, res) => route(res, userId => transaction(() => {
    const group = findGroup(req.params.id, userId);
    assertHost(group, userId);
    unstageGroup(group.id);
    return { group: view(group, userId) };
  })));
}
