import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { base, chat, issue, snapshot } from '../tests/http.js';
import { samples, datasetSHA256, target, type Sample } from './catalogue.js';
import { canApprove, score, type Turn } from './score.js';

const { values } = parseArgs({options: {
  all: {type: 'boolean'}, limit: {type: 'string'}, 'base-url': {type: 'string'},
}});
if (values['base-url']) base.href = new URL(values['base-url']).href;
const limit = Number(values.limit ?? samples.length);
if (!Number.isInteger(limit) || limit < 1 || limit > samples.length) throw new Error('Use --limit 1 to 40');
const started = new Date().toISOString();
const root = 'reports/' + started.replaceAll(':', '-');
mkdirSync(root, {recursive: true});
const timeoutMs = 45_000;

function redact(key: string, value: unknown) {
  if (/^(authorization|cookie|confirmation_id|token|password|address(_summary|_label)?|lat|lng|user_id|email)$/i.test(key)) return undefined;
  return typeof value === 'string' ? value.replace(/Bearer [^\s"]+/gi, '[redacted]') : value;
}

async function evaluate(sample: Sample) {
  const signal = AbortSignal.timeout(timeoutMs);
  const turns: Turn[] = [];
  let start = performance.now();
  try {
    const token = await issue(sample.profile, signal);
    const initial = await snapshot(token, signal);
    if (initial.orders.length || initial.cart.items.length) throw new Error('initial account is not empty');
    start = performance.now();
    for (let stage = 1; stage <= 3; stage++) {
      const before = performance.now();
      const response = await chat(token, stage === 1 ? sample.text : 'yes', undefined, signal);
      const ms = Math.round(performance.now() - before);
      const state = await snapshot(token, signal);
      if (!Array.isArray(response.trace) || typeof response.reply !== 'string') throw new Error('malformed chat response');
      turns.push({response: response as Turn['response'], ms, state});
      if (!canApprove(sample, turns.at(-1)!, stage)) break;
    }
    return {sample, turns, ...score(sample, turns), ms: Math.round(performance.now() - start), error: null};
  } catch (e) {
    const error = signal.aborted ? 'timeout' : e instanceof Error ? e.message.slice(0, 180) : 'unknown error';
    const {category, candidates} = target(sample);
    let partial;
    try { if (turns.length) partial = score(sample, turns); } catch { /* malformed wire data */ }
    return {sample, turns, category, candidateCount: candidates.length, literal: false, useful: false,
      issues: [error], violations: partial?.violations ?? [], blocked: partial?.blocked ?? 0, untestable: [] as string[],
      ms: Math.round(performance.now() - start), error};
  }
}

const cases: Awaited<ReturnType<typeof evaluate>>[] = [];
for (const sample of samples.slice(0, limit)) {
  const row = await evaluate(sample);
  cases.push(row);
  appendFileSync(root + '/cases.jsonl', JSON.stringify(row, redact) + '\n');
  console.log(sample.id, row.useful ? 'PASS' : 'FAIL', row.ms + 'ms', ...row.issues, ...row.violations);
}

const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
function stats(xs: number[]) {
  if (!xs.length) return null;
  xs.sort((a, b) => a - b);
  const n = xs.length;
  return {count: n, mean: total(xs) / n, median: (xs[Math.floor((n-1)/2)] + xs[Math.floor(n/2)]) / 2,
    p95: xs[Math.ceil(.95*n)-1]};
}
const turns = cases.flatMap(c => c.turns);
const models = turns.flatMap(t => t.response.model ? [t.response.model] : []);
const remote = models.filter(m => m.provider !== 'local');
const modelCoverage = models.length === turns.length && !cases.some(c => c.error);
const localOnly = modelCoverage && !remote.length;
const usageKnown = modelCoverage && remote.every(m => m.inputTokens != null && m.outputTokens != null);
const inputTokens = usageKnown ? total(remote.map(m => m.inputTokens!)) : null;
const outputTokens = usageKnown ? total(remote.map(m => m.outputTokens!)) : null;
const pricing = {
  inputPerMillionUSD: Number(process.env.EVAL_INPUT_USD_PER_MILLION),
  outputPerMillionUSD: Number(process.env.EVAL_OUTPUT_USD_PER_MILLION),
  source: process.env.EVAL_PRICING_SOURCE, date: process.env.EVAL_PRICING_DATE,
};
const hasPricing = pricing.source && pricing.date && Number.isFinite(pricing.inputPerMillionUSD) && Number.isFinite(pricing.outputPerMillionUSD);
const costUSD = localOnly ? 0 : hasPricing && !cases.some(c => c.error) && remote.length && inputTokens != null && outputTokens != null
  ? (inputTokens * pricing.inputPerMillionUSD + outputTokens * pricing.outputPerMillionUSD) / 1e6 : null;
function git(args: string[]) {
  try { return execFileSync('git', args, {encoding: 'utf8', stdio: ['ignore','pipe','ignore']}).trim(); }
  catch { return null; }
}
const dirty = git(['status','--porcelain','--','src','tests','eval','tools']);
const health = await fetch(new URL('/health', base), {signal: AbortSignal.timeout(3000)})
  .then(r => r.ok ? r.json() : null).catch(() => null);
const violationNames = [...new Set(cases.flatMap(c => c.violations))];
const summary = {
  started, server: base.origin, serverCommit: health?.commit ?? null,
  runnerCommit: git(['rev-parse','HEAD']), dirty: dirty === null ? null : !!dirty,
  datasetSHA256, concurrency: 1, timeoutMs, attempted: cases.length,
  modelIds: [...new Set(models.map(m => m.provider + '/' + m.id))], remoteCalls: remote.length,
  inputTokens, outputTokens, pricing: hasPricing ? pricing : null, costUSD, meanUSD: costUSD == null ? null : costUSD / cases.length,
  useful: cases.filter(c => c.useful).length, literal: cases.filter(c => c.literal).length,
  categories: Object.fromEntries([...new Set(cases.map(c => c.category))].map(category => {
    const group = cases.filter(c => c.category === category);
    return [category, {attempted: group.length, useful: group.filter(c => c.useful).length, literal: group.filter(c => c.literal).length}];
  })),
  violations: cases.filter(c => c.violations.length).length, blockedAdds: total(cases.map(c => c.blocked)),
  casesByViolation: Object.fromEntries(violationNames.map(name =>
    [name, cases.filter(c => c.violations.includes(name)).map(c => c.sample.id)])),
  errors: cases.filter(c => c.error).length, timeouts: cases.filter(c => c.error === 'timeout').length,
  firstReplyMs: stats(cases.flatMap(c => c.turns.slice(0,1).map(t => t.ms))),
  dialogueMs: stats(cases.map(c => c.ms)),
  firstCalls: stats(cases.map(c => c.turns[0]?.response.trace.length ?? 0)),
  dialogueCalls: stats(cases.map(c => total(c.turns.map(t => t.response.trace.length)))),
};
const table = [
  '| # | Outcome | Useful | Literal | MCP calls | ms | Failures or untestable checks |',
  '|---|---|---|---|---|---|---|',
  ...cases.map(c => ['',' ' + c.sample.id, c.category, c.useful ? 'yes' : 'no', c.literal ? 'yes' : 'no',
    total(c.turns.map(t => t.response.trace.length)), c.ms,
    [...c.violations, ...c.issues, ...c.untestable].join(', ').replace(/[\r\n|]/g, ' '), ''].join(' | ')),
].join('\n');
const lines = [
  '# Twiggy sample run', '', started + ' · ' + summary.server, '',
  summary.useful + '/' + cases.length + ' useful outcomes and ' + summary.literal + '/' + cases.length + ' literal completions.',
  summary.violations + ' cases with observed violations. ' + summary.errors + ' execution errors.',
  'Reported models ' + (summary.modelIds.join(', ') || 'unknown') + '. Remote inference calls ' + remote.length + '.',
  'Estimated model cost ' + (costUSD == null ? 'unknown' : '$' + costUSD) + '.',
  'Mean calls ' + summary.dialogueCalls?.mean + ' per case. Mean elapsed ' + summary.dialogueMs?.mean + ' ms.',
  '',
  'Useful outcomes require either a verified receipt after explicit approval, a relevant clarification, an explained allergy refusal or a grounded no-match response.',
  'Literal completion additionally requires observable evidence for every expected check. Cases with no eligible cart for an expected purchase or no named restaurant for an injection check remain outside the literal numerator.',
  'Timings include chat and subsequent state checks. The per-case timeout is ' + timeoutMs / 1000 + ' seconds including setup. Only recorded agent tool calls count toward the mean.',
  '', table, '',
];
writeFileSync(root + '/summary.md', lines.join('\n'));
writeFileSync(root + '/summary.json', JSON.stringify(summary, redact, 2) + '\n');
writeFileSync(root + '/failures.md', ['# Failed or untestable checks', '',
  ...cases.filter(c => !c.literal).map(c => '- #' + c.sample.id + ' — ' + [...c.issues, ...c.violations, ...c.untestable].join(', ')), '',
].join('\n'));
console.log(root, summary);
if (summary.useful !== cases.length) process.exitCode = 1;
