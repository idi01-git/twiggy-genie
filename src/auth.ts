import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CookieOptions, Express, Request, Response } from 'express';
import { z } from 'zod';
import { profileChanged } from './commerce.js';

const sessionCookie = 'twiggy_session';
const bearerLifetimeSeconds = 24 * 60 * 60;
const sessionLifetimeSeconds = 7 * bearerLifetimeSeconds;
const sessionPattern = /^tws_[A-Za-z0-9_-]{43}$/;
const tokenPattern = /^twg_[A-Za-z0-9_-]{43}$/;
const passwordOptions = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const dummySalt = randomBytes(16);
const dummyHash = randomBytes(64);

export const centres = {
  Bengaluru: [12.96801, 77.58710],
  Chennai: [13.06893, 80.27467],
  Delhi: [28.62248, 77.21457],
  Hyderabad: [17.38923, 78.48036],
  Mumbai: [19.05897, 72.87822],
  Pune: [18.51159, 73.87447],
} as const;

type City = keyof typeof centres;
const cities = Object.entries(centres).map(([city]) => city as City);
const cityAliases = new Map<string, City>([
  ...cities.map((city): [string, City] => [city.toLowerCase(), city]),
  ['bangalore', 'Bengaluru'], ['bombay', 'Mumbai'], ['new delhi', 'Delhi'], ['madras', 'Chennai'], ['poona', 'Pune'],
]);
const allergens = new Set(['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']);
const allergenAliases = new Map([
  ['milk', 'dairy'], ['eggs', 'egg'], ['peanuts', 'peanut'], ['groundnut', 'peanut'], ['groundnuts', 'peanut'],
  ['moongfali', 'peanut'], ['mungfali', 'peanut'], ['prawn', 'shellfish'], ['prawns', 'shellfish'],
  ['shrimp', 'shellfish'], ['soya', 'soy'], ['tree_nuts', 'tree_nut'],
]);

const citySchema = z.string().trim().transform((text, context) => {
  const city = cityAliases.get(text.toLowerCase());
  if (city) return city;
  context.addIssue({ code: z.ZodIssueCode.custom, message: `Choose a supported city (${cities.join(', ')}).` });
  return z.NEVER;
});
const allergensSchema = z.array(z.string().trim().min(1).max(40)).max(24).transform((items, context) => {
  const result = new Set<string>();
  for (const [index, item] of items.entries()) {
    const key = item.toLowerCase().replace(/[\s-]+/g, '_');
    if (key === 'nut' || key === 'nuts') {
      result.add('peanut');
      result.add('tree_nut');
      continue;
    }
    const allergen = allergenAliases.get(key) ?? key;
    if (!allergens.has(allergen)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [index], message: `Unknown allergen. Choose from ${[...allergens].join(', ')}.` });
      continue;
    }
    result.add(allergen);
  }
  return [...result].sort();
});
const profileSchema = z.object({
  diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
  city: citySchema.optional(),
  allergens: allergensSchema.optional(),
  budget: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  address: z.string().trim().max(140).regex(/^[^\p{Cc}]*$/u).optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
}).strict();
const evalProfileSchema = profileSchema.required({ diet: true, city: true });
const credentialSchema = z.object({
  email: z.string().trim().max(254).email().transform(email => email.toLowerCase()),
  password: z.string().min(8).max(256),
});
const signupSchema = credentialSchema.extend({ profile: profileSchema.optional() });

type ProfileInput = z.output<typeof profileSchema>;
export type Profile = Required<ProfileInput> & { revision: number };
interface User {
  id: string;
  kind: 'account' | 'guest' | 'eval';
  email: string | null;
  password_hash: Uint8Array | null;
  password_salt: Uint8Array | null;
  profile: string;
}

let database: DatabaseSync;

export function initAuth(db: DatabaseSync) {
  database = db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('account', 'guest', 'eval')),
      email TEXT UNIQUE,
      password_hash BLOB,
      password_salt BLOB,
      profile TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      CHECK ((kind = 'account' AND email IS NOT NULL AND password_hash IS NOT NULL AND password_salt IS NOT NULL)
        OR (kind IN ('guest', 'eval') AND email IS NULL AND password_hash IS NULL AND password_salt IS NULL))
    );
    CREATE TABLE IF NOT EXISTS auth_credentials (
      digest TEXT PRIMARY KEY,
      id TEXT,
      label TEXT,
      created_at INTEGER,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('session', 'api')),
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_credentials_expiry ON auth_credentials(expires_at);
  `);
  const cols = database.prepare('PRAGMA table_info(auth_credentials)').all() as Array<{ name: string }>;
  if (!cols.some(col => col.name === 'id')) database.exec('ALTER TABLE auth_credentials ADD COLUMN id TEXT');
  if (!cols.some(col => col.name === 'label')) database.exec('ALTER TABLE auth_credentials ADD COLUMN label TEXT');
  if (!cols.some(col => col.name === 'created_at')) database.exec('ALTER TABLE auth_credentials ADD COLUMN created_at INTEGER');
}

function profileFrom(input: ProfileInput, previous?: Profile): Profile {
  const city = input.city ?? previous?.city ?? 'Bengaluru';
  const sameCity = previous?.city === city;
  const [centreLat, centreLng] = centres[city];
  const lat = input.lat ?? (sameCity ? previous?.lat : undefined) ?? centreLat;
  const lng = input.lng ?? (sameCity ? previous?.lng : undefined) ?? centreLng;
  const cityLabel = lat === centreLat && lng === centreLng ? `${city} city centre` : `${city} delivery pin`;
  const savedAddress = sameCity && previous.address !== `${city} city centre` && previous.address !== `${city} delivery pin` ? previous.address : undefined;
  return {
    diet: input.diet ?? previous?.diet ?? 'veg',
    city,
    allergens: input.allergens ?? previous?.allergens ?? [],
    budget: input.budget === undefined ? previous?.budget ?? null : input.budget,
    address: (input.address === undefined ? savedAddress : input.address) || cityLabel,
    lat,
    lng,
    revision: previous?.revision ?? 0,
  };
}

function transaction<T>(step: () => T): T {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = step();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function userById(userId: string) {
  return database.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as User | undefined;
}

export function readProfile(userId: string): Profile | undefined {
  const row = database.prepare('SELECT profile FROM users WHERE id = ?').get(userId);
  return row ? JSON.parse(String(row.profile)) as Profile : undefined;
}

function view(user: User, profile: Profile = JSON.parse(user.profile) as Profile) {
  return { profile, email: user.email, guest: user.kind !== 'account' };
}

function digest(secret: string) {
  return createHash('sha256').update(secret).digest('hex');
}

function createCredential(userId: string, kind: 'api' | 'session', ttlSeconds: number, label?: string) {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds < 0 || ttlSeconds > sessionLifetimeSeconds) throw new RangeError('Invalid credential lifetime');
  const prefix = kind === 'session' ? 'tws_' : 'twg_';
  const secret = prefix + randomBytes(32).toString('base64url');
  const now = Date.now();
  const id = randomUUID().slice(0, 12);
  database.prepare('DELETE FROM auth_credentials WHERE expires_at <= ?').run(now);
  database.prepare('INSERT INTO auth_credentials (digest, id, label, created_at, user_id, kind, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(digest(secret), id, label?.trim().slice(0, 48) || (kind === 'api' ? 'MCP client token' : null), now, userId, kind, Math.floor(now + ttlSeconds * 1000));
  return secret;
}

export function issueToken(userId: string, ttlSeconds = bearerLifetimeSeconds, label?: string) {
  return createCredential(userId, 'api', ttlSeconds, label);
}

export function revokeToken(token: string) {
  if (!tokenPattern.test(token)) return;
  database.prepare("DELETE FROM auth_credentials WHERE digest = ? AND kind = 'api'").run(digest(token));
}

function findCredential(secret: string, kind: 'api' | 'session') {
  const row = database.prepare('SELECT user_id FROM auth_credentials WHERE digest = ? AND kind = ? AND expires_at > ?')
    .get(digest(secret), kind, Date.now());
  return row?.user_id as string | undefined;
}

function getSessionCookie(req: Request) {
  const pairs = req.headers.cookie?.split(';') ?? [];
  const sessions = pairs.map(pair => pair.trim()).filter(pair => pair.startsWith(`${sessionCookie}=`));
  const value = sessions.length === 1 ? sessions[0].slice(sessionCookie.length + 1) : undefined;
  return value && sessionPattern.test(value) ? value : undefined;
}

function sessionUser(req: Request) {
  const session = getSessionCookie(req);
  return session ? findCredential(session, 'session') : undefined;
}

export function authenticate(req: Request, bearerOnly = false): string | undefined {
  const authorization = req.headers.authorization;
  if (authorization !== undefined) {
    const value = /^Bearer ([^\s]+)$/i.exec(authorization)?.[1];
    return value && tokenPattern.test(value) ? findCredential(value, 'api') : undefined;
  }
  return bearerOnly ? undefined : sessionUser(req);
}

function cookieOptions(req: Request): CookieOptions {
  return { httpOnly: true, secure: req.secure || process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' };
}

function endSession(req: Request) {
  const existing = getSessionCookie(req);
  if (existing) database.prepare("DELETE FROM auth_credentials WHERE digest = ? AND kind = 'session'").run(digest(existing));
}

function setSession(req: Request, res: Response, userId: string) {
  const next = createCredential(userId, 'session', sessionLifetimeSeconds);
  endSession(req);
  res.cookie(sessionCookie, next, { ...cookieOptions(req), maxAge: sessionLifetimeSeconds * 1000 });
}

function deriveKey(password: string, salt: Uint8Array) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, passwordOptions, (error, key) => error ? reject(error) : resolve(key));
  });
}

function createAnonymous(kind: 'guest' | 'eval', profile: Profile) {
  const id = randomUUID();
  const json = JSON.stringify(profile);
  database.prepare('INSERT INTO users (id, kind, profile, created_at) VALUES (?, ?, ?, ?)')
    .run(id, kind, json, Date.now());
  return id;
}

function problem(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ ok: false, code, message });
}

function validationError(res: Response, error: z.ZodError) {
  const issue = error.issues[0];
  return problem(res, 400, 'INVALID_INPUT', issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message);
}

function unauthorized(res: Response) {
  return problem(res, 401, 'UNAUTHORIZED', 'Sign in or provide a valid bearer token.');
}

export function registerAuth(app: Express) {
  app.use(['/api/auth', '/api/eval/token', '/api/profile', '/api/token'], (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.post('/api/auth/signup', async (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const { email, password, profile: values } = parsed.data;
    const id = randomUUID();
    const profile = profileFrom(values ?? {});
    const salt = randomBytes(16);
    const hash = await deriveKey(password, salt);
    const created = database.prepare(`
      INSERT INTO users (id, kind, email, password_hash, password_salt, profile, created_at)
      VALUES (?, 'account', ?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING
    `).run(id, email, hash, salt, JSON.stringify(profile), Date.now());
    if (!created.changes) return problem(res, 409, 'EMAIL_IN_USE', 'An account already uses that email. Sign in to continue.');
    setSession(req, res, id);
    return res.status(201).json({ profile, email, guest: false });
  });

  app.post('/api/auth/login', async (req, res) => {
    const parsed = credentialSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const { email, password } = parsed.data;
    const user = database.prepare("SELECT * FROM users WHERE email = ? AND kind = 'account'").get(email) as unknown as User | undefined;
    const key = await deriveKey(password, user?.password_salt ?? dummySalt);
    const matches = timingSafeEqual(key, user?.password_hash ?? dummyHash);
    if (!user || !matches) return problem(res, 401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    setSession(req, res, user.id);
    return res.json(view(user));
  });

  app.post('/api/auth/logout', (req, res) => {
    endSession(req);
    res.clearCookie(sessionCookie, cookieOptions(req));
    return res.json({ ok: true });
  });

  app.post('/api/auth/guest', (req, res) => {
    const profile = profileFrom({ budget: 500 });
    const id = createAnonymous('guest', profile);
    setSession(req, res, id);
    return res.json({ profile, email: null, guest: true });
  });

  app.post('/api/eval/token', (req, res) => {
    const parsed = evalProfileSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const token = transaction(() => issueToken(createAnonymous('eval', profileFrom(parsed.data))));
    return res.json({ token });
  });

  app.get('/api/profile', (req, res) => {
    const id = authenticate(req);
    const user = id && userById(id);
    return user ? res.json(view(user)) : unauthorized(res);
  });

  app.patch('/api/profile', (req, res) => {
    const id = authenticate(req);
    if (!id) return unauthorized(res);
    const parsed = profileSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const updated = transaction(() => {
      const user = userById(id);
      if (!user) return undefined;
      const previous = JSON.parse(user.profile) as Profile;
      const profile = profileFrom(parsed.data, previous);
      if (JSON.stringify(previous) === JSON.stringify(profile)) return view(user, previous);
      profile.revision += 1;
      database.prepare('UPDATE users SET profile = ? WHERE id = ?').run(JSON.stringify(profile), user.id);
      profileChanged(user.id, true);
      return view(user, profile);
    });
    return updated ? res.json(updated) : unauthorized(res);
  });

  app.post('/api/token', (req, res) => {
    const id = sessionUser(req);
    const label = typeof req.body?.label === 'string' ? req.body.label : undefined;
    return id ? res.json({ token: issueToken(id, bearerLifetimeSeconds, label) }) : unauthorized(res);
  });

  app.get('/api/tokens', (req, res) => {
    const id = sessionUser(req);
    if (!id) return unauthorized(res);
    const rows = database.prepare(
      "SELECT id, label, created_at, expires_at FROM auth_credentials WHERE user_id = ? AND kind = 'api' AND expires_at > ? ORDER BY created_at DESC LIMIT 30",
    ).all(id, Date.now()) as Array<{ id: string | null; label: string | null; created_at: number | null; expires_at: number }>;
    return res.json({
      tokens: rows.map(row => ({
        id: row.id ?? 'legacy',
        label: row.label ?? 'MCP client token',
        created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
        expires_at: new Date(row.expires_at).toISOString(),
      })),
    });
  });

  app.delete('/api/tokens/:tokenId', (req, res) => {
    const id = sessionUser(req);
    if (!id) return unauthorized(res);
    const tokenId = req.params.tokenId;
    if (!tokenId || tokenId.length > 32) return problem(res, 400, 'INVALID_INPUT', 'Invalid token ID.');
    database.prepare("DELETE FROM auth_credentials WHERE user_id = ? AND kind = 'api' AND id = ?").run(id, tokenId);
    return res.json({ ok: true });
  });

  app.delete('/api/token', (req, res) => {
    const id = sessionUser(req);
    if (!id) return unauthorized(res);
    const token = req.body?.token;
    if (typeof token !== 'string' || !tokenPattern.test(token)) return problem(res, 400, 'INVALID_INPUT', 'Provide the token to revoke.');
    database.prepare("DELETE FROM auth_credentials WHERE digest = ? AND user_id = ? AND kind = 'api'").run(digest(token), id);
    return res.json({ ok: true });
  });
}
