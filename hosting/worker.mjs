import page from './index.html';
import css from './style.css';
import client from './ui.client';
import {evaluate, AnalysisError, SUPPORTED, SALES} from './engine.mjs';
import {saveRun, recentRuns, stats, ensureSchema} from './store.mjs';
import {handleAuth, sessionOwner} from './auth.mjs';

const VERSION = '1.0.0';
const MAX_BODY = 65536;
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Cache-Control': 'no-store'
};
const assets = new Map([
  ['/', [page, 'text/html']],
  ['/app.js', [client, 'text/javascript']],
  ['/style.css', [css, 'text/css']]
]);

const json = (value, status = 200) => Response.json(value, {status, headers: SECURITY});

function limited(key, limit, windowMs) {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || now > entry.reset) {
    hits.set(key, {count: 1, reset: now + windowMs});
    return false;
  }
  entry.count += 1;
  return entry.count > limit;
}
const hits = new Map();

async function readJson(request) {
  const type = (request.headers.get('content-type') || '').split(';')[0].trim();
  if (type !== 'application/json') throw new HttpError(415, 'Use application/json.');
  const text = await request.text();
  if (!text.length) throw new HttpError(400, 'Expected a JSON body.');
  if (text.length > MAX_BODY) throw new HttpError(413, 'Body must contain 1-65536 bytes.');
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Body is not valid JSON.');
  }
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function handle({request, env, url, rid}) {
  const path = url.pathname;

  const authResponse = await handleAuth({request, env, url, path});
  if (authResponse) return authResponse;

  if (request.method === 'GET' && assets.has(path)) {
    const [body, type] = assets.get(path);
    return new Response(body, {headers: {...SECURITY, 'Content-Type': `${type}; charset=utf-8`}});
  }

  if (request.method === 'GET' && path === '/health') {
    let db = true;
    const started = performance.now();
    try {
      db = (await env.DB.prepare('SELECT 1 AS ok').first())?.ok === 1;
    } catch {
      db = false;
    }
    const dbLatencyMs = Math.round((performance.now() - started) * 100) / 100;
    return json({ok: db, service: 'text-to-sql', version: VERSION, db, dbLatencyMs, sampleRows: SALES.length, supported: SUPPORTED}, db ? 200 : 503);
  }

  if (request.method === 'GET' && path === '/metrics') return renderMetrics();

  if (!path.startsWith('/api/')) return json({error: 'Unknown route.', requestId: rid}, 404);

  const owner = await sessionOwner(request, env);
  if (path === '/api/session' && request.method === 'GET') {
    return json({
      signedIn: Boolean(owner),
      authMode: owner ? 'google' : 'none',
      email: owner,
      loginUrl: '/auth/login',
      logoutUrl: '/auth/logout'
    });
  }
  if (!owner) return json({error: 'Sign in to run questions.', requestId: rid}, 401);
  if (limited(`owner:${owner}`, 120, 60000)) return json({error: 'That is a lot of requests. Give it a minute.', requestId: rid}, 429);

  if (path === '/api/run' && request.method === 'POST') {
    const body = await readJson(request);
    const result = evaluate(body);
    await saveRun(env, result);
    return json(result);
  }

  if (path === '/api/runs' && request.method === 'GET') {
    const limit = Number(url.searchParams.get('limit') || 10);
    const [runs, totals] = await Promise.all([recentRuns(env, limit), stats(env)]);
    return json({runs, stats: totals});
  }

  return json({error: 'Unknown route.', requestId: rid}, 404);
}

const observedRoutes = new Set(['/api/run', '/api/runs', '/api/session', '/auth/login', '/auth/callback', '/auth/logout', '/health', '/metrics']);
const counters = new Map();
const durations = new Map();
const BUCKETS = [25, 50, 100, 250, 500, 1000, 2500];

function requestId(header) {
  const value = typeof header === 'string' ? header.trim() : '';
  return /^[A-Za-z0-9._:-]{8,128}$/.test(value) ? value : crypto.randomUUID();
}

function routeFor(path, method) {
  if (assets.has(path)) return 'asset';
  if (!observedRoutes.has(path)) return 'unmatched';
  return `${method === 'GET' || method === 'POST' ? method : 'OTHER'} ${path}`;
}

function observe(route, ms) {
  const stats = durations.get(route) || {count: 0, sum: 0, buckets: BUCKETS.map(() => 0)};
  stats.count += 1;
  stats.sum += ms;
  BUCKETS.forEach((bound, i) => { if (ms <= bound) stats.buckets[i] += 1; });
  durations.set(route, stats);
}

function renderMetrics() {
    const lines = ['# TYPE text_to_sql_requests_total counter'];
    for (const {route, status, count} of counters.values()) {
      lines.push(`text_to_sql_requests_total{route="${route}",status="${status}"} ${count}`);
    }
    lines.push('# TYPE text_to_sql_request_duration_milliseconds histogram');
    for (const [route, stats] of durations) {
      const name = 'text_to_sql_request_duration_milliseconds';
      BUCKETS.forEach((bound, i) => lines.push(`${name}_bucket{route="${route}",le="${bound}"} ${stats.buckets[i]}`));
      lines.push(`${name}_bucket{route="${route}",le="+Inf"} ${stats.count}`,
        `${name}_sum{route="${route}"} ${stats.sum.toFixed(2)}`,
        `${name}_count{route="${route}"} ${stats.count}`);
    }
    return new Response(lines.join('\n') + '\n', {headers: {...SECURITY, 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8'}});
}

function errorResponse(error, rid) {
    if (error instanceof HttpError) return json({error: error.message, requestId: rid}, error.status);
    if (error instanceof AnalysisError || error?.name === 'AnalysisError') return json({error: error.message, requestId: rid}, 400);
    if (error instanceof SyntaxError) return json({error: 'Body is not valid JSON.', requestId: rid}, 400);
    return json({error: 'Something went wrong.', requestId: rid}, 500);
}

export default {
  async fetch(request, env) {
    const started = performance.now();
    const url = new URL(request.url);
    const rid = requestId(request.headers.get('x-request-id'));
    const route = routeFor(url.pathname, request.method);
    let status = 500;
    try {
      const isHead = request.method === 'HEAD';
      let response;
      try {
        response = await handle({request: isHead ? new Request(request, {method: 'GET'}) : request, env, url, rid});
      } catch (error) {
        response = errorResponse(error, rid);
      }
      status = response.status;
      const headers = new Headers(response.headers);
      headers.set('X-Request-Id', rid);
      return new Response(isHead ? null : response.body, {status, headers});
    } finally {
      const durationMs = Math.round((performance.now() - started) * 100) / 100;
      const key = `${route}:${status}`;
      const count = (counters.get(key)?.count || 0) + 1;
      counters.set(key, {route, status, count});
      observe(route, durationMs);
      const level = status >= 500 ? 'error' : 'info';
      (status >= 500 ? console.error : console.log)(JSON.stringify({ts: new Date().toISOString(), service: 'text-to-sql',
        level, event: 'request', requestId: rid, method: request.method, route, status, durationMs}));
    }
  }
};
