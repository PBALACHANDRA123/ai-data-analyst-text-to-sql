# Data Analyst operations runbook

Data Analyst is a Cloudflare Worker with a D1 database named `ai-data-analyst-text-to-sql` (`DB` binding). It converts a fixed set of supported questions into parameterized SQL on sample sales data. It is not a free-form SQL assistant. Private data is available only through the configured owner's signed Google session.

## Deploy and verify

1. Open a PR against `main`. Wait for the Worker tests, Python demo checks and local Worker load gate to pass; do not merge on a skipped or failed load gate.
2. Merge. In GitHub Actions, find **Deploy to Cloudflare** for that exact commit. The workflow builds the Worker and reruns the load gate before it applies `drizzle/0001_runs.sql` and deploys. It uses the existing `CLOUDFLARE_API_TOKEN` repository secret and does not create a paid resource.
3. Check production using read-only requests:

   ```sh
   base=https://ai-data-analyst-text-to-sql.pbalachandra002.workers.dev
   curl -fsS -D - "$base/health"
   curl -fsS "$base/metrics"
   curl -sS -o /tmp/text-to-sql-signed-out.json -w '%{http_code}\n' "$base/api/runs"
   ```

   Expect health `200` with `ok:true`, `db:true` and `X-Request-Id`; metrics in Prometheus text format; and signed-out history `401`. In the console, verify Google sign-in as the configured owner and check that the private history loads. Do not add or delete real records for a smoke test.

## Roll back safely

- Write down the failing GitHub commit, the last known good Worker version, and a recent request ID. In Cloudflare, use the Worker deployment history to select the known good version, or use `npx wrangler rollback <worker-version-id>` from this repo with the authorized Cloudflare account. This does not restore D1. Do not roll back to a version that predates the signed-Google-session fix.
- Recheck health, auth and history. Open a fix or revert PR so a future deploy does not reintroduce the fault. Pause further deployments during investigation.
- Only consider a D1 restore if data or schema was damaged. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) has a seven-day restore window on Workers Free. Identify a bookmark and record which writes would be lost. Get owner approval before restoring a shared production database; a restore can discard newer data.

## Migrations

- The deployed workflow currently applies the idempotent baseline `drizzle/0001_runs.sql`. The Worker can also initialize that baseline when it first handles an authenticated storage request. `/health` checks D1 reachability, not migration completeness.
- For a new schema change, add a new numbered SQL file, test it against a disposable local D1 database, and add the explicit migration step before deploying the new code. Do not use production data as a fixture. Prefer additive changes that work with the previous Worker version. Record the D1 bookmark and verify a signed-in read of the affected data after deploy.

## Rotate secrets

- `GOOGLE_CLIENT_SECRET`: DocuExtract, FraudScape, LocalMind, Data Analyst and ChurnGuard share one Google OAuth client. Before rotating, inventory every Worker using that client, including any other consumers, and keep all existing callback URLs. Create a replacement credential in Google Cloud if overlap is available. In each affected Worker repository, run `npx wrangler secret put GOOGLE_CLIENT_SECRET` with the authorized Cloudflare account. Verify a fresh Google sign-in on every affected Worker before revoking the old client secret. If Google does not allow old and new credentials to overlap, arrange a shared maintenance window with the owner, update all affected Workers, then verify each one. Do not rotate the shared credential for just this app and revoke the old one.
- `SESSION_SECRET`: use a fresh random value from an approved password manager and `npx wrangler secret put SESSION_SECRET`. This invalidates existing app sessions; tell the owner to sign in again. For a suspected compromise, rotate promptly and review previous deployments; older Worker versions may carry older secret bindings.
- `CLOUDFLARE_API_TOKEN`: replace it in GitHub Actions secrets with a least-privilege token for the same Worker and D1 account. Check whether other deployments use the old token. Verify all affected deploys with the replacement before revoking the previous token. Never put token values, cookies, private inputs or secret values in source control, command arguments or tickets.

## Signals and alert thresholds

- Every Worker response has a request ID. Find that ID in the application JSON logs by `requestId`. The request log includes `service`, `route`, `status` and `durationMs`. Route labels are fixed, not record IDs or query strings. Failure logs deliberately exclude raw error details.
- [Cloudflare Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) retains a 25% sample of invocations on this Worker. An individual ID may not be retained. Use the Workers dashboard for aggregate traffic and errors. `/metrics` has counters and latency buckets **for the responding isolate only**. It resets on recycle and is not a production-wide availability source. Use end-to-end requests for readiness.
- The thresholds below are operator response rules, not provisioned notifications. There is no paid monitoring service or automatic paging set up. Use an existing alert destination only if one is approved and configured.

| Signal | Trigger | Response |
| --- | --- | --- |
| Availability | Three `/health` failures or timeouts in a row, one minute apart | Check Cloudflare status and D1. If this follows a release, compare with the last good deployment. |
| D1 latency | `/health` reports `dbLatencyMs > 250` on three checks, one minute apart | Inspect D1 usage and errors, deployment history and recent query changes. |
| Worker 5xx | More than 1% of requests in a 10-minute window with at least 100 requests, or three 5xx in 10 minutes at lower volume | Group by route and status in Workers data; inspect sampled logs and correlate IDs. |
| User request latency | p95 above 750 ms over 10 minutes with at least 100 requests | Separate route latency from D1 latency. Check for a release regression. |
| CI load gate | p95 above 500 ms or unexpected/error results above 1% | Keep the PR open. Reproduce on local workerd and inspect failures by route, not a live load test. |

Run locally with Node 22+ on Linux: `npm ci`, `npm run build`, `node test/load.mjs`. The gate uses 240 real HTTP requests with 12 concurrent clients against workerd and temporary local D1. It exercises health, assets, signed-in reads and writes and the expected signed-out 401 with local fixtures. An expected 401 is not counted as an error. The 500 ms target is a CI regression limit, not a production service guarantee.

## Incident table

| Symptom | First checks | Recovery |
| --- | --- | --- |
| Health returns 503 and `db:false` | D1 binding, account/region incidents, free-tier limits, latest deploy | Restore service access or roll back a bad Worker version; do not run a destructive database command. |
| Google sign-in stops or signed-in history returns 401 | OAuth callback setting, allowed account, recent secret change | Restore valid configuration and retry Google sign-in. Do not bypass auth to recover access. |
| A supported question stops working or history fails | Request ID, status, input validation, D1 write errors | For a 4xx fix input; for a 5xx preserve input locally and diagnose with logs and D1 activity. Do not paste private inputs into incident notes. |
| Metrics go empty or counters drop | A new or recycled isolate, deployment history | Correlate with Cloudflare request data; do not infer outage from one metrics scrape. |
| GitHub deploy is blocked | CI job output, D1 step and scoped token permissions | Fix the failing step and rerun the same commit; verify the live checks before closing. |
