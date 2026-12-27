import express, { type Request, type Response, type ErrorRequestHandler } from 'express';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';
import { authenticate, initAuth, issueToken, readProfile, registerAuth, revokeToken } from './auth.js';
import { commerceSnapshot, execute, initCommerce, listOrders, tick } from './commerce.js';
import { chat } from './genie.js';
import { confirmed } from './genie/intent.js';
import { handleMcp, openTools, validateInput } from './mcp.js';

const env = process.env;
const path = env.DB_PATH || 'storage/twiggy.sqlite';
if (path !== ':memory:') mkdirSync(dirname(path), {recursive:true});
const db = new DatabaseSync(path);
db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
initAuth(db);
initCommerce(db);
db.exec(`CREATE TABLE IF NOT EXISTS chats (
  user_id TEXT PRIMARY KEY REFERENCES users(id), state TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS turns (
  user_id TEXT REFERENCES users(id), message_id TEXT, text TEXT NOT NULL,
  response TEXT NOT NULL, PRIMARY KEY(user_id,message_id)
);`);

const app = express();
app.disable('x-powered-by');
if (env.TRUST_PROXY === '1') app.set('trust proxy', 1);
const limits = new Map<string,number>();
setInterval(() => limits.clear(), 60000).unref();

app.use((req,res,next) => {
  res.set('X-Content-Type-Options','nosniff');
  res.set('Referrer-Policy','no-referrer');
  res.set('X-Frame-Options','DENY');
  res.set('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; base-uri 'none'; object-src 'none'");
  next();
});
app.use(['/api','/mcp'], (req,res,next) => {
  res.set('Cache-Control','no-store');
  const origin = req.get('origin');
  const allowed = env.PUBLIC_ORIGIN || req.protocol + '://' + req.get('host');
  if (origin && origin !== allowed && !(env.MCP_ORIGINS?.split(',').includes(origin) && req.baseUrl === '/mcp')) {
    res.status(403).json({message:'This origin is not allowed.'});
    return;
  }
  if (req.method === 'POST' && ['/auth/login','/auth/signup','/auth/guest','/eval/token','/chat'].includes(req.path)) {
    const key = req.ip + ':' + req.path;
    const used = (limits.get(key) ?? 0) + 1;
    limits.set(key, used);
    const cap = ['/auth/login','/auth/signup'].includes(req.path) ? 20 : 240;
    if (used > cap) {
      res.set('Retry-After','60').status(429).json({message:'Too many requests. Try again in one minute.'});
      return;
    }
  }
  next();
});
app.use(express.json({limit:'64kb'}));
app.get('/health', (_req,res) => {
  db.prepare('SELECT 1 FROM users LIMIT 1').get();
  res.json({ok:true,service:'twiggy',commit:env.COMMIT_SHA || 'local'});
});
registerAuth(app);
app.all('/mcp', async (req,res) => {
  const id = authenticate(req,true);
  if (!id) {
    res.set('WWW-Authenticate','Bearer realm="Twiggy"').status(401).json({message:'Valid bearer token required.'});
    return;
  }
  await handleMcp(req,res,id);
});

app.use('/api',(req,res,next) => {
  const user = authenticate(req);
  if (!user) {res.status(401).json({message:'Please sign in.'}); return;}
  res.locals.user = user;
  next();
});

function query(req:Request) {
  const out: Record<string,unknown> = {...req.query};
  for (const key of ['max_price','min_rating','max_eta_minutes','min_spice','max_spice','quantity','limit']) {
    if (typeof out[key] === 'string') out[key] = Number(out[key]);
  }
  for (const key of ['include_usual','veg_only','strict_budget']) {
    if (out[key] === 'true' || out[key] === 'false') out[key] = out[key] === 'true';
  }
  if (typeof out.exclude_allergens === 'string') out.exclude_allergens = out.exclude_allergens.split(',');
  return out;
}
function commerce(tool:string) {
  return (req:Request,res:Response) => {
    const args = req.method === 'GET' ? query(req) : req.body ?? {};
    const parsed = validateInput(tool, {...args,...req.params});
    const result = execute(res.locals.user,tool,parsed);
    res.status(result.ok ? 200 : 422).json(result);
  };
}
app.get('/api/restaurants',commerce('search_restaurants'));
app.get('/api/restaurants/:restaurant_id/menu',commerce('get_menu'));
app.get('/api/cart',commerce('view_cart'));
app.post('/api/cart/items',commerce('add_to_cart'));
app.post('/api/orders/preview',commerce('preview_order'));
app.post('/api/orders',commerce('place_order'));
app.get('/api/orders',(_req,res) => res.json({orders:listOrders(res.locals.user)}));
app.get('/api/orders/:order_id',commerce('track_order'));
app.post('/api/orders/:order_id/cancel',commerce('cancel_order'));

function startEvents(res:Response) {
  res.set({'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'});
  res.flushHeaders();
}
function send(res:Response,event:string,data:unknown) {
  if (!res.destroyed) res.write('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n');
}
app.get('/api/events',(req,res) => {
  const user = res.locals.user;
  startEvents(res);
  let last = -1;
  let heartbeat = Date.now();
  function refresh() {
    if (authenticate(req) !== user) {res.end();return;}
    const snapshot = commerceSnapshot(user);
    if (snapshot.event_id !== last) {
      last = snapshot.event_id;
      res.write('id: '+last+'\n');
      send(res,'snapshot',snapshot);
    } else if (Date.now() - heartbeat >= 15000) {
      res.write(': heartbeat\n\n');
      heartbeat = Date.now();
    }
  }
  const timer = setInterval(refresh,1000);
  res.once('close',()=>clearInterval(timer));
  refresh();
});

const turnSchema = z.object({
  text:z.string().trim().min(1).max(2000),
  message_id:z.string().min(1).max(128).default(()=>randomUUID()),
  review_message_id:z.string().min(1).max(128).nullable().optional(),
});
const active = new Set<string>();
function safe<T>(value:T): T {
  return JSON.parse(JSON.stringify(value,(key,v)=> /^(confirmation_id|authorization|token|password)$/i.test(key) ? undefined : v));
}
app.get('/api/chat',(_req,res) => {
  const rows = db.prepare('SELECT message_id,text,response FROM turns WHERE user_id=? ORDER BY rowid DESC LIMIT 30').all(res.locals.user);
  res.json({messages:rows.reverse().map(r=>({id:r.message_id,text:r.text,result:JSON.parse(String(r.response))}))});
});
app.post('/api/chat',async(req,res) => {
  const {text,message_id,review_message_id} = turnSchema.parse(req.body);
  const user:string = res.locals.user;
  const old = db.prepare('SELECT text,response FROM turns WHERE user_id=? AND message_id=?').get(user,message_id);
  if (old) {
    if (old.text !== text) {res.status(409).json({message:'That message ID has already been used.'});return;}
    res.json(JSON.parse(String(old.response)));
    return;
  }
  if (active.has(user)) {res.status(409).json({message:'Please wait for the previous reply.'});return;}
  const stream = req.get('accept')?.includes('text/event-stream');
  const row = db.prepare('SELECT state FROM chats WHERE user_id=?').get(user);
  const state = JSON.parse(String(row?.state || '{}'));
  const profile = readProfile(user)!;
  if (state.revision !== profile.revision) {
    delete state.genie;
    state.revision = profile.revision;
  }
  // Browser consent must refer to the actual card in that tab, even if another
  // tab has already generated a newer preview with identical line items.
  if (confirmed(text) && state.genie?.approval &&
      (!req.headers.authorization || review_message_id !== undefined) &&
      review_message_id !== state.lastReview) {
    res.status(409).json({message:'This review has changed. Ask Genie to review your cart again.'});
    return;
  }
  const token = issueToken(user,90);
  active.add(user);
  let client:Awaited<ReturnType<typeof openTools>> | undefined;
  try {
    if (stream) startEvents(res);
    client = await openTools('http://127.0.0.1:'+req.socket.localPort+'/mcp',token);
    const trace:unknown[] = [];
    const result = await chat(text,state,profile,async (name,input) => {
      if (trace.length >= 12) throw new Error('Tool limit reached');
      if (stream) send(res,'tool_start',{name});
      const start = performance.now();
      const value = await client!.call(name,input);
      const {restaurants,dishes,...compact} = value;
      const item = safe({name,input,result:{...compact,restaurants_found:restaurants?.length,dishes_found:dishes?.length},ms:Math.round(performance.now()-start)});
      trace.push(item);
      if (stream) send(res,'tool',item);
      return value;
    });
    const response = safe({...result,trace});
    state.lastReview = result.preview ? message_id : null;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT OR REPLACE INTO chats(user_id,state) VALUES(?,?)').run(user,JSON.stringify(state));
      db.prepare('INSERT INTO turns(user_id,message_id,text,response) VALUES(?,?,?,?)').run(user,message_id,text,JSON.stringify(response));
      db.exec('COMMIT');
    } catch (error) {db.exec('ROLLBACK');throw error;}
    if (!stream) {res.json(response);return;}
    for (const part of result.reply.match(/(?:\S+\s*){1,3}/gu) ?? []) {
      if (res.destroyed) break;
      send(res,'delta',{text:part});
      await pause(24);
    }
    send(res,'done',response);
    res.end();
  } finally {
    active.delete(user);
    revokeToken(token);
    await client?.close().catch(()=>{});
  }
});

app.use(express.static('dist'));
app.use((_req,res)=>res.status(404).json({message:'Resource not found.'}));
const onError:ErrorRequestHandler = (error,_req,res,_next) => {
  if (res.headersSent) {
    send(res,'error',{message:'The request was interrupted. Check your cart before retrying.'});
    res.end();
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({code:'INVALID_INPUT',message:error.issues[0]?.message ?? 'Invalid input.'});
    return;
  }
  if (error.status === 400 || error.status === 413) {
    res.status(error.status).json({message:'Invalid or oversized request.'});
    return;
  }
  console.error(error.name,error.code ?? 'request failed');
  res.status(500).json({message:'Could not complete the request. Check your cart and try again.'});
};
app.use(onError);
setInterval(tick,1000).unref();
export const server = app.listen(Number(env.PORT ?? 3000),env.HOST || '127.0.0.1',()=>{
  const address = server.address();
  console.log('Twiggy listening on port', typeof address === 'object' ? address?.port : address);
});
