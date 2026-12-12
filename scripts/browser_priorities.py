"""Rank observed browser failures per second and read the latest main-branch rankings for one slice."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
import math
import os
from pathlib import Path
import subprocess
import sys

from scripts.resolve_release_validation import BROWSER_SUITES

PRIOR_PASSES = 5
MIN_SECONDS = 1
RETENTION_DAYS = 7
MAX_AGE = timedelta(days=RETENTION_DAYS)
VERSION = 1
ARTIFACT = "browser-priorities"
FILENAME = "priorities.json"


@dataclass
class _Sample:
    runs: int
    failures: int
    seconds: float

    def add(self, row: dict) -> None:
        self.runs += row["runs"]
        self.failures += row["failures"]
        if "totalSeconds" in row:
            self.seconds += row["totalSeconds"]
        else:
            # Older combined observations only recorded the longest round.
            self.seconds += row["maxSeconds"] * row["runs"]

    def score(self) -> float:
        rate = self.failures / (self.runs + PRIOR_PASSES)
        return rate / max(MIN_SECONDS, self.seconds / self.runs)


def _samples(records: list[dict]) -> dict[tuple[str, str], _Sample]:
    samples: dict[tuple[str, str], _Sample] = {}
    for run in records:
        if run["name"] != BROWSER_SUITES.name:
            continue
        for row in run["suites"]:
            if row["suite"] == "scale":
                continue
            key = f"{row['platform']}/{row['browser']}", row["suite"]
            if key not in samples:
                samples[key] = _Sample(0, 0, 0.0)
            samples[key].add(row)
    return samples


def priorities(records: list[dict], now: datetime) -> dict:
    """Use only actual executions in the reporting workflow's existing 30-day window."""
    scores: dict[str, dict[str, float]] = {}
    for (environment, suite), sample in _samples(records).items():
        if sample.failures:
            if environment not in scores:
                scores[environment] = {}
            scores[environment][suite] = sample.score()
    return dict(version=VERSION, asOf=now.isoformat(), scores=scores)


def scores_for(data: dict, environment: str, now: datetime) -> dict[str, float]:
    age = now - datetime.fromisoformat(data["asOf"])
    if data["version"] != VERSION or not timedelta(0) <= age <= MAX_AGE:
        raise ValueError("Outdated browser priorities")
    scores = data["scores"]
    if not isinstance(scores, dict):
        raise ValueError("Expected scores by environment")
    if environment not in scores:
        return {}
    entries = scores[environment]
    if not isinstance(entries, dict) or not all(
        type(value) in (float, int) and math.isfinite(value) and value > 0 for value in entries.values()
    ):
        raise ValueError("Invalid browser suite scores")
    return entries


def download(folder: Path) -> dict | None:
    # A test workflow or a branch artifact with the same name must never supply the scores.
    result = subprocess.run([
        "gh", "api", "repos/{owner}/{repo}/actions/workflows/ci-reliability.yml/runs?branch=main&status=success&per_page=100",
        "--jq", '[.workflow_runs[] | select(.event == "schedule" or .event == "workflow_dispatch")][0].id',
    ], check=True, capture_output=True, text=True)
    if result.stdout.strip() in ("", "null"):
        return None
    run_id = int(result.stdout)
    subprocess.run(["gh", "run", "download", str(run_id), "--name", ARTIFACT, "--dir", str(folder)], check=True)
    return json.loads((folder / FILENAME).read_text(encoding="utf-8"))


def main() -> None:
    data = download(Path(os.environ["RUNNER_TEMP"]) / ARTIFACT)
    if data is None:
        print("No recent main history available. Using the standard suite order.")
        return
    scores = scores_for(data, f"{sys.platform}/{sys.argv[1]}", datetime.now(timezone.utc))
    print(f"Browser priorities as of {data['asOf']} ({len(scores)} suites with failures)")
    with Path(os.environ["GITHUB_ENV"]).open("a", encoding="utf-8") as handle:
        handle.write(f"BROWSER_TEST_PRIORITIES={json.dumps(scores, allow_nan=False)}\n")


if __name__ == "__main__":
    main()
