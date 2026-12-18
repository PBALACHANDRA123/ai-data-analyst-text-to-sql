import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {signSession} from "../hosting/auth.mjs";

const ORIGIN = "https://analyst.example";

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const statement = (sql, args) => ({
    async first() {
      return db.prepare(sql).get(...args) ?? null;
    },
    async all() {
      return {results: db.prepare(sql).all(...args)};
    },
    async run() {
      const info = db.prepare(sql).run(...args);
      return {success: true, meta: {changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid)}};
    }
  });
  return {
    prepare(sql) {
      return {...statement(sql, []), bind: (...args) => statement(sql, args)};
    },
    async batch(statements) {
      for (const item of statements) await item.run();
      return [];
    }
  };
}

async function loadWorker() {
  const dir = mkdtempSync(join(tmpdir(), "analyst-"));
  const outfile = join(dir, "worker.mjs");
  await build({
    entryPoints: ["hosting/worker.mjs"],
    bundle: true,
    format: "esm",
    platform: "neutral",
    outfile,
    loader: {".html": "text", ".css": "text", ".client": "text"},
    logLevel: "silent"
  });
  const {default: worker} = await import(`file://${outfile}?t=${Date.now()}`);
  return {worker, cleanup: () => rmSync(dir, {recursive: true, force: true})};
}

const cookieFor = async (email) => `app_session=${await signSession("test-secret", {email, exp: Math.floor(Date.now() / 1000) + 3600})}`;

test("health, assets and session shape", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1()};
  try {
    const health = await worker.fetch(new Request(`${ORIGIN}/health`), env);
    assert.equal(health.status, 200);
    const body = await health.json();
    assert.equal(body.db, true);
    assert.equal(body.sampleRows, 3);
    assert.equal((await worker.fetch(new Request(`${ORIGIN}/`), env)).status, 200);
    assert.equal((await worker.fetch(new Request(`${ORIGIN}/app.js`), env)).status, 200);
    assert.equal((await worker.fetch(new Request(`${ORIGIN}/style.css`), env)).status, 200);
    const links = {loginUrl: "/auth/login", logoutUrl: "/auth/logout"};
    assert.deepEqual(await (await worker.fetch(new Request(`${ORIGIN}/api/session`), env)).json(), {signedIn: false, authMode: "none", email: null, ...links});
  } finally {
    cleanup();
  }
});

test("a signed session runs a question and stores it", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1(), SESSION_SECRET: "test-secret"};
  const cookie = await cookieFor("pbalachandra002@gmail.com");
  try {
    const run = await worker.fetch(new Request(`${ORIGIN}/api/run`, {
      method: "POST",
      headers: {"content-type": "application/json", cookie},
      body: JSON.stringify({question: "total sales for south"})
    }), env);
    assert.equal(run.status, 200);
    const result = await run.json();
    assert.equal(result.value, 9670);
    assert.equal(result.unit, "cents");
    assert.match(result.query, /WHERE region = \?$/);

    const history = await (await worker.fetch(new Request(`${ORIGIN}/api/runs`, {headers: {cookie}}), env)).json();
    assert.equal(history.runs.length, 1);
    assert.equal(history.runs[0].question, "total sales for south");
    assert.equal(history.stats.runs, 1);
  } finally {
    cleanup();
  }
});

test("no session means no run and no history", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1(), SESSION_SECRET: "test-secret"};
  try {
    const run = await worker.fetch(new Request(`${ORIGIN}/api/run`, {
      method: "POST",
      headers: {"content-type": "application/json"},
      body: JSON.stringify({question: "total sales"})
    }), env);
    assert.equal(run.status, 401);
    assert.equal((await worker.fetch(new Request(`${ORIGIN}/api/runs`), env)).status, 401);
    const other = await cookieFor("someone@example.com");
    assert.equal((await worker.fetch(new Request(`${ORIGIN}/api/runs`, {headers: {cookie: other}}), env)).status, 401);
  } finally {
    cleanup();
  }
});

test("bad input is rejected with a reason", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1(), SESSION_SECRET: "test-secret"};
  const cookie = await cookieFor("pbalachandra002@gmail.com");
  try {
    const post = (body, headers = {}) => worker.fetch(new Request(`${ORIGIN}/api/run`, {
      method: "POST",
      headers: {"content-type": "application/json", cookie, ...headers},
      body
    }), env);
    assert.equal((await post(JSON.stringify({question: "average sale"}))).status, 400);
    assert.equal((await post("{not json")).status, 400);
    assert.equal((await post(JSON.stringify({question: "total sales"}), {"content-type": "text/plain"})).status, 415);
  } finally {
    cleanup();
  }
});

test("the sign-in routes exist and refuse a callback without a matching state", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1(), SESSION_SECRET: "s", GOOGLE_CLIENT_ID: "client-1", GOOGLE_CLIENT_SECRET: "shh"};
  try {
    const login = await worker.fetch(new Request(`${ORIGIN}/auth/login`), env);
    assert.equal(login.status, 302);
    assert.equal(new URL(login.headers.get("location")).hostname, "accounts.google.com");
    assert.equal((await worker.fetch(new Request(`${ORIGIN}/auth/callback?code=x&state=y`), env)).status, 400);
    assert.equal((await worker.fetch(new Request(`${ORIGIN}/auth/logout`), env)).status, 302);
  } finally {
    cleanup();
  }
});


test("the fixed Worker ignores forwarded identity metadata and preserves Google sessions", async () => {
  const {worker, cleanup} = await loadWorker();
  const env = {DB: fakeD1(), SESSION_SECRET: "test-secret", ALLOWED_EMAIL: "fixture@example.test"};
  try {
    // Run in process with synthetic data only.
    for (const name of ["oai-authenticated-user-id", "cf-access-authenticated-user-email"]) {
      const headers = {[name]: "untrusted@example.test"};
      assert.equal((await worker.fetch(new Request(`${ORIGIN}/api/runs`, {headers}), env)).status, 401);
      const session = await worker.fetch(new Request(`${ORIGIN}/api/session`, {headers}), env);
      assert.equal((await session.json()).signedIn, false);
      const signed = await worker.fetch(new Request(`${ORIGIN}/api/session`, {
        headers: {...headers, Cookie: await cookieFor("fixture@example.test")}
      }), env);
      const body = await signed.json();
      assert.equal(body.authMode, "google");
      assert.equal(body.email, "fixture@example.test");
    }
  } finally {
    cleanup();
  }
});
