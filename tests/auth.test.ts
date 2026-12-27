import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { base, request, veg } from './http.js';

test('signup, profile persistence, logout and login with isolated cookie sessions', async () => {
  const credentials = {email: randomUUID() + '@example.com', password: randomUUID() + 'Aa1!'};
  function call(path: string, cookie = '', body?: unknown, method = body ? 'POST' : 'GET') {
    return fetch(new URL('/api/' + path, base), {
      method,
      headers: {cookie, 'content-type': 'application/json', origin: base.origin},
      body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
  }
  function session(res: Response) {
    assert.ok(res.ok, 'session request failed with status ' + res.status);
    const value = res.headers.get('set-cookie');
    assert.ok(value && /httponly/i.test(value), 'missing HttpOnly session');
    return value.split(';')[0];
  }
  const first = session(await call('auth/signup', '', {...credentials, profile: veg}));
  const update = await call('profile', first, {budget: 650}, 'PATCH');
  assert.ok(update.ok);
  assert.ok((await call('auth/logout', first, {})).ok);
  assert.equal((await call('profile', first)).status, 401);
  const next = session(await call('auth/login', '', credentials));
  assert.ok(next !== first, 'session was not rotated');
  const data = await (await call('profile', next)).json();
  assert.equal(data.profile.budget, 650);
  assert.equal(data.profile.city, veg.city);
  const issued = await call('token', next, {});
  assert.ok(issued.ok);
  const {token} = await issued.json();
  assert.equal((await request('/api/profile', token)).status, 200);
  assert.ok((await call('token', next, {token}, 'DELETE')).ok);
  assert.equal((await request('/api/profile', token)).status, 401);
  assert.equal((await request('/mcp', token, {})).status, 401);
  const second = await (await call('token', next, {label: 'Inspector test'})).json();
  const list = await (await call('tokens', next)).json();
  assert.equal(list.tokens.length, 1);
  assert.equal(list.tokens[0].label, 'Inspector test');
  assert.equal(list.tokens[0].token, undefined);
  assert.ok((await call('tokens/' + list.tokens[0].id, next, {}, 'DELETE')).ok);
  assert.equal((await request('/api/profile', second.token)).status, 401);
  assert.ok((await call('auth/logout', next, {})).ok);
});
