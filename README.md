# Data Analyst Text to SQL

[Live app](https://ai-data-analyst-text-to-sql.pbalachandra002.workers.dev/) · [Code](https://github.com/PBALACHANDRA123/ai-data-analyst-text-to-sql)

Sign-in is limited to one Google account, so the screenshot is the running console rather than a public demo.

![A question translated into parameterized SQL, with the value that query returns](docs/screenshots/console.png)

Ask a sales question in plain words, get a parameterized SQL query and the value it returns.

**There is no language model in this path.** The translator matches two fixed question shapes
(`total sales` and `order count`, each optionally followed by `for REGION`) and emits a
parameterized SQL query. Anything outside those shapes is refused with a reason rather than
guessed. The sample table has three rows, so the numbers are small on purpose.

## Live app

https://ai-data-analyst-text-to-sql.pbalachandra002.workers.dev

Sign in with Google (only pbalachandra002@gmail.com is allowed), ask a question, and the last 100
runs are kept in D1 for that account.

## Stack

- Cloudflare Worker serving the page, the JSON API and the Google sign-in routes
- D1 for run history
- Shared sign-in module (`hosting/auth.mjs`): Google OAuth, signed session cookie, single allowed address
- `hosting/engine.mjs` holds the grammar, the SQL it emits, and the value computed over the same rows

## Local development

```sh
npm install
npm test
npm run build
```

The original Python implementation (`engine.py`, `app.py`) is still in the repository and still
passes its own tests; the Worker is a port of it and `test/engine.test.mjs` checks the port against
the same `expected.json` the Python engine produces.

The interpreter accepts two deterministic patterns: total sales and order count, optionally followed by 'for REGION'. It exposes the selected SQL and separate parameters. The queries run over synthetic data with SQLite query_only enabled. Arbitrary SQL and model-generated SQL are outside the interface.

## Run locally

Use Python 3.11 or later. The core demo uses only the Python standard library.

```sh
python app.py
```

Open http://127.0.0.1:8000 to edit the checked-in sample and run the analysis.

```sh
python -m unittest -v
python benchmark.py
docker build -t portfolio-app .
docker run --rm -p 127.0.0.1:8000:8000 -v portfolio-data:/data portfolio-app
```

## Architecture

```mermaid
flowchart LR
  Browser[Browser] --> API[HTTP JSON API]
  API --> Engine[Analysis engine]
  API --> Store[SQLite run history]
  Tests[Tests and benchmark] --> Engine
```

`POST /api/run` accepts up to 64 KiB of JSON. The example input and expected output are in `public/sample.json` and `expected.json`. SQLite retains the last 100 successful results. The demo uses one shared on-disk store, so use synthetic data. It binds to loopback by default and needs a managed ingress with authentication and request limits for private data or an exposed deployment.

Benchmarks use 100 warm-up calls and 1,000 timed calls against the sample. They exclude HTTP and SQLite overhead. The workflow builds and smoke-tests the image when GitHub Actions executes the workflow.

## Browser demo

[Run the sample engine](https://pbalachandra123.github.io/demos.html?project=ai-data-analyst-text-to-sql). The browser runs the Python engine via WebAssembly. Run locally or use the container for the HTTP API and persistent run history. Successful main-branch CI runs export the smoke-tested image as a GitHub Actions artifact for seven days.
