// Sign-in for apps that run outside ChatGPT Sites.
//
// Google is the identity provider. After the code exchange the Worker mints its
// own signed session cookie, so every later request carries the account without
// a round trip to Google. Only one address is allowed in: the app's owner.
//
// Required bindings:
//   GOOGLE_CLIENT_ID      OAuth client id (a plain var is fine)
//   GOOGLE_CLIENT_SECRET  OAuth client secret (Worker secret)
//   SESSION_SECRET        random string used to sign the cookie (Worker secret)
//   ALLOWED_EMAIL         optional, defaults to the owner address below

const COOKIE = 'app_session';
const STATE_COOKIE = 'app_state';
const SESSION_TTL = 60 * 60 * 24 * 30;
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const DEFAULT_EMAIL = 'pbalachandra002@gmail.com';

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(text) {
  const s = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function sign(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

export function ownerEmail(env) {
  return String(env?.ALLOWED_EMAIL || DEFAULT_EMAIL).trim().toLowerCase();
}

export async function signSession(secret, payload) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  return `${body}.${b64url(await sign(secret, body))}`;
}

export async function readSession(secret, token) {
  if (!secret || !token || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = b64url(await sign(secret, body));
  if (mac.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < mac.length; i += 1) diff |= mac.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  let payload;
  try {
    payload = JSON.parse(dec.decode(unb64url(body)));
  } catch {
    return null;
  }
  if (!payload?.email || !payload?.exp) return null;
  if (payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

function getCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
}

function setCookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function idTokenClaims(idToken) {
  if (!idToken || !idToken.includes('.')) return null;
  try {
    return JSON.parse(dec.decode(unb64url(idToken.split('.')[1])));
  } catch {
    return null;
  }
}

// The signed-in address, or null. ChatGPT's header and Cloudflare Access's
// header are accepted first so the same file also works on those hosts.
export async function sessionOwner(request, env) {
  const payload = await readSession(env?.SESSION_SECRET, getCookie(request, COOKIE));
  if (!payload) return null;
  const email = String(payload.email).toLowerCase();
  return email === ownerEmail(env) ? email : null;
}

export async function handleAuth({request, env, url, path}) {
  if (path === '/auth/login') {
    if (!env?.GOOGLE_CLIENT_ID) return new Response('Sign-in is not configured.', {status: 500});
    const state = crypto.randomUUID();
    const target = new URL(GOOGLE_AUTH);
    target.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
    target.searchParams.set('redirect_uri', `${url.origin}/auth/callback`);
    target.searchParams.set('response_type', 'code');
    target.searchParams.set('scope', 'openid email profile');
    target.searchParams.set('state', state);
    target.searchParams.set('prompt', 'select_account');
    const headers = new Headers({Location: target.toString(), 'Cache-Control': 'no-store'});
    headers.append('Set-Cookie', setCookie(STATE_COOKIE, state, 600));
    return new Response(null, {status: 302, headers});
  }

  if (path === '/auth/callback') {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const expected = getCookie(request, STATE_COOKIE);
    if (!code || !state || !expected || state !== expected) {
      return new Response('Sign-in failed: the sign-in request did not match.', {status: 400});
    }
    const exchange = await fetch(GOOGLE_TOKEN, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${url.origin}/auth/callback`,
        grant_type: 'authorization_code'
      })
    });
    if (!exchange.ok) return new Response('Sign-in failed at Google.', {status: 502});
    const tokens = await exchange.json();
    const claims = idTokenClaims(tokens.id_token);
    const email = String(claims?.email || '').toLowerCase();
    if (!claims || claims.email_verified === false || email !== ownerEmail(env)) {
      return new Response('This app is limited to its owner\'s account.', {status: 403});
    }
    const session = await signSession(env.SESSION_SECRET, {
      email,
      exp: Math.floor(Date.now() / 1000) + SESSION_TTL
    });
    const headers = new Headers({Location: '/', 'Cache-Control': 'no-store'});
    headers.append('Set-Cookie', setCookie(COOKIE, session, SESSION_TTL));
    headers.append('Set-Cookie', setCookie(STATE_COOKIE, '', 0));
    return new Response(null, {status: 302, headers});
  }

  if (path === '/auth/logout') {
    const headers = new Headers({Location: '/', 'Cache-Control': 'no-store'});
    headers.append('Set-Cookie', setCookie(COOKIE, '', 0));
    return new Response(null, {status: 302, headers});
  }

  return null;
}
