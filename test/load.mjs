// CI-only: run HTTP against the built Worker in workerd and an isolated local D1.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {signSession} from '../hosting/auth.mjs';

const P95_MS = 500;
const MAX_ERROR_RATE = 0.01;
const CONCURRENCY = 12;
const REQUESTS = 240;
const origin = 'http://127.0.0.1:8787';
const secret = randomBytes(24).toString('hex');
const email = 'load@example.test';
const cookie = `app_session=${await signSession(secret, {email, exp: Math.floor(Date.now() / 1000) + 600})}`;
const state = await mkdtemp(join(tmpdir(), 'text-to-sql-load-'));
const worker = spawn('npx', ['--yes', 'wrangler@4.176.0', 'dev', '--local', '--ip', '127.0.0.1', '--port', '8787', '--persist-to', state,
  '--var', `SESSION_SECRET:${secret}`, '--var', `ALLOWED_EMAIL:${email}`], {
  env: {...process.env, WRANGLER_SEND_METRICS: 'false', CI: 'true'},
  detached: true, stdio: ['ignore', 'pipe', 'pipe']
});
let logs = '';
let launchError;
worker.on('error', error => { launchError = error; });
for (const stream of [worker.stdout, worker.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-16_000); });

function fixture(i) {
  switch (i % 6) {
    case 0: return ['/health', {}, 200, body => body.ok === true && body.db === true];
    case 1: return ['/', {}, 200];
    case 2: return ['/api/runs', {headers: {cookie}}, 200, body => Array.isArray(body.runs)];
    case 3: return ['/api/run', {
      method: 'POST', headers: {cookie, 'Content-Type': 'application/json'},
      body: JSON.stringify({question: 'total sales for south'})
    }, 200, body => body.value === 9670 && body.unit === 'cents'];
    case 4: return ['/api/session', {headers: {cookie}}, 200, body => body.signedIn === true && body.authMode === 'google'];
    default: return ['/api/runs', {}, 401];
  }
}

async function send([path, input, expected, check]) {
  const start = performance.now();
  try {
    const r = await fetch(origin + path, {...input, signal: AbortSignal.timeout(2500)});
    const valid = check ? check(await r.json()) : (await r.text(), true);
    return {path, ms: performance.now() - start,
      error: r.status !== expected ? `expected ${expected}, got ${r.status}` : !r.headers.get('X-Request-Id') ? 'missing request ID' : !valid ? 'unexpected body' : null};
  } catch (error) {
    return {path, ms: performance.now() - start, error: error.name};
  }
}

try {
  let ready = false;
  for (let i = 0; i < 300 && !ready; i += 1) {
    if (launchError || worker.exitCode !== null) break;
    if (/Ready on http:\/\/127\.0\.0\.1:8787\b/.test(logs)) ready = !(await send(fixture(0))).error;
    if (!ready) await delay(200);
  }
  if (!ready) throw launchError || new Error('Local Worker did not become healthy');
  let i = 0;
  const results = [];
  await Promise.all(Array.from({length: CONCURRENCY}, async () => {
    while (i < REQUESTS) results.push(await send(fixture(i++)));
  }));
  const failures = results.filter(result => result.error);
  const percentile = results.map(result => result.ms).sort((a, b) => a - b)[Math.ceil(0.95 * REQUESTS) - 1];
  const errorRate = failures.length / REQUESTS;
  console.log(JSON.stringify({requests: results.length, concurrency: CONCURRENCY, p95Ms: Number(percentile.toFixed(2)), errorRate,
    thresholds: {p95Ms: P95_MS, errorRate: MAX_ERROR_RATE}, failures: failures.slice(0, 5)}));
  if (results.length !== REQUESTS || !Number.isFinite(percentile) || percentile > P95_MS || errorRate > MAX_ERROR_RATE) {
    throw new Error('Local Worker load gate failed');
  }
} catch (error) {
  console.error(logs.replaceAll(secret, '[local fixture secret]'));
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (worker.pid) {
    try { process.kill(-worker.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  await rm(state, {recursive: true, force: true});
}
