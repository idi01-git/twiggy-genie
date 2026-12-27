import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Profile } from '../eval/catalogue.js';

export const base = new URL(process.env.BASE_URL ?? 'http://127.0.0.1:3000');
export const veg = {diet: 'veg', city: 'Bengaluru', allergens: ['peanut'], budget: 500};
export function request(path: string, token?: string, body?: unknown, method = body ? 'POST' : 'GET', signal?: AbortSignal) {
  return fetch(new URL(path, base), {
    method,
    headers: {
      ...(token && {authorization: 'Bearer ' + token}),
      ...(body !== undefined && {'content-type': 'application/json'}),
      accept: 'application/json',
    },
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(30_000),
    redirect: 'error',
  });
}
export async function api(path: string, token?: string, body?: unknown, method?: string, signal?: AbortSignal) {
  const response = await request('/api/' + path, token, body, method, signal);
  assert.ok(response.ok, path + ' returned HTTP ' + response.status);
  return response.json() as Promise<Record<string, any>>;
}
export async function issue(profile: Profile = veg, signal?: AbortSignal): Promise<string> {
  const { token } = await api('eval/token', undefined, profile, 'POST', signal);
  assert.ok(typeof token === 'string' && token.length > 16, 'missing or invalid eval token');
  return token;
}
export function chat(token: string, text: string, message_id = randomUUID(), signal?: AbortSignal) {
  return api('chat', token, {text, message_id}, 'POST', signal);
}
export async function snapshot(token: string, signal?: AbortSignal) {
  const [{cart}, {orders}] = await Promise.all([
    api('cart', token, undefined, 'GET', signal),
    api('orders', token, undefined, 'GET', signal),
  ]);
  assert.ok(Array.isArray(cart.items) && Array.isArray(orders), 'invalid cart/order snapshot');
  return {cart, orders};
}
