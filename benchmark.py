"""Measure domain computation only using the checked-in sample."""
import json
from pathlib import Path
import platform
import statistics
import time

from engine import evaluate

sample = json.loads(Path("public/sample.json").read_text())
for _ in range(100):
    evaluate(sample)
samples = []
for _ in range(1000):
    start = time.perf_counter_ns()
    evaluate(sample)
    samples.append(time.perf_counter_ns() - start)
print(json.dumps({"python": platform.python_version(), "machine": platform.machine(),
                  "iterations": len(samples), "median_ns": statistics.median(samples),
                  "p95_ns": sorted(samples)[949]}, indent=2))
