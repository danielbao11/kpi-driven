// Optional offline runtime suite. ALL Gemini responses here are synthetic.
// Usage: node gateway/verify-runtime.mjs --tooling /path/to/wrangler-install
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DEFAULT_MODEL } from './agent.js';

const index = process.argv.indexOf('--tooling');
if (index < 0 || !process.argv[index + 1]) {
  console.error('Provide --tooling PATH containing an independently installed wrangler@4.171.0. No .dev.vars is read and no network request is made.');
  process.exit(1);
}
const requireTool = createRequire(join(resolve(process.argv[index + 1]), 'package.json'));
const { build } = requireTool('esbuild');
const { Miniflare, Log, LogLevel, convertV4MiniflareOptions } = requireTool('miniflare');
const root = dirname(fileURLToPath(import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'bulletin-offline-runtime-'));
const bundle = join(scratch, 'worker.mjs');
const catalog = await readFile(join(root, '../data/events.json'), 'utf8');
const config = await readFile(join(root, 'wrangler.toml'), 'utf8');
assert.match(config, /compatibility_flags\s*=\s*\["fetch_redirect_error"\]/);
const env = {
  GEMINI_API_KEY: 'synthetic-not-a-real-key',
  DEMO_ACCESS_TOKEN: 'synthetic-private-demo-code-32-characters',
  DEMO_ENABLED: 'true', FREE_TIER_CONFIRMED: 'true', LOCAL_DEVELOPMENT: 'true',
  GEMINI_MODEL: DEFAULT_MODEL, GEMINI_FREE_RPM: '100',
  GEMINI_FREE_TPM: '1000000', GEMINI_FREE_RPD: '100',
  ALLOWED_ORIGINS: 'http://localhost:8080',
  CATALOG_URL: 'https://kpi-driven-team.github.io/kpi-driven/data/events.json',
};
let attempts = 0;
const start = (bindings, path, mode = 'failure') => new Miniflare({
  ...convertV4MiniflareOptions({
    name: 'offline-runtime-check', modules: true, scriptPath: bundle, modulesRoot: scratch,
    compatibilityDate: '2026-12-01', compatibilityFlags: ['fetch_redirect_error'],
    cf: false, log: new Log(LogLevel.NONE), bindings,
    durableObjects: { CHAT_GATEWAY: { className: 'ChatGateway', useSQLite: true } },
    outboundService: async request => {
      const url = new URL(request.url);
      if (url.hostname === 'kpi-driven-team.github.io') return new Response(catalog, { headers: { 'content-type': 'application/json' } });
      assert.equal(url.hostname, 'generativelanguage.googleapis.com');
      attempts++;
      if (mode === 'quota') return new Response('SYNTHETIC PRIVATE ERROR', { status: 429 });
      return new Response('SYNTHETIC PRIVATE ERROR', { status: 503 });
    },
  }),
  // Miniflare 5: durableObjectsPersist is obsolete; resourcePersistencePath persists SQLite.
  resourcePersistencePath: path,
});
async function request(mf, options = {}) {
  const response = await mf.dispatchFetch('http://localhost/chat', {
    method: 'POST', headers: {
      origin: options.origin || env.ALLOWED_ORIGINS,
      'content-type': 'application/json',
      ...(options.auth === false ? {} : { authorization: `Bearer ${options.token || env.DEMO_ACCESS_TOKEN}` }),
    },
    body: options.raw ?? JSON.stringify(options.body || { message: 'Find campus events', consent: true }),
  });
  const raw = await response.text();
  assert.ok(!raw.includes(env.GEMINI_API_KEY));
  assert.ok(!raw.includes(env.DEMO_ACCESS_TOKEN));
  assert.ok(!raw.includes('SYNTHETIC PRIVATE ERROR'));
  return { status: response.status, ...JSON.parse(raw) };
}
try {
  await build({ entryPoints: [join(root, 'worker.js')], bundle: true, format: 'esm', outfile: bundle, platform: 'neutral' });
  let mf = start({ ...env, DEMO_ENABLED: 'false' }, join(scratch, 'disabled'));
  try { assert.deepEqual(await request(mf), { status: 503, error: 'demo_not_configured' }); }
  finally { await mf.dispose(); }
  mf = start({ ...env, GEMINI_FREE_RPM: '0', GEMINI_FREE_TPM: '0', GEMINI_FREE_RPD: '0' }, join(scratch, 'validation'));
  const validation = [
    [{ auth: false }, 401, 'access_denied'],
    [{ token: 'wrong' }, 401, 'access_denied'],
    [{ origin: 'https://untrusted.example' }, 403, 'origin_denied'],
    [{ raw: '{' }, 400, 'invalid_json'],
    [{ body: { message: 'Test', consent: true, sql: 'SELECT 1' } }, 400, 'invalid_arguments'],
    [{ body: { message: 'Test', consent: false } }, 400, 'consent_required'],
    [{ raw: 'x'.repeat(16001) }, 413, 'request_too_large'],
    [{}, 503, 'quota_not_configured'],
  ];
  try {
    for (const [options, status, error] of validation) assert.deepEqual(await request(mf, options), { status, error });
    assert.equal(attempts, 0);
  } finally { await mf.dispose(); }
  const low = { ...env, GEMINI_FREE_RPD: '2' }, persisted = join(scratch, 'concurrent');
  mf = start(low, persisted);
  try {
    const results = await Promise.all(Array.from({ length: 5 }, () => request(mf)));
    assert.equal(results.filter(r => r.status === 429 && r.error === 'demo_budget_exhausted').length, 4);
    assert.equal(results.filter(r => r.status === 503 && r.error === 'provider_unavailable').length, 1);
    assert.equal(attempts, 1);
  } finally { await mf.dispose(); }
  mf = start(low, persisted);
  try {
    assert.deepEqual(await request(mf), { status: 429, error: 'demo_budget_exhausted' });
    assert.equal(attempts, 1);
  } finally { await mf.dispose(); }
  mf = start(env, join(scratch, 'provider-quota'), 'quota');
  try { assert.deepEqual(await request(mf), { status: 429, error: 'provider_quota_exhausted' }); }
  finally { await mf.dispose(); }
  console.log(JSON.stringify({
    result: 'PASS', runtime: 'actual local workerd + SQLite Durable Object',
    provider: 'SYNTHETIC ONLY; zero live Gemini requests; .dev.vars never read',
    disabled_default: true, validation_checks: validation.length,
    concurrent_requests: 5, concurrent_provider_attempts: 1,
    persisted_budget_after_restart: true, sanitized_provider_503_and_429: true,
  }, null, 2));
} finally { await rm(scratch, { recursive: true, force: true }); }
