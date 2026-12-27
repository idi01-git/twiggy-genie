import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';

const [, , mode, ...args] = process.argv;
if (args.includes('--base-url')) process.env.BASE_URL = new URL(args[args.indexOf('--base-url')+1]).origin;
const local = !process.env.BASE_URL;
async function start() {
  process.env.HOST = '127.0.0.1';
  process.env.PORT = '0';
  process.env.DB_PATH = ':memory:';
  delete process.env.PUBLIC_ORIGIN;
  if (mode !== 'eval' && mode !== 'eval-extended') process.env.TWIGGY_TEST_TIMERS = '1';
  const {server} = await import('../src/server.js');
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Loopback server did not start');
  process.env.BASE_URL = 'http://127.0.0.1:' + address.port;
  return server;
}
const server = local ? await start() : undefined;
try {
  const suite = mode === 'mcp' ? ['tests/mcp.test.ts'] :
    readdirSync('tests').filter(f => f.endsWith('.test.ts')).map(f => 'tests/'+f);
  const entry = mode === 'eval' ? ['eval/run.ts', ...args] :
    mode === 'eval-extended' ? ['eval/run_extended.ts', ...args] : ['--test','--test-concurrency=1',...suite];
  const child = spawn(process.execPath,['--import','tsx',...entry],{stdio:'inherit'});
  const [code] = await once(child,'exit');
  process.exitCode = code ?? 1;
} finally {
  server?.close();
  server?.closeAllConnections();
}
