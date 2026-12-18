export async function ensureSchema(env) {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY AUTOINCREMENT, question TEXT NOT NULL, query TEXT NOT NULL, value INTEGER NOT NULL, unit TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))"
  ).run();
}

export async function saveRun(env, result) {
  await ensureSchema(env);
  const info = await env.DB.prepare(
    "INSERT INTO runs (question, query, value, unit) VALUES (?, ?, ?, ?)"
  ).bind(result.question, result.query, result.value, result.unit).run();
  const id = info?.meta?.last_row_id ?? null;
  await env.DB.prepare(
    "DELETE FROM runs WHERE id <= (SELECT COALESCE(MAX(id), 0) - 100 FROM runs)"
  ).run();
  return id;
}

export async function recentRuns(env, limit = 10) {
  await ensureSchema(env);
  const {results} = await env.DB.prepare(
    "SELECT id, question, query, value, unit, created_at FROM runs ORDER BY id DESC LIMIT ?"
  ).bind(Math.max(1, Math.min(50, Number(limit) || 10))).all();
  return results ?? [];
}

export async function stats(env) {
  await ensureSchema(env);
  const row = await env.DB.prepare("SELECT COUNT(*) AS runs FROM runs").first();
  return {runs: Number(row?.runs ?? 0)};
}
