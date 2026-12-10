# Data Analyst Text to SQL

Turn supported sales questions into parameterized SQLite queries.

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
