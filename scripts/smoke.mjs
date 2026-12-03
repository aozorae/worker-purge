// Exercise the deployed bundle with workerd, real local D1 and actual static assets.
// All upstream requests terminate in this process. No Cloudflare credentials or paid API calls.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions, Response as LocalResponse, Log, LogLevel } from 'miniflare';
import { unstable_getMiniflareWorkerOptions } from 'wrangler';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = await mkdtemp(path.join(tmpdir(), 'worker-purge-smoke-'));
const secret = () => randomBytes(32).toString('hex');
const secrets = { ADMIN_PASSWORD: secret(), SESSION_SECRET: secret(), MASTER_ENCRYPTION_KEY: secret() };
const upstreamKey = secret();
const base = 'https://gateway.example';
const counts = { models: 0, chat: 0 };
let worker;

const upstream = async (request) => {
  const url = new URL(request.url);
  assert.equal(url.origin, 'https://upstream.example', 'unexpected external destination');
  assert.equal(request.headers.get('authorization'), `Bearer ${upstreamKey}`);
  if (url.pathname === '/v1/models' && request.method === 'GET') {
    counts.models++;
    return LocalResponse.json({ data: [{ id: 'smoke-model', object: 'model', owned_by: 'smoke' }] });
  }
  assert.equal(url.pathname, '/v1/chat/completions', 'generic OpenAI upstream must not receive /beta');
  assert.equal(request.method, 'POST');
  const body = await request.json();
  assert.equal(body.model, 'smoke-model');
  assert.ok(!body.messages.some(message => message.prefix), 'generic OpenAI must not receive prefix');
  counts.chat++;
  if (body.stream) {
    const chunk = { id: 'smoke', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'smoke ok' }, finish_reason: null }] };
    return new LocalResponse(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }
  return LocalResponse.json({ id: 'smoke', object: 'chat.completion', model: body.model,
    choices: [{ index: 0, message: { role: 'assistant', content: 'smoke ok' }, finish_reason: 'stop' }] });
};

async function jsonRequest(route, options = {}, expected = 200) {
  const response = await worker.dispatchFetch(new URL(route, base), options);
  const text = await response.text();
  assert.equal(response.status, expected, `${route}: expected HTTP ${expected}, got ${response.status}`);
  return { response, data: JSON.parse(text) };
}

try {
  const build = spawnSync(process.execPath, [path.join(root, 'node_modules/wrangler/bin/wrangler.js'),
    'deploy', '--dry-run', '--config', path.join(root, 'wrangler.toml'), '--outdir', path.join(temporary, 'bundle')], {
    cwd: root, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }, encoding: 'utf8', timeout: 60_000,
  });
  if (build.status !== 0) {
    process.stderr.write(build.stdout ?? '');
    process.stderr.write(build.stderr ?? '');
    throw new Error('Wrangler dry-run build failed');
  }
  console.log('PASS: Wrangler template parses and bundles without deployment credentials');

  const { workerOptions } = unstable_getMiniflareWorkerOptions(path.join(root, 'wrangler.toml'));
  const options = (bindings = secrets, database = true) => convertV4MiniflareOptions({
    compatibilityDate: workerOptions.compatibilityDate,
    compatibilityFlags: workerOptions.compatibilityFlags,
    assets: workerOptions.assets,
    name: 'worker-purge-smoke',
    modules: true,
    modulesRoot: path.join(temporary, 'bundle'),
    scriptPath: path.join(temporary, 'bundle/index.js'),
    bindings: { ALLOWED_ORIGIN: '*', ...bindings },
    d1Databases: database ? { DB: 'smoke-database' } : {},
    // Bindings are deliberately local; no configured real resource IDs or remote bindings are used.
    cf: false,
    port: 0,
    inspectorPort: 0,
    resourcePersistencePath: path.join(temporary, 'storage'),
    enableDevRegistry: false,
    telemetry: { enabled: false },
    log: new Log(LogLevel.ERROR),
    outboundService: upstream,
  });
  worker = new Miniflare(options());
  await worker.ready;
  await jsonRequest('/health');
  const database = await worker.getD1Database('DB');
  assert.equal(await database.prepare("SELECT name FROM sqlite_master WHERE name = 'schema_migrations'").first(), null,
    '/health must not initialize the database');
  const home = await worker.dispatchFetch(base, { redirect: 'manual' });
  assert.equal(home.status, 302);
  assert.equal(new URL(home.headers.get('location'), base).pathname, '/admin');
  for (const route of ['/admin', '/admin.html', '/admin.css', '/admin.js', '/setup', '/setup.html']) {
    const asset = await worker.dispatchFetch(new URL(route, base), { redirect: 'manual' });
    assert.equal(asset.status, 200, `${route} must serve without redirect loops`);
    assert.ok((await asset.text()).length > 100);
  }
  assert.equal(await database.prepare("SELECT name FROM sqlite_master WHERE name = 'schema_migrations'").first(), null,
    'setup and admin assets must work before database initialization');
  const ready = await Promise.all(Array.from({ length: 8 }, () => jsonRequest('/ready')));
  assert.ok(ready.every(({ data }) => data.ok && data.checks.configuration && data.checks.database));
  assert.match(ready[0].response.headers.get('cache-control'), /no-store/);
  console.log('PASS: cold assets, root redirect, health and concurrent empty-D1 initialization');

  await jsonRequest('/api/upstreams', {}, 401);
  await jsonRequest('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: 'wrong-password' }) }, 401);
  const login = await jsonRequest('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: secrets.ADMIN_PASSWORD }) });
  const cookie = login.response.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);
  const adminHeaders = { cookie: cookie.split(';')[0], origin: base, 'content-type': 'application/json' };
  await jsonRequest('/api/auth/me', { headers: adminHeaders });
  await jsonRequest('/api/upstreams', { method: 'POST', headers: { ...adminHeaders, origin: 'https://other.example' }, body: '{}' }, 403);
  const { data: created } = await jsonRequest('/api/upstreams', { method: 'POST', headers: adminHeaders,
    body: JSON.stringify({ name: 'Smoke upstream', baseUrl: 'https://upstream.example/v1', provider: 'openai-compatible', apiKey: upstreamKey }) });
  assert.ok(created.item.id);
  assert.equal(created.item.apiKeyEnc, undefined);
  const stored = await database.prepare('SELECT api_key_enc FROM upstreams WHERE id = ?').bind(created.item.id).first();
  assert.match(stored.api_key_enc, /^v1:/);
  assert.ok(!stored.api_key_enc.includes(upstreamKey));
  const { data: issued } = await jsonRequest('/api/keys', { method: 'POST', headers: adminHeaders,
    body: JSON.stringify({ name: 'Smoke client', upstreamIds: [created.item.id] }) });
  assert.match(issued.plaintext, /^gw_/);
  const storedKey = await database.prepare('SELECT token_hash FROM api_keys WHERE id = ?').bind(issued.key.id).first();
  assert.notEqual(storedKey.token_hash, issued.plaintext);
  console.log('PASS: password login, session, CSRF, encrypted upstream and one-time client token');

  await jsonRequest('/v1/models', {}, 401);
  const clientHeaders = { authorization: `Bearer ${issued.plaintext}`, origin: 'https://client.example', 'content-type': 'application/json' };
  const catalog = await jsonRequest('/v1/models', { headers: clientHeaders });
  assert.deepEqual(catalog.data.data.map(model => model.id), ['smoke-model']);
  const requestBody = { model: 'smoke-model', messages: [{ role: 'user', content: 'Hello' }] };
  const completion = await jsonRequest('/v1/chat/completions', { method: 'POST', headers: clientHeaders, body: JSON.stringify(requestBody) });
  assert.equal(completion.data.choices[0].message.content, 'smoke ok');
  assert.equal(completion.response.headers.get('access-control-allow-origin'), '*');
  const streaming = await worker.dispatchFetch(`${base}/v1/chat/completions`, { method: 'POST', headers: clientHeaders,
    body: JSON.stringify({ ...requestBody, stream: true }) });
  assert.equal(streaming.status, 200);
  assert.match(streaming.headers.get('content-type'), /text\/event-stream/);
  assert.equal(streaming.headers.get('access-control-allow-origin'), '*');
  assert.match(await streaming.text(), /data: \[DONE\]/);
  assert.equal(counts.chat, 2, 'normal successful replies must not be retried');
  console.log('PASS: authorized models, non-streaming and SSE chat, generic upstream path and browser CORS');

  await worker.dispose();
  worker = new Miniflare(options());
  await worker.ready;
  await jsonRequest('/ready');
  const { data: afterRestart } = await jsonRequest('/api/upstreams', { headers: adminHeaders });
  assert.equal(afterRestart.items[0].id, created.item.id);
  await jsonRequest('/v1/models', { headers: clientHeaders });
  const restartedDatabase = await worker.getD1Database('DB');
  const versions = await restartedDatabase.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
  assert.deepEqual(versions.results.map(row => row.version), [1, 2]);
  console.log('PASS: restart preserves D1 data, sessions, gateway tokens and upstream-key decryption');

  await worker.dispose();
  worker = new Miniflare(options({ ADMIN_PASSWORD: secrets.ADMIN_PASSWORD, SESSION_SECRET: 'too-short' }, false));
  await worker.ready;
  await jsonRequest('/health');
  assert.equal((await worker.dispatchFetch(`${base}/admin`)).status, 200);
  const broken = await jsonRequest('/ready', {}, 503);
  assert.ok(broken.data.issues.some(issue => issue.field === 'SESSION_SECRET'));
  assert.ok(broken.data.issues.some(issue => issue.field === 'MASTER_ENCRYPTION_KEY'));
  assert.ok(broken.data.issues.some(issue => issue.field === 'DB'));
  assert.ok(!JSON.stringify(broken.data).includes(secrets.ADMIN_PASSWORD));
  await jsonRequest('/api/auth/login', { method: 'POST', body: '{}' }, 503);
  console.log('PASS: bad secrets/missing D1 report 503 with field names; repair UI remains accessible');
  console.log('Deployment smoke test passed. All upstream traffic was simulated locally.');
} finally {
  await worker?.dispose();
  await rm(temporary, { recursive: true, force: true });
}
