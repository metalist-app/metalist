"""Run the opt-in BatchRetry pilot with a locally supplied TLC 1.8.0."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile
import tomllib

HERE = Path(__file__).resolve().parent
JAR_DIGEST = "9b36e67cd0e1200c7c9cb7cb33ee3b23ace9df55d15e90a9a939f04a5a771ea1"
INVARIANT_FAILURE = 12
TEMPORAL_FAILURE = 13
LIMIT_SECONDS = 60
NO_FAULT = 'CONSTANT Fault = "none"'


def configured_rules(config: str) -> dict[str, str]:
    """One property per line in this pilot. Reject missing, extra or repeated entries."""
    rules = {}
    for line in config.splitlines():
        if line in {"SPECIFICATION Spec", NO_FAULT}:
            continue
        kind, name = line.split()
        if kind not in {"INVARIANT", "PROPERTY"} or name in rules:
            raise ValueError(line)
        rules[name] = kind
    if not rules or config.count(NO_FAULT) != 1:
        raise ValueError("Expected a fault-free configuration with named rules")
    return rules


def property_probes(name: str, entry: dict) -> list[str]:
    if not all(entry[key] for key in ("rule", "code", "tests", "faults", "gap")):
        raise ValueError(f"Incomplete entry for {name}")
    probes = entry["faults"].copy()
    if "outside_bounds" in entry:
        probes.extend(entry["outside_bounds"])
    return probes


def cases(config: str, links: dict):
    rules = configured_rules(config)
    if rules.keys() != links["properties"].keys() or links["model"] != "BatchRetry":
        raise ValueError("Configuration and property links disagree")
    yield "none", 0, "Model checking completed. No error has been found."
    seen = {"none"}
    for name, kind in rules.items():
        for fault in property_probes(name, links["properties"][name]):
            if fault in seen or not fault.isalpha():
                raise ValueError(f"Invalid or duplicate fault {fault}")
            seen.add(fault)
            if kind == "INVARIANT":
                yield fault, INVARIANT_FAILURE, f"Error: Invariant {name} is violated."
            else:
                yield fault, TEMPORAL_FAILURE, f"Error: Temporal property {name} was violated."


def main() -> None:
    java = Path(os.environ["JAVA_BIN"]).resolve(strict=True)
    jar = Path(os.environ["TLA2TOOLS_JAR"]).resolve(strict=True)
    if hashlib.sha256(jar.read_bytes()).hexdigest() != JAR_DIGEST:
        raise ValueError("Expected the pinned TLA+ tools 1.8.0 jar")
    config = (HERE / "BatchRetry.cfg").read_text(encoding="utf-8")
    links = tomllib.loads((HERE / "BatchRetry.links.toml").read_text(encoding="utf-8"))
    for fault, expected, message in cases(config, links):
        with tempfile.TemporaryDirectory(prefix="metalist-tlc-") as directory:
            work = Path(directory)
            (work / "BatchRetry.tla").write_bytes((HERE / "BatchRetry.tla").read_bytes())
            (work / "BatchRetry.cfg").write_text(config.replace(NO_FAULT, f'CONSTANT Fault = "{fault}"'), encoding="utf-8")
            run = subprocess.run(
                [str(java), "-XX:ActiveProcessorCount=1", "-XX:+UseSerialGC", "-Xmx128m", "-cp", str(jar),
                 "tlc2.TLC", "-workers", "1", "-noGenerateSpecTE", "BatchRetry.tla"],
                cwd=work, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=LIMIT_SECONDS, check=False,
            )
        if run.returncode != expected or message not in run.stdout.splitlines():
            raise RuntimeError(f"Unexpected result for {fault} (exit {run.returncode})\n{run.stdout}")
        steps = re.findall(r"^State [0-9]+: <([A-Za-z]+)", run.stdout, re.MULTILINE)
        if expected and not steps:
            raise RuntimeError(f"Missing counterexample for {fault}\n{run.stdout}")
        if expected:
            print(f"{fault} matched: {message.removeprefix('Error: ')}", " -> ".join(steps))
        else:
            print(next(line for line in run.stdout.splitlines() if re.match(r"^\d+ states generated,", line)))


if __name__ == "__main__":
    main()
