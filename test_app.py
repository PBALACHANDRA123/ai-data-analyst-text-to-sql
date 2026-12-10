import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import app
from engine import evaluate

SAMPLE = json.loads(Path("public/sample.json").read_text())
EXPECTED = json.loads(Path("expected.json").read_text())

class EngineTests(unittest.TestCase):
    def test_sample_result(self):
        self.assertEqual(evaluate(SAMPLE), EXPECTED)

    def test_invalid_input(self):
        with self.assertRaises((ValueError, TypeError, KeyError)):
            evaluate(None)

class APITests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.previous = app.DATABASE
        app.DATABASE = os.path.join(self.directory.name, "runs.sqlite3")
        self.addCleanup(setattr, app, "DATABASE", self.previous)
        self.server = app.ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def stop(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()

    def post(self, data, content_type="application/json"):
        request = Request(self.url + "/api/run", data, {"Content-Type": content_type})
        return urlopen(request, timeout=5)

    def assert_status(self, status, action):
        with self.assertRaises(HTTPError) as error:
            action()
        self.assertEqual(error.exception.code, status)
        error.exception.close()

    def test_ui_and_persisted_run(self):
        with urlopen(self.url, timeout=5) as response:
            self.assertIn(b"Run analysis", response.read())
            self.assertIn("frame-ancestors", response.headers["Content-Security-Policy"])
        with self.post(json.dumps(SAMPLE).encode()) as response:
            self.assertEqual(json.load(response), EXPECTED)
        with sqlite3.connect(app.DATABASE) as connection:
            raw, = connection.execute("SELECT result FROM runs").fetchone()
        self.assertEqual(json.loads(raw), EXPECTED)

    def test_rejected_requests(self):
        self.assert_status(400, lambda: self.post(b"{"))
        self.assert_status(415, lambda: self.post(b"{}", "text/plain"))
        self.assert_status(413, lambda: self.post(b"x" * 65537))
        self.assert_status(404, lambda: urlopen(self.url + "/%2e%2e/app.py", timeout=5))
        self.assertFalse(os.path.exists(app.DATABASE))
