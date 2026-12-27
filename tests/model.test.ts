import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractIntent } from '../src/genie/model.js';

test('Groq can propose a literal search only and fails closed on outage or unsafe output', async t => {
  const original = process.env;
  process.env = {...original, GENIE_API_KEY:'test-only', GENIE_MODEL:'openai/gpt-oss-20b',
    GENIE_BASE_URL:'https://api.groq.com/openai/v1'};
  t.after(() => { process.env = original; });
  const intent = {action:'order' as const, constraints:{}, hinglish:false};
  let output = {action:'browse', dish:'momos'};
  const mock = t.mock.method(globalThis, 'fetch', async (url:string, options:RequestInit) => {
    assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(options.redirect,'error');
    assert.equal(JSON.parse(String(options.body)).max_completion_tokens,384);
    return Response.json({choices:[{message:{content:JSON.stringify(output)}}],usage:{prompt_tokens:100,completion_tokens:30}});
  });
  const query = () => extractIntent('Craving momos',intent);
  const ok = await query();
  assert.equal(ok.intent.action,'browse');
  assert.equal(ok.intent.dish,'momos');
  assert.equal(ok.model.inputTokens,100);
  output = {action:'place_order',dish:'momos'};
  assert.deepEqual((await query()).intent,intent);
  output = {action:'browse',dish:'chicken'};
  assert.equal((await query()).model.fallback,true);
  for (const message of ['me@example.com','1234567890','x'.repeat(401)]) {
    assert.equal((await extractIntent(message,intent)).model.provider,'local');
  }
  assert.equal(mock.mock.callCount(),3);
  mock.mock.mockImplementation(async () => {throw Error('offline');});
  assert.equal((await query()).model.fallback,true);
});
