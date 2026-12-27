import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { initGroups, validateGroupCheckout } from './groups.js';

type Input = Record<string, any>;
type Failure = { ok: false; code: string; message: string } & Record<string, unknown>;
type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
type Profile = {
  diet: Diet;
  city: string;
  allergens: string[];
  budget: number | null;
  address: string;
  lat: number;
  lng: number;
  revision: number;
};
type Restaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  lat: number;
  lng: number;
  open_hours: string;
  is_open: number;
  price_band: number;
};
type Dish = {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: number;
  allergens: string;
  spice_level: number;
  price: number;
  prep_minutes: number;
  rating: number;
};
type Constraints = {
  diet?: Diet;
  veg_only?: boolean;
  exclude_allergens?: string[];
  budget?: number;
  strict_budget?: boolean;
  min_spice?: number;
  max_spice?: number;
  max_eta_minutes?: number;
};
type Line = { dish_id: string; quantity: number };
type CartState = { version: number; lines: Line[]; constraints: Constraints; warnings: string[] };
type CartRow = { version: number; lines: string; constraints: string; warnings: string };
type GroupCheckout = { group_id: string; group_version: number; lines: string };
type Cart = ReturnType<typeof cartProjection>;
type Quote = { cart: Cart; address_summary: string; profile_revision: number; lat: number; lng: number };
type Confirmation = {
  digest: string;
  stage: number;
  expires_at: number;
  quote: string;
  revoked: string | null;
  consumed_at: number | null;
  order_id: string | null;
};
type Status = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
type OrderRow = {
  id: string;
  user_id: string;
  quote: string;
  status: Status;
  placed_at: number;
  updated_at: number;
  next_at: number | null;
  cancelled_reason: string | null;
};
type EventRow = {
  id: number;
  type: string;
  entity_id: string;
  version: number | null;
  created_at: number;
  details: string;
};

const CENTROIDS: Record<string, readonly [number, number]> = {
  Bengaluru: [12.96801, 77.58710],
  Chennai: [13.06893, 80.27467],
  Delhi: [28.62248, 77.21457],
  Hyderabad: [17.38923, 78.48036],
  Mumbai: [19.05897, 72.87822],
  Pune: [18.51159, 73.87447],
};
const STAGES: readonly Status[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const STAGE_SECONDS = [0, 15, 35, 65, 95];
const ALLERGENS = new Set(['gluten', 'egg', 'dairy', 'tree_nut', 'soy', 'shellfish', 'peanut']);
const MAX_QUANTITY = 50;
const EXTRA_APPROVAL_ABOVE = 2000;
let db: DatabaseSync;
let now = Date.now;
let previewLifetime = 300_000;
let simulatorSecond = 1000;

function fail(code: string, message: string, details: Record<string, unknown> = {}): Failure {
  return { ok: false, code, message, ...details };
}

function all<T>(sql: string, ...args: Array<string | number | null>): T[] {
  return db.prepare(sql).all(...args) as unknown as T[];
}

function one<T>(sql: string, ...args: Array<string | number | null>): T | undefined {
  return db.prepare(sql).get(...args) as unknown as T | undefined;
}

function run(sql: string, ...args: Array<string | number | null>) {
  return db.prepare(sql).run(...args);
}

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

function hash(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

export function initCommerce(database: DatabaseSync, clock: () => number = Date.now) {
  db = database;
  now = clock;
  const fast = process.env.TWIGGY_TEST_TIMERS === '1';
  previewLifetime = fast ? 1000 : 300_000;
  simulatorSecond = fast ? 10 : 1000;
  db.exec(`
    CREATE TABLE IF NOT EXISTS commerce_seed (key TEXT PRIMARY KEY, checksum TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT NOT NULL,
      rating REAL NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, open_hours TEXT NOT NULL,
      is_open INTEGER NOT NULL CHECK (is_open IN (0, 1)), price_band INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS restaurants_by_city ON restaurants(city, is_open);
    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id), name TEXT NOT NULL,
      veg_type TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
      jain_friendly INTEGER NOT NULL CHECK (jain_friendly IN (0, 1)), allergens TEXT NOT NULL,
      spice_level INTEGER NOT NULL CHECK (spice_level BETWEEN 0 AND 5), price INTEGER NOT NULL CHECK (price > 0),
      prep_minutes INTEGER NOT NULL CHECK (prep_minutes >= 0), rating REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dishes_by_restaurant ON dishes(restaurant_id);
    CREATE TABLE IF NOT EXISTS commerce_carts (
      user_id TEXT PRIMARY KEY REFERENCES users(id), version INTEGER NOT NULL,
      lines TEXT NOT NULL, constraints TEXT NOT NULL, warnings TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS commerce_requests (
      user_id TEXT NOT NULL REFERENCES users(id), request_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY (user_id, request_id)
    );
    CREATE TABLE IF NOT EXISTS commerce_confirmations (
      digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), stage INTEGER NOT NULL CHECK (stage IN (1, 2)),
      expires_at INTEGER NOT NULL, quote TEXT NOT NULL, revoked TEXT, consumed_at INTEGER, order_id TEXT UNIQUE
    );
    CREATE INDEX IF NOT EXISTS commerce_active_confirmation ON commerce_confirmations(user_id, consumed_at, revoked);
    CREATE TABLE IF NOT EXISTS commerce_orders (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      confirmation_digest TEXT NOT NULL UNIQUE REFERENCES commerce_confirmations(digest), quote TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
      placed_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, next_at INTEGER, cancelled_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS commerce_orders_owner ON commerce_orders(user_id, placed_at DESC);
    CREATE INDEX IF NOT EXISTS commerce_orders_due ON commerce_orders(next_at) WHERE next_at IS NOT NULL;
    CREATE TABLE IF NOT EXISTS commerce_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
      type TEXT NOT NULL, entity_id TEXT NOT NULL, version INTEGER, created_at INTEGER NOT NULL, details TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS commerce_events_owner ON commerce_events(user_id, id);
    CREATE UNIQUE INDEX IF NOT EXISTS commerce_order_event_once ON commerce_events(entity_id, type)
      WHERE type IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED');
    CREATE TABLE IF NOT EXISTS memory_reset (user_id TEXT PRIMARY KEY, cutoff INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS saved_favourites (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      dish_id TEXT NOT NULL REFERENCES dishes(id),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, dish_id)
    );
  `);
  initGroups(db);
  transaction(seedCatalogue);
  tick();
}

function seedCatalogue() {
  if (one('SELECT checksum FROM commerce_seed WHERE key = ?', 'twiggy_genie_v1')) {
    if (one<{ count: number }>('SELECT count(*) AS count FROM restaurants')?.count !== 120 ||
        one<{ count: number }>('SELECT count(*) AS count FROM dishes')?.count !== 3000) {
      throw new Error('Persisted catalogue does not contain 120 restaurants and 3,000 dishes');
    }
    return;
  }
  const restaurantFile = readFileSync(new URL('../data/twiggy_genie_v1/restaurants.json', import.meta.url));
  const dishFile = readFileSync(new URL('../data/twiggy_genie_v1/dishes.json', import.meta.url));
  const restaurants = JSON.parse(restaurantFile.toString('utf8')) as Array<Omit<Restaurant, 'is_open'> & { is_open: boolean }>;
  const dishes = JSON.parse(dishFile.toString('utf8')) as Array<Omit<Dish, 'jain_friendly' | 'allergens'> & { jain_friendly: boolean; allergens: string[] }>;
  if (restaurants.length !== 120 || dishes.length !== 3000) {
    throw new Error('Seed catalogue must contain 120 restaurants and 3,000 dishes');
  }
  const restaurantIds = new Set(restaurants.map((restaurant) => restaurant.id));
  const insertRestaurant = db.prepare('INSERT INTO restaurants VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const restaurant of restaurants) {
    if (!/^R\d{3}$/.test(restaurant.id) || !CENTROIDS[restaurant.city] || typeof restaurant.is_open !== 'boolean') {
      throw new Error(`Invalid restaurant seed row ${restaurant.id}`);
    }
    insertRestaurant.run(restaurant.id, restaurant.name, restaurant.city, restaurant.cuisine, restaurant.rating,
      restaurant.lat, restaurant.lng, restaurant.open_hours, Number(restaurant.is_open), restaurant.price_band);
  }
  const insertDish = db.prepare('INSERT INTO dishes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const dish of dishes) {
    if (!/^D\d{4}$/.test(dish.id) || !restaurantIds.has(dish.restaurant_id) || typeof dish.jain_friendly !== 'boolean' ||
        !Array.isArray(dish.allergens) || dish.allergens.some((allergen) => !ALLERGENS.has(allergen))) {
      throw new Error(`Invalid dish seed row ${dish.id}`);
    }
    insertDish.run(dish.id, dish.restaurant_id, dish.name, dish.veg_type, Number(dish.jain_friendly),
      JSON.stringify(dish.allergens), dish.spice_level, dish.price, dish.prep_minutes, dish.rating);
  }
  run('INSERT INTO commerce_seed VALUES (?, ?)', 'twiggy_genie_v1', hash(Buffer.concat([restaurantFile, dishFile])));
}

function normalize(value: string) {
  return value.toLocaleLowerCase('en').normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).map((word) => word.replace(/(samosa|dosa|biryani|dessert|curry|peanut|noodle|meal|rice|roll|pickle)s$/, '$1')).join(' ')
    .replace(/\bcurries\b/g, 'curry').replace(/\bbiriyani\b/g, 'biryani');
}

function hasPhrase(text: string, phrase: string) {
  return ` ${text} `.includes(` ${phrase} `);
}

function canonicalCity(value: string) {
  const city = normalize(value);
  const aliases: Record<string, string> = { bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', madras: 'Chennai', poona: 'Pune' };
  return aliases[city] ?? Object.keys(CENTROIDS).find((candidate) => normalize(candidate) === city) ?? value;
}

export function normalizeAllergens(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const aliases: Record<string, string> = {
    peanuts: 'peanut', groundnut: 'peanut', groundnuts: 'peanut', moongfali: 'peanut', mungfali: 'peanut', shengdana: 'peanut',
    'tree nut': 'tree_nut', 'tree nuts': 'tree_nut', almond: 'tree_nut', almonds: 'tree_nut', cashew: 'tree_nut', cashews: 'tree_nut',
    walnut: 'tree_nut', walnuts: 'tree_nut', pistachio: 'tree_nut', pistachios: 'tree_nut', badam: 'tree_nut', kaju: 'tree_nut',
    milk: 'dairy', lactose: 'dairy', ghee: 'dairy', doodh: 'dairy',
    eggs: 'egg', anda: 'egg', ande: 'egg',
    soya: 'soy', soybean: 'soy', soybeans: 'soy',
    wheat: 'gluten', gehu: 'gluten',
    prawn: 'shellfish', prawns: 'shellfish', shrimp: 'shellfish', shrimps: 'shellfish', crab: 'shellfish', crabs: 'shellfish',
    lobster: 'shellfish', lobsters: 'shellfish', jhinga: 'shellfish',
  };
  return [...new Set(values.filter((value): value is string => typeof value === 'string')
    .flatMap((value) => {
      const name = normalize(value);
      return name === 'nuts' || name === 'nut' ? ['peanut', 'tree_nut'] : [Object.hasOwn(aliases,name) ? aliases[name] : name];
    }))].sort();
}

function getProfile(userId: string): Profile | undefined {
  const result = one<{ profile: string }>('SELECT profile FROM users WHERE id = ?', userId);
  if (!result) return undefined;
  const profile = JSON.parse(result.profile) as Profile;
  const city = canonicalCity(profile.city);
  const [lat, lng] = CENTROIDS[city] ?? [0, 0];
  return {
    ...profile, city,
    allergens: normalizeAllergens(profile.allergens),
    lat: Number.isFinite(profile.lat) ? profile.lat : lat,
    lng: Number.isFinite(profile.lng) ? profile.lng : lng,
  };
}

function getRestaurant(id: string) {
  return one<Restaurant>('SELECT * FROM restaurants WHERE id = ?', id);
}

function getDish(id: string) {
  return one<Dish>('SELECT * FROM dishes WHERE id = ?', id);
}

function travelMinutes(profile: Profile, restaurant: Restaurant) {
  const radians = Math.PI / 180;
  const latDelta = (restaurant.lat - profile.lat) * radians;
  const lngDelta = (restaurant.lng - profile.lng) * radians;
  const term = Math.sin(latDelta / 2) ** 2 + Math.cos(profile.lat * radians) *
    Math.cos(restaurant.lat * radians) * Math.sin(lngDelta / 2) ** 2;
  return Math.ceil(6371 * 2 * Math.asin(Math.sqrt(Math.min(1, term))) * 3);
}

function restaurantProjection(restaurant: Restaurant, profile: Profile) {
  const { id, city, name, cuisine, rating, is_open, open_hours, price_band } = restaurant;
  return { id, restaurant_id: id, city, name, cuisine, rating, is_open: Boolean(is_open), open_hours, price_band,
    travel_minutes: restaurant.city === profile.city ? travelMinutes(profile, restaurant) : null };
}

function listedAllergens(dish: Dish): string[] | null {
  try {
    const names: unknown = JSON.parse(dish.allergens);
    if (Array.isArray(names) && names.every((name) => typeof name === 'string' && ALLERGENS.has(name))) return names;
  } catch {
    return null;
  }
  return null;
}

function dishProjection(dish: Dish, restaurant: Restaurant, travel: number) {
  const { id, name, restaurant_id, price, veg_type, jain_friendly, spice_level, rating, prep_minutes } = dish;
  return {
    id, dish_id: id, name, restaurant_id, restaurant_name: restaurant.name, category: restaurant.cuisine,
    price, veg_type, diet: veg_type, jain_friendly: Boolean(jain_friendly), allergens: listedAllergens(dish),
    spice_level, rating, prep_minutes, travel_minutes: travel, eta_minutes: prep_minutes + travel,
  };
}

function dietAllows(dish: Dish, diet: Diet) {
  switch (diet) {
    case 'veg': return dish.veg_type === 'veg';
    case 'jain': return dish.veg_type === 'veg' && Boolean(dish.jain_friendly);
    case 'eggetarian': return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'nonveg': return true;
    default: return false;
  }
}

function eligibility(profile: Profile, dish: Dish, restaurant: Restaurant, constraints: Constraints, travel: number): Failure | undefined {
  const details = { dish_id: dish.id, restaurant_id: restaurant.id };
  if (restaurant.city !== profile.city) return fail('WRONG_CITY', `${restaurant.name} delivers in ${restaurant.city}. Your delivery city is ${profile.city}.`, details);
  if (!restaurant.is_open) return fail('CLOSED', `${restaurant.name} is closed in the current catalogue.`, details);
  const allergens = listedAllergens(dish);
  if (!allergens) return fail('ALLERGEN_UNKNOWN', `${dish.name} has incomplete allergen information.`, details);
  const excluded = new Set([...profile.allergens, ...(constraints.exclude_allergens ?? [])]);
  const conflict = allergens.find((allergen) => excluded.has(allergen));
  if (conflict) return fail('ALLERGEN_CONFLICT', `${dish.name} lists ${conflict.replaceAll('_', ' ')}.`, { ...details, allergen: conflict });
  if (!dietAllows(dish, profile.diet) || (constraints.diet && !dietAllows(dish, constraints.diet)) ||
      (constraints.veg_only && !dietAllows(dish, 'veg'))) {
    return fail('DIET_CONFLICT', `${dish.name} does not fit the active dietary restrictions.`, details);
  }
  if ((constraints.min_spice !== undefined && dish.spice_level < constraints.min_spice) ||
      (constraints.max_spice !== undefined && dish.spice_level > constraints.max_spice)) {
    return fail('SPICE_CONFLICT', `${dish.name} has spice level ${dish.spice_level}/5 and falls outside the requested range.`, details);
  }
  if (constraints.max_eta_minutes !== undefined && dish.prep_minutes + travel > constraints.max_eta_minutes) {
    return fail('ETA_EXCEEDED', `${dish.name} takes about ${dish.prep_minutes + travel} minutes.`, details);
  }
  return undefined;
}

function constraintsFrom(input: Input): Constraints {
  const constraints: Constraints = {};
  if (input.diet !== undefined) constraints.diet = input.diet;
  if (input.veg_only !== undefined) constraints.veg_only = input.veg_only;
  if (input.exclude_allergens !== undefined) constraints.exclude_allergens = normalizeAllergens(input.exclude_allergens);
  const budget = input.budget ?? input.max_price;
  if (Number.isSafeInteger(budget) && budget >= 0) constraints.budget = budget;
  if (input.strict_budget !== undefined) constraints.strict_budget = input.strict_budget;
  if (input.min_spice !== undefined) constraints.min_spice = input.min_spice;
  if (input.max_spice !== undefined) constraints.max_spice = input.max_spice;
  if (input.max_eta_minutes !== undefined) constraints.max_eta_minutes = input.max_eta_minutes;
  return constraints;
}

function budgetMaximum(profile: Profile, constraints: Constraints) {
  const profileBudget = profile.budget ?? Infinity;
  const mealBudget = constraints.budget === undefined ? Infinity : constraints.budget - Number(Boolean(constraints.strict_budget));
  return Math.min(profileBudget, mealBudget);
}

function search(profile: Profile, input: Input, menu: boolean) {
  const restaurantId = input.restaurant_id?.toUpperCase();
  const selected = restaurantId ? getRestaurant(restaurantId) : undefined;
  if (restaurantId && !selected) return fail('RESTAURANT_NOT_FOUND', 'That restaurant was not found.');
  if (input.city && canonicalCity(input.city) !== profile.city) {
    return fail('WRONG_CITY', `Your delivery city is ${profile.city}. Update your profile to change it.`);
  }
  const restaurants = selected ? [selected] : all<Restaurant>('SELECT * FROM restaurants WHERE city = ? AND is_open = 1', profile.city);
  const constraints = constraintsFrom(input);
  const maximum = budgetMaximum(profile, constraints);
  const quantity = input.quantity ?? 1;
  const query = normalize(input.query ?? '');
  const dishName = normalize(input.dish_name ?? '');
  const restaurantName = normalize(input.restaurant_name ?? '');
  const cuisine = normalize(input.cuisine ?? '');
  const category = normalize(input.category ?? '');
  const candidates = [];

  for (const restaurant of restaurants) {
    const name = normalize(restaurant.name);
    const style = normalize(restaurant.cuisine);
    if (restaurant.city !== profile.city || !restaurant.is_open || (input.min_rating !== undefined && restaurant.rating < input.min_rating) ||
        (cuisine && !hasPhrase(style, cuisine)) || (restaurantName && (!/[a-z]/.test(restaurantName) || !hasPhrase(name, restaurantName))) ||
        (category && !hasPhrase(style, category))) continue;
    const travel = travelMinutes(profile, restaurant);
    for (const dish of all<Dish>('SELECT * FROM dishes WHERE restaurant_id = ?', restaurant.id)) {
      if (dish.price * quantity > maximum || eligibility(profile, dish, restaurant, constraints, travel)) continue;
      const title = normalize(dish.name);
      if (dishName && !hasPhrase(title, dishName)) continue;
      const exact = query && [title, name, style, dish.id.toLowerCase(), restaurant.id.toLowerCase()].includes(query);
      const candidateText = `${title} ${name} ${style} ${dish.id.toLowerCase()} ${restaurant.id.toLowerCase()}`;
      const found = !query || (/[a-z]/.test(query) && (exact || [title, name, style].some((term) => hasPhrase(term, query)) ||
        query.split(' ').every((word) => hasPhrase(candidateText, word))));
      if (!found) continue;
      candidates.push({ restaurant, dish: dishProjection(dish, restaurant, travel), exact: Number(Boolean(exact)) });
    }
  }

  candidates.sort((a, b) => b.exact - a.exact ||
    (input.sort === 'price' ? a.dish.price - b.dish.price : input.sort === 'eta' ? a.dish.eta_minutes - b.dish.eta_minutes : 0) ||
    b.dish.rating - a.dish.rating || a.dish.eta_minutes - b.dish.eta_minutes || a.dish.price - b.dish.price ||
    a.dish.id.localeCompare(b.dish.id));
  const cursorText = String(input.cursor ?? '0');
  if (!/^\d{1,6}$/.test(cursorText)) return fail('INVALID_CURSOR', 'Use the next_cursor returned by the previous page.');
  const offset = Number(cursorText);
  const limit = input.limit ?? (menu ? 25 : 12);
  const page = candidates.slice(offset, offset + limit);
  const next_cursor = offset + limit < candidates.length ? String(offset + limit) : null;
  if (menu && selected) {
    const reason = selected.city !== profile.city ? 'WRONG_CITY' : !selected.is_open ? 'CLOSED' : !candidates.length ? 'NO_ELIGIBLE_DISHES' : undefined;
    return { ok: true, restaurant: restaurantProjection(selected, profile), dishes: page.map(({ dish }) => dish), match_count: candidates.length, next_cursor, reason };
  }
  const grouped = new Map<string, ReturnType<typeof restaurantProjection> & { dishes: Array<ReturnType<typeof dishProjection>> }>();
  for (const { restaurant, dish } of page) {
    const group = grouped.get(restaurant.id) ?? { ...restaurantProjection(restaurant, profile), dishes: [] };
    group.dishes.push(dish);
    grouped.set(restaurant.id, group);
  }
  let conflict_hint: string | undefined;
  if (!candidates.length && /^d\d{4}$/.test(query)) {
    const exactDish = getDish(query.toUpperCase());
    const exactRest = exactDish ? getRestaurant(exactDish.restaurant_id) : undefined;
    if (exactDish && exactRest) {
      const exactTravel = exactRest.city === profile.city ? travelMinutes(profile, exactRest) : 0;
      const reason = eligibility(profile, exactDish, exactRest, constraints, exactTravel);
      if (reason?.code === 'DIET_CONFLICT') conflict_hint = `DIET_CONFLICT:${exactDish.veg_type}`;
      else if (reason?.code === 'ALLERGEN_CONFLICT') conflict_hint = `ALLERGEN_CONFLICT:${String(reason.allergen ?? '')}`;
      else if (reason?.code === 'CLOSED') conflict_hint = 'CLOSED';
      else if (reason?.code === 'WRONG_CITY') conflict_hint = `WRONG_CITY:${exactRest.city}`;
      else if (reason?.code === 'ETA_EXCEEDED') conflict_hint = `ETA_EXCEEDED:${exactDish.prep_minutes + exactTravel - (constraints.max_eta_minutes ?? 0)}:${exactDish.prep_minutes + exactTravel}`;
      else if (exactDish.price * quantity > maximum && Number.isFinite(maximum)) {
        conflict_hint = `BUDGET_EXCEEDED:${exactDish.price * quantity - maximum}:${exactDish.price * quantity}`;
      }
    }
  }
  return { ok: true, restaurants: [...grouped.values()], match_count: candidates.length, next_cursor,
    reason: candidates.length ? undefined : 'NO_ELIGIBLE_DISHES',
    ...(conflict_hint ? { conflict_hint } : {}) };
}

function loadCart(userId: string): CartState {
  const row = one<CartRow>('SELECT version, lines, constraints, warnings FROM commerce_carts WHERE user_id = ?', userId);
  return row ? { version: row.version, lines: JSON.parse(row.lines), constraints: JSON.parse(row.constraints), warnings: JSON.parse(row.warnings) } :
    { version: 0, lines: [], constraints: {}, warnings: [] };
}

function saveCart(userId: string, cart: CartState) {
  run(`INSERT INTO commerce_carts (user_id, version, lines, constraints, warnings) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET version=excluded.version, lines=excluded.lines,
       constraints=excluded.constraints, warnings=excluded.warnings`,
  userId, cart.version, JSON.stringify(cart.lines), JSON.stringify(cart.constraints), JSON.stringify(cart.warnings));
}

function stagedGroup(userId: string) {
  return one<GroupCheckout>('SELECT group_id, group_version, lines FROM group_checkouts WHERE user_id = ?', userId);
}

function activeCart(userId: string) {
  const personal = loadCart(userId);
  const group = stagedGroup(userId);
  return group ? { ...personal, lines: JSON.parse(group.lines) as Line[], constraints: {}, warnings: [] } : personal;
}

// Called inside the group mutation's transaction. Only the personal cart's version advances.
export function unstageGroup(groupId: string) {
  const row = one<{ user_id: string }>('SELECT user_id FROM group_checkouts WHERE group_id = ?', groupId);
  if (!row) return;
  run('DELETE FROM group_checkouts WHERE group_id = ?', groupId);
  const cart = loadCart(row.user_id);
  saveCart(row.user_id, { ...cart, version: cart.version + 1 });
  invalidateConfirmations(row.user_id, 'CART_CHANGED');
  writeEvent(row.user_id, 'CART_UPDATED', 'cart', now(), cart.version + 1);
}

export function stageGroup(userId: string, groupId: string, groupVersion: number, lines: Line[]) {
  const existing = stagedGroup(userId);
  if (existing?.group_id === groupId && existing.group_version === groupVersion) return;
  if (existing) unstageGroup(existing.group_id);
  const cart = loadCart(userId);
  saveCart(userId, { ...cart, version: cart.version + 1 });
  run('INSERT INTO group_checkouts VALUES (?, ?, ?, ?)', userId, groupId, groupVersion, JSON.stringify(lines));
  invalidateConfirmations(userId, 'CART_CHANGED');
  writeEvent(userId, 'CART_UPDATED', 'cart', now(), cart.version + 1);
}

export function groupRestaurants(userId: string) {
  const profile = getProfile(userId);
  return profile ? all<Pick<Restaurant, 'id' | 'name' | 'cuisine'>>(
    'SELECT id, name, cuisine FROM restaurants WHERE city = ? AND is_open = 1 ORDER BY name, id', profile.city) : [];
}

export function groupMenu(hostId: string, userId: string, restaurantId: string) {
  const host = getProfile(hostId);
  const participant = getProfile(userId);
  const restaurant = getRestaurant(restaurantId);
  if (!host || !participant || !restaurant) return [];
  const travel = travelMinutes(host, restaurant);
  const member = { ...participant, city: host.city };
  const max = Math.min(budgetMaximum(host, {}), budgetMaximum(member, {}));
  return all<Dish>('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY name, id', restaurantId)
    .filter(dish => dish.price <= max && !eligibility(host, dish, restaurant, {}, travel) && !eligibility(member, dish, restaurant, {}, travel))
    .map(dish => {
      const { dish_id, name, price, veg_type, allergens, jain_friendly } = dishProjection(dish, restaurant, travel);
      return { dish_id, name, price, veg_type, allergens, jain_friendly };
    });
}

export function validateGroupLines(userId: string, lines: Line[], hostId: string = userId) {
  const profile = getProfile(userId);
  const host = getProfile(hostId);
  if (!profile || !host) return fail('USER_NOT_FOUND', 'A member could not be found.');
  return validateCart({ version: 0, lines, constraints: {}, warnings: [] }, { ...profile, city: host.city });
}

function cartProjection(cart: CartState, profile: Profile) {
  const firstDish = cart.lines.length ? getDish(cart.lines[0].dish_id) : undefined;
  const restaurant = firstDish ? getRestaurant(firstDish.restaurant_id) : undefined;
  const travel_minutes = restaurant && restaurant.city === profile.city ? travelMinutes(profile, restaurant) : 0;
  const items = cart.lines.flatMap((line) => {
    const dish = getDish(line.dish_id);
    if (!dish || !restaurant) return [];
    return [{ ...dishProjection(dish, restaurant, travel_minutes), quantity: line.quantity, unit_price: dish.price,
      line_price: dish.price * line.quantity, line_total: dish.price * line.quantity }];
  });
  const prep_minutes = items.reduce((maximum, item) => Math.max(maximum, item.prep_minutes), 0);
  const budgetLimit = budgetMaximum(profile, cart.constraints);
  return {
    version: cart.version, items, restaurant: restaurant ? restaurantProjection(restaurant, profile) : null,
    total: items.reduce((total, item) => total + item.line_total, 0), currency: 'INR',
    prep_minutes, travel_minutes, eta_minutes: prep_minutes + travel_minutes,
    constraints: cart.constraints, warnings: cart.warnings, profile_budget: profile.budget ?? null,
    max_total: Number.isFinite(budgetLimit) ? budgetLimit : null,
  };
}

function validateCart(cart: CartState, profile: Profile): Failure | undefined {
  let shop: Restaurant | undefined;
  let total = 0;
  for (const line of cart.lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > MAX_QUANTITY) {
      return fail('INVALID_QUANTITY', `Each cart item must have between 1 and ${MAX_QUANTITY} portions.`);
    }
    const dish = getDish(line.dish_id);
    if (!dish) return fail('DISH_NOT_FOUND', 'That dish was not found.', { dish_id: line.dish_id });
    if (shop && shop.id !== dish.restaurant_id) return fail('RESTAURANT_MISMATCH', 'The cart can include dishes from one restaurant.');
    shop ??= getRestaurant(dish.restaurant_id);
    if (!shop) return fail('RESTAURANT_NOT_FOUND', 'That restaurant was not found.');
    const reason = eligibility(profile, dish, shop, cart.constraints, travelMinutes(profile, shop));
    if (reason) return reason;
    total += dish.price * line.quantity;
  }
  const maximum = budgetMaximum(profile, cart.constraints);
  if (cart.lines.length && total > maximum) {
    return fail('BUDGET_EXCEEDED', `₹${total.toLocaleString('en-IN')} is ₹${total - maximum} over the active cart limit.`,
      { total, max_total: maximum, shortfall: total - maximum });
  }
  return undefined;
}

function iso(value: number) {
  return new Date(value).toISOString();
}

function writeEvent(userId: string, type: string, entityId: string, at: number, version: number | null, details: Record<string, unknown> = {}) {
  run(`INSERT INTO commerce_events (user_id, type, entity_id, version, created_at, details) VALUES (?, ?, ?, ?, ?, ?)`,
    userId, type, entityId, version, at, JSON.stringify(details));
}

function invalidateConfirmations(userId: string, code: string) {
  run('UPDATE commerce_confirmations SET revoked = ? WHERE user_id = ? AND consumed_at IS NULL AND revoked IS NULL', code, userId);
}

function budgetAlternative(profile: Profile, cart: CartState, dishId: string) {
  const dish = getDish(dishId);
  const restaurant = dish && getRestaurant(dish.restaurant_id);
  if (!dish || !restaurant) return undefined;
  const line = cart.lines.find((item) => item.dish_id === dishId);
  if (!line) return undefined;
  const otherLines = cart.lines.filter((item) => item.dish_id !== dishId);
  const travel = travelMinutes(profile, restaurant);
  const dishes = all<Dish>('SELECT * FROM dishes WHERE restaurant_id = ? AND price < ? ORDER BY rating DESC, price, id', restaurant.id, dish.price);
  for (const alternative of dishes) {
    if (otherLines.some((item) => item.dish_id === alternative.id)) continue;
    const proposed = { ...cart, lines: [...otherLines, { dish_id: alternative.id, quantity: line.quantity }] };
    if (!validateCart(proposed, profile)) return { ...dishProjection(alternative, restaurant, travel), quantity: line.quantity };
  }
  return undefined;
}

function modifyCart(userId: string, profile: Profile, input: Input) {
  return transaction(() => {
    if (stagedGroup(userId)) return fail('CART_CHANGED', 'Return to your personal cart or edit the group order from the Group order panel.');
    const cart = loadCart(userId);
    const dish_id = String(input.dish_id ?? '').toUpperCase();
    const mode = input.mode ?? 'add';
    const quantity = input.quantity ?? 1;
    const suppliedConstraints = constraintsFrom(input.constraints ?? input.meal_constraints ?? {});
    const sourceId = input.replace_dish_id?.toUpperCase();
    const fingerprint = JSON.stringify({ dish_id, mode, quantity, sourceId, version: input.cart_version, suppliedConstraints });
    if (input.request_id) {
      const saved = one<{ fingerprint: string; response: string }>('SELECT fingerprint, response FROM commerce_requests WHERE user_id = ? AND request_id = ?', userId, input.request_id);
      if (saved) return saved.fingerprint === fingerprint ? JSON.parse(saved.response) : fail('REQUEST_ID_REUSED', 'That request ID was already used for a different cart edit.');
    }
    if (input.cart_version !== undefined && input.cart_version !== cart.version) {
      return fail('CART_CHANGED', 'Your cart changed. Review its current contents before editing.', { cart: cartProjection(cart, profile) });
    }
    if (!['add', 'set', 'remove', 'replace'].includes(mode)) return fail('INVALID_MODE', 'Choose add, set, remove or replace.');
    if (mode !== 'remove' && (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY)) {
      return fail('INVALID_QUANTITY', `Each cart item must have between 1 and ${MAX_QUANTITY} portions.`);
    }
    const lines = cart.lines.map((line) => ({ ...line }));
    const target = lines.findIndex((line) => line.dish_id === dish_id);
    if (mode === 'remove') {
      if (target === -1) return fail('CART_ITEM_NOT_FOUND', 'That dish is not in the cart.');
      lines.splice(target, 1);
    } else if (mode === 'replace') {
      const source = lines.findIndex((line) => line.dish_id === sourceId);
      if (source === -1) return fail('CART_ITEM_NOT_FOUND', 'Select the dish in the cart that you want to replace.');
      const oldDish = getDish(lines[source].dish_id);
      const newDish = getDish(dish_id);
      if (!newDish) return fail('DISH_NOT_FOUND', 'That dish was not found.');
      if (oldDish && oldDish.restaurant_id !== newDish.restaurant_id) {
        return fail('RESTAURANT_MISMATCH', 'Choose a replacement from the current restaurant.');
      }
      const replacementQuantity = input.quantity ?? lines[source].quantity;
      if (target !== -1 && target !== source) {
        lines[target].quantity += replacementQuantity;
        lines.splice(source, 1);
      } else {
        lines[source] = { dish_id, quantity: replacementQuantity };
      }
    } else if (target !== -1) {
      lines[target].quantity = mode === 'add' ? lines[target].quantity + quantity : quantity;
    } else {
      lines.push({ dish_id, quantity });
    }
    const constraints = { ...cart.constraints, ...suppliedConstraints };
    const diets: Diet[] = ['jain', 'veg', 'eggetarian', 'nonveg'];
    if (cart.constraints.diet && constraints.diet &&
        diets.indexOf(cart.constraints.diet) < diets.indexOf(constraints.diet)) {
      constraints.diet = cart.constraints.diet;
    }
    if (cart.constraints.veg_only) constraints.veg_only = true;
    if (suppliedConstraints.budget !== undefined && suppliedConstraints.strict_budget === undefined) constraints.strict_budget = false;
    if (suppliedConstraints.exclude_allergens) {
      constraints.exclude_allergens = [...new Set([...(cart.constraints.exclude_allergens ?? []), ...suppliedConstraints.exclude_allergens])].sort();
    }
    const proposed = { version: cart.version + 1, lines, constraints: lines.length ? constraints : {}, warnings: [] };
    const reason = validateCart(proposed, profile);
    if (reason) {
      return { ...reason, cart: cartProjection(cart, profile), ...(reason.code === 'BUDGET_EXCEEDED' ? { alternative: budgetAlternative(profile, proposed, dish_id) } : {}) };
    }
    saveCart(userId, proposed);
    invalidateConfirmations(userId, 'CART_CHANGED');
    writeEvent(userId, 'CART_UPDATED', 'cart', now(), proposed.version);
    const response = { ok: true, cart: cartProjection(proposed, profile) };
    if (input.request_id) run('INSERT INTO commerce_requests VALUES (?, ?, ?, ?)', userId, input.request_id, fingerprint, JSON.stringify(response));
    return response;
  });
}

function currentQuote(cart: CartState, profile: Profile): Quote {
  return { cart: { ...cartProjection(cart, profile), warnings: [] }, address_summary: profile.address || `${profile.city} city centre`,
    profile_revision: profile.revision ?? 0, lat: profile.lat, lng: profile.lng };
}

function newConfirmation(userId: string, quote: Quote, stage: number, expiration: number) {
  const confirmation_id = randomBytes(32).toString('base64url');
  run(`INSERT INTO commerce_confirmations (digest, user_id, stage, expires_at, quote) VALUES (?, ?, ?, ?, ?)`,
    hash(confirmation_id), userId, stage, expiration, JSON.stringify(quote));
  const { cart, address_summary } = quote;
  const required_approvals = cart.total > EXTRA_APPROVAL_ABOVE ? 2 : 1;
  const expires_at = iso(expiration);
  return { confirmation_id, cart, address_summary, expires_at, required_approvals, stage,
    total: cart.total, currency: cart.currency, eta_minutes: cart.eta_minutes,
    next_action: required_approvals === 2 && stage === 1 ? 'CONFIRM_TO_CONTINUE' : 'CONFIRM_TO_PLACE' };
}

function previewOrder(userId: string, profile: Profile, input: Input) {
  return transaction(() => {
    const group = stagedGroup(userId);
    if (group) {
      const failure = validateGroupCheckout(db, group.group_id, group.group_version, now());
      if (failure) {
        unstageGroup(group.group_id);
        return failure;
      }
    }
    const cart = activeCart(userId);
    const version = input.cart_version ?? input.expected_cart_version;
    if (version !== undefined && version !== cart.version) return fail('CART_CHANGED', 'Your cart changed. Review its current contents before checkout.', { cart: cartProjection(cart, profile) });
    if (!cart.lines.length) return fail('EMPTY_CART', 'Add a dish before reviewing your order.');
    const reason = validateCart(cart, profile);
    if (reason) return reason;
    invalidateConfirmations(userId, 'PREVIEW_SUPERSEDED');
    const preview = newConfirmation(userId, currentQuote(cart, profile), 1, now() + previewLifetime);
    return { ok: true, preview, confirmation_id: preview.confirmation_id };
  });
}

function getOrder(userId: string, id: string) {
  return one<OrderRow>('SELECT * FROM commerce_orders WHERE user_id = ? AND id = ?', userId, id);
}

function eventProjection(event: EventRow) {
  return { id: event.id, type: event.type, entity_id: event.entity_id, version: event.version,
    created_at: iso(event.created_at), ...JSON.parse(event.details) };
}

function orderProjection(order: OrderRow) {
  const quote = JSON.parse(order.quote) as Quote;
  const events = all<EventRow>('SELECT * FROM commerce_events WHERE user_id = ? AND entity_id = ? ORDER BY id', order.user_id, order.id).map(eventProjection);
  return { ...quote.cart, id: order.id, order_id: order.id, address_summary: quote.address_summary, status: order.status,
    placed_at: iso(order.placed_at), updated_at: iso(order.updated_at), estimated_arrival: iso(order.placed_at + quote.cart.eta_minutes * 60_000),
    cancellation_eligible: order.status === 'PLACED' || order.status === 'ACCEPTED', cancelled_reason: order.cancelled_reason,
    simulated: true, events };
}

function placeOrder(userId: string, profile: Profile, input: Input) {
  if (typeof input.confirmation_id !== 'string' || !input.confirmation_id) return fail('INVALID_CONFIRMATION', 'Review the cart to get a confirmation ID.');
  return transaction(() => {
    const digest = hash(input.confirmation_id);
    const confirmation = one<Confirmation>('SELECT * FROM commerce_confirmations WHERE user_id = ? AND digest = ?', userId, digest);
    if (!confirmation) return fail('INVALID_CONFIRMATION', 'Review the cart to get a valid confirmation ID.');
    const at = now();
    if (at >= confirmation.expires_at) return fail('PREVIEW_EXPIRED', 'That checkout review expired. Review the cart again.');
    if (confirmation.consumed_at !== null) {
      const order = confirmation.order_id && getOrder(userId, confirmation.order_id);
      return order ? { ok: true, order: orderProjection(order), replayed: true } : fail('CONFIRMATION_USED', 'That approval was used. Review the current confirmation before continuing.');
    }
    if (confirmation.revoked) return fail(confirmation.revoked, 'Your checkout review is out of date. Review the current cart again.');
    const group = stagedGroup(userId);
    if (group) {
      const failure = validateGroupCheckout(db, group.group_id, group.group_version, at);
      if (failure) {
        unstageGroup(group.group_id);
        return failure;
      }
    }
    const cart = activeCart(userId);
    const original = JSON.parse(confirmation.quote) as Quote;
    if (original.cart.version !== cart.version || original.profile_revision !== (profile.revision ?? 0)) {
      return fail('CART_CHANGED', 'Your cart or delivery profile changed. Review the current cart again.');
    }
    const reason = validateCart(cart, profile);
    if (reason) return reason;
    const quote = currentQuote(cart, profile);
    if (JSON.stringify(quote) !== confirmation.quote) return fail('CART_CHANGED', 'Your cart price, ETA or delivery details changed. Review the current cart again.');
    if (quote.cart.total > EXTRA_APPROVAL_ABOVE && confirmation.stage === 1) {
      run('UPDATE commerce_confirmations SET consumed_at = ? WHERE digest = ?', at, digest);
      const preview = newConfirmation(userId, quote, 2, confirmation.expires_at);
      return { ok: true, code: 'SECOND_CONFIRMATION_REQUIRED', preview, confirmation_id: preview.confirmation_id };
    }
    const id = randomUUID();
    run(`INSERT INTO commerce_orders (id, user_id, confirmation_digest, quote, status, placed_at, updated_at, next_at)
         VALUES (?, ?, ?, ?, 'PLACED', ?, ?, ?)`, id, userId, digest, confirmation.quote, at, at, at + STAGE_SECONDS[1] * simulatorSecond);
    run('UPDATE commerce_confirmations SET consumed_at = ?, order_id = ? WHERE digest = ?', at, id, digest);
    writeEvent(userId, 'PLACED', id, at, null, { status: 'PLACED' });
    if (group) {
      run("UPDATE group_orders SET state = 'placed', version = version + 1 WHERE id = ?", group.group_id);
      unstageGroup(group.group_id);
      return { ok: true, order: orderProjection(getOrder(userId, id)!) };
    }
    saveCart(userId, { version: cart.version + 1, lines: [], constraints: {}, warnings: [] });
    invalidateConfirmations(userId, 'CART_CHANGED');
    writeEvent(userId, 'CART_UPDATED', 'cart', at, cart.version + 1);
    return { ok: true, order: orderProjection(getOrder(userId, id)!) };
  });
}

function advance(order: OrderRow, at: number) {
  let { status, next_at } = order;
  while (next_at !== null && next_at <= at) {
    const nextIndex = STAGES.indexOf(status) + 1;
    const nextStatus = STAGES[nextIndex];
    if (!nextStatus || nextIndex <= 0) break;
    const nextDeadline = nextIndex + 1 < STAGES.length ? order.placed_at + STAGE_SECONDS[nextIndex + 1] * simulatorSecond : null;
    const updated = run('UPDATE commerce_orders SET status = ?, updated_at = ?, next_at = ? WHERE id = ? AND status = ?',
      nextStatus, next_at, nextDeadline, order.id, status);
    if (!updated.changes) break;
    writeEvent(order.user_id, nextStatus, order.id, next_at, null, { status: nextStatus });
    status = nextStatus;
    next_at = nextDeadline;
  }
}

export function tick() {
  const at = now();
  const expired = all<{ group_id: string }>(`SELECT group_id FROM group_checkouts
    JOIN group_orders ON group_orders.id = group_checkouts.group_id WHERE expires_at <= ?`, at);
  if (!expired.length && !one('SELECT id FROM commerce_orders WHERE next_at <= ? LIMIT 1', at)) return;
  transaction(() => {
    for (const group of expired) {
      if (one('SELECT id FROM group_orders WHERE id = ? AND expires_at <= ?', group.group_id, at)) unstageGroup(group.group_id);
    }
    for (const order of all<OrderRow>('SELECT * FROM commerce_orders WHERE next_at <= ? ORDER BY next_at, id', at)) advance(order, at);
  });
}

function orderOperation(userId: string, input: Input, cancel: boolean) {
  return transaction(() => {
    const order = getOrder(userId, input.order_id);
    if (!order) return fail('ORDER_NOT_FOUND', 'That order was not found on your account.');
    const at = now();
    advance(order, at);
    const current = getOrder(userId, order.id)!;
    if (!cancel || current.status === 'CANCELLED') return { ok: true, order: orderProjection(current) };
    if (current.status !== 'PLACED' && current.status !== 'ACCEPTED') {
      return fail('TOO_LATE_TO_CANCEL', 'The restaurant has already started preparing this order.', { order: orderProjection(current) });
    }
    run(`UPDATE commerce_orders SET status='CANCELLED', updated_at=?, next_at=NULL, cancelled_reason=? WHERE user_id=? AND id=?`,
      at, input.reason ?? null, userId, current.id);
    writeEvent(userId, 'CANCELLED', current.id, at, null, { status: 'CANCELLED' });
    return { ok: true, order: orderProjection(getOrder(userId, current.id)!) };
  });
}

export function profileChanged(userId: string, inTransaction = false) {
  const revalidate = () => {
    const profile = getProfile(userId);
    if (!profile) return;
    const groups = all<{ group_id: string }>(`SELECT group_id FROM group_members
      JOIN group_orders ON group_orders.id = group_members.group_id WHERE user_id = ? AND state = 'open'`, userId);
    for (const { group_id } of groups) {
      run('UPDATE group_orders SET version = version + 1 WHERE id = ?', group_id);
      unstageGroup(group_id);
    }
    const cart = loadCart(userId);
    const proposed: CartState = { version: cart.version + 1, lines: [], constraints: cart.constraints, warnings: [] };
    for (const line of cart.lines) {
      const attempt = { ...proposed, lines: [...proposed.lines, line] };
      const reason = validateCart(attempt, profile);
      if (reason) proposed.warnings.push(`Removed ${getDish(line.dish_id)?.name ?? line.dish_id}. ${reason.message}`);
      else proposed.lines.push(line);
    }
    if (!proposed.lines.length) proposed.constraints = {};
    saveCart(userId, proposed);
    invalidateConfirmations(userId, 'CART_CHANGED');
    writeEvent(userId, 'PROFILE_UPDATED', 'cart', now(), proposed.version);
  };
  if (inTransaction) revalidate();
  else transaction(revalidate);
}

export function listOrders(userId: string) {
  tick();
  return all<OrderRow>('SELECT * FROM commerce_orders WHERE user_id = ? ORDER BY placed_at DESC, rowid DESC', userId).map(orderProjection);
}

export function listEvents(userId: string, after = 0) {
  return all<EventRow>('SELECT * FROM commerce_events WHERE user_id = ? AND id > ? ORDER BY id LIMIT 200', userId, after).map(eventProjection);
}

export function commerceSnapshot(userId: string) {
  const profile = getProfile(userId);
  const orders = listOrders(userId);
  return { cart: profile ? cartProjection(activeCart(userId), profile) : null, orders,
    event_id: one<{ id: number }>('SELECT id FROM commerce_events WHERE user_id = ? ORDER BY id DESC LIMIT 1', userId)?.id ?? 0 };
}

function usualOrder(userId: string, profile: Profile) {
  const candidateOrders = all<OrderRow>(`SELECT * FROM commerce_orders WHERE user_id = ? AND status = 'DELIVERED'
     AND placed_at > COALESCE((SELECT cutoff FROM memory_reset WHERE user_id = ?), 0)
     ORDER BY placed_at DESC, rowid DESC LIMIT 20`, userId, userId);
  const repeated = new Map<string, { count: number; cart: Cart }>();
  for (const order of candidateOrders) {
    const quote = JSON.parse(order.quote) as Quote;
    const lines = quote.cart.items.map(({ dish_id, quantity }) => ({ dish_id, quantity }));
    const state = { version: 0, lines, constraints: {}, warnings: [] };
    if (validateCart(state, profile)) continue;
    const key = JSON.stringify([...lines].sort((a, b) => a.dish_id.localeCompare(b.dish_id)));
    const previous = repeated.get(key);
    if (previous) previous.count += 1;
    else repeated.set(key, { count: 1, cart: cartProjection(state, profile) });
  }
  const usual = [...repeated.values()].sort((a, b) => b.count - a.count)[0];
  return usual ? { items: usual.cart.items, restaurant: usual.cart.restaurant, total: usual.cart.total,
    currency: usual.cart.currency, eta_minutes: usual.cart.eta_minutes, past_orders: usual.count } : null;
}

export function listFavourites(userId: string) {
  const profile = getProfile(userId);
  if (!profile) return [];
  const rows = all<{ dish_id: string }>('SELECT dish_id FROM saved_favourites WHERE user_id = ? ORDER BY created_at DESC LIMIT 10', userId);
  return rows.flatMap(({ dish_id }) => {
    const dish = getDish(dish_id);
    const restaurant = dish ? getRestaurant(dish.restaurant_id) : undefined;
    if (!dish || !restaurant) return [];
    const travel = restaurant.city === profile.city ? travelMinutes(profile, restaurant) : 0;
    const eligible = !eligibility(profile, dish, restaurant, {}, travel);
    return [{ ...dishProjection(dish, restaurant, travel), eligible }];
  });
}

export function setFavourite(userId: string, dishId: string, save: boolean) {
  const id = dishId.toUpperCase();
  if (!getDish(id)) return fail('DISH_NOT_FOUND', 'That dish was not found.');
  if (save) {
    run('INSERT OR REPLACE INTO saved_favourites(user_id, dish_id, created_at) VALUES(?, ?, ?)', userId, id, now());
  } else {
    run('DELETE FROM saved_favourites WHERE user_id = ? AND dish_id = ?', userId, id);
  }
  return { ok: true, favourites: listFavourites(userId) };
}

export function preferenceInsights(userId: string) {
  const delivered = all<OrderRow>(`SELECT * FROM commerce_orders WHERE user_id = ? AND status = 'DELIVERED'
     AND placed_at > COALESCE((SELECT cutoff FROM memory_reset WHERE user_id = ?), 0)
     ORDER BY placed_at DESC, rowid DESC LIMIT 20`, userId, userId);
  if (!delivered.length) return { orders_count: 0, favourite_restaurant: null, preferred_spice: null, typical_spend: null, top_dishes: [] as Array<{ dish_id: string; name: string; count: number }> };
  const restCounts = new Map<string, { name: string; count: number }>();
  const dishCounts = new Map<string, { dish_id: string; name: string; count: number }>();
  let spiceSum = 0;
  let spiceN = 0;
  let totalSum = 0;
  for (const order of delivered) {
    const quote = JSON.parse(order.quote) as Quote;
    totalSum += quote.cart.total;
    const r = quote.cart.restaurant;
    if (r) {
      const prev = restCounts.get(r.id) ?? { name: r.name, count: 0 };
      prev.count += 1;
      restCounts.set(r.id, prev);
    }
    for (const item of quote.cart.items) {
      const prev = dishCounts.get(item.dish_id) ?? { dish_id: item.dish_id, name: item.name, count: 0 };
      prev.count += item.quantity;
      dishCounts.set(item.dish_id, prev);
      if (Number.isFinite(item.spice_level)) { spiceSum += item.spice_level; spiceN += 1; }
    }
  }
  const favRest = [...restCounts.values()].sort((a, b) => b.count - a.count)[0]?.name ?? null;
  const topDishes = [...dishCounts.values()].sort((a, b) => b.count - a.count).slice(0, 3);
  return {
    orders_count: delivered.length,
    favourite_restaurant: favRest,
    preferred_spice: spiceN ? Math.round((spiceSum / spiceN) * 10) / 10 : null,
    typical_spend: Math.round(totalSum / delivered.length),
    top_dishes: topDishes,
  };
}

export function execute(userId: string, tool: string, input: Input = {}) {
  const profile = getProfile(userId);
  if (!profile) return fail('USER_NOT_FOUND', 'The account could not be found.');
  for (const rules of [profile.allergens, input.exclude_allergens, input.constraints?.exclude_allergens, input.meal_constraints?.exclude_allergens]) {
    if (normalizeAllergens(rules).some(name => !ALLERGENS.has(name))) {
      return fail('UNKNOWN_ALLERGEN', 'Unrecognized exclusion. Use peanut, tree_nut, egg, dairy, gluten, soy or shellfish.');
    }
  }
  if (input.constraints && input.meal_constraints) return fail('INVALID_INPUT','Supply only one set of meal constraints.');
  switch (tool) {
    case 'search_restaurants': return search(profile, input, false);
    case 'get_menu': return input.restaurant_id ? search(profile, input, true) : fail('RESTAURANT_NOT_FOUND', 'Choose a restaurant ID.');
    case 'add_to_cart': return modifyCart(userId, profile, input);
    case 'view_cart': return { ok: true, cart: cartProjection(activeCart(userId), profile),
      ...(input.include_usual ? { usual: usualOrder(userId, profile) } : {}) };
    case 'preview_order': return previewOrder(userId, profile, input);
    case 'place_order': return placeOrder(userId, profile, input);
    case 'track_order': return orderOperation(userId, input, false);
    case 'cancel_order': return orderOperation(userId, input, true);
    default: return fail('UNKNOWN_TOOL', 'That commerce operation does not exist.');
  }
}
