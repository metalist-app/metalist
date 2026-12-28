"""Check every model here with a locally supplied TLC 1.8.0: each passes as it stands, and each
deliberate fault breaks exactly the property its links file names. Give model names to check only
those: `python models/check_models.py EditLocks`."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import tomllib

HERE = Path(__file__).resolve().parent
JAR_DIGEST = "9b36e67cd0e1200c7c9cb7cb33ee3b23ace9df55d15e90a9a939f04a5a771ea1"
INVARIANT_FAILURE = 12
TEMPORAL_FAILURE = 13
LIMIT_SECONDS = 60
# One worker each, so this many cores at most.
CASES_AT_ONCE = 4
NO_FAULT = 'CONSTANT Fault = "none"'
SIZE = re.compile(r"CONSTANT [A-Za-z]+ = [0-9]+")
ALL_WELL = "Model checking completed. No error has been found."


@dataclass(frozen=True)
class Case:
    model: str
    fault: str
    expected_exit: int
    message: str

    @property
    def name(self) -> str:
        return f"{self.model} {self.fault}"


def configured_rules(config: str) -> dict[str, str]:
    """One property per line. Reject missing, extra or repeated entries."""
    rules = {}
    for line in config.splitlines():
        if line in {"SPECIFICATION Spec", NO_FAULT} or SIZE.fullmatch(line):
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


def written_faults(model: str) -> set[str]:
    """The faults a model and the one it extends know."""
    text = (HERE / f"{model}.tla").read_text(encoding="utf-8")
    faults = set(re.findall(r'"([A-Za-z]+)"', " ".join(line for line in text.splitlines() if "Fault" in line)))
    for extended in re.findall(r"^EXTENDS (.+)$", text, re.MULTILINE):
        for name in extended.split(", "):
            if (HERE / f"{name}.tla").exists():
                faults |= written_faults(name)
    return faults


def cases_of(model: str) -> list[Case]:
    rules = configured_rules((HERE / f"{model}.cfg").read_text(encoding="utf-8"))
    links = tomllib.loads((HERE / f"{model}.links.toml").read_text(encoding="utf-8"))
    if rules.keys() != links["properties"].keys() or links["model"] != model:
        raise ValueError(f"The configuration and property links of {model} disagree")
    cases = [Case(model, "none", 0, ALL_WELL)]
    known = written_faults(model)
    seen = {"none"}
    for name, kind in rules.items():
        for fault in property_probes(name, links["properties"][name]):
            if fault in seen or fault not in known:
                raise ValueError(f"Unknown or duplicate fault {fault} of {model}")
            seen.add(fault)
            if kind == "INVARIANT":
                cases.append(Case(model, fault, INVARIANT_FAILURE, f"Error: Invariant {name} is violated."))
            else:
                cases.append(Case(model, fault, TEMPORAL_FAILURE, f"Error: Temporal property {name} was violated."))
    return cases


def run_case(case: Case, *, java: Path, jar: Path) -> str:
    """What TLC said, in a line; raises unless it is what the case expects."""
    with tempfile.TemporaryDirectory(prefix="metalist-tlc-") as directory:
        work = Path(directory)
        for module in HERE.glob("*.tla"):
            (work / module.name).write_bytes(module.read_bytes())
        config = (HERE / f"{case.model}.cfg").read_text(encoding="utf-8")
        (work / f"{case.model}.cfg").write_text(config.replace(NO_FAULT, f'CONSTANT Fault = "{case.fault}"'), encoding="utf-8")
        run = subprocess.run(
            [str(java), "-XX:ActiveProcessorCount=1", "-XX:+UseSerialGC", "-Xmx512m", "-cp", str(jar),
             "tlc2.TLC", "-workers", "1", "-noGenerateSpecTE", f"{case.model}.tla"],
            cwd=work, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=LIMIT_SECONDS, check=False,
        )
    if run.returncode != case.expected_exit or case.message not in run.stdout.splitlines():
        raise RuntimeError(f"Unexpected result for {case.name} (exit {run.returncode})\n{run.stdout}")
    steps = re.findall(r"^State [0-9]+: <([A-Za-z]+)", run.stdout, re.MULTILINE)
    if case.expected_exit and not steps:
        raise RuntimeError(f"Missing counterexample for {case.name}\n{run.stdout}")
    if case.expected_exit:
        return f"{case.name} matched: {case.message.removeprefix('Error: ')} {' -> '.join(steps)}"
    counted = next(line for line in run.stdout.splitlines() if re.match(r"^\d+ states generated,", line))
    return f"{case.name}: {counted}"


def main() -> None:
    java = Path(os.environ["JAVA_BIN"]).resolve(strict=True)
    jar = Path(os.environ["TLA2TOOLS_JAR"]).resolve(strict=True)
    if hashlib.sha256(jar.read_bytes()).hexdigest() != JAR_DIGEST:
        raise ValueError("Expected the pinned TLA+ tools 1.8.0 jar")
    models = sorted(path.stem for path in HERE.glob("*.tla"))
    if asked := sys.argv[1:]:
        if unknown := set(asked) - set(models):
            raise ValueError(f"No model named {sorted(unknown)}")
        models = asked
    cases = [case for model in models for case in cases_of(model)]
    with ThreadPoolExecutor(max_workers=CASES_AT_ONCE) as pool:
        for line in pool.map(lambda case: run_case(case, java=java, jar=jar), cases):
            print(line, flush=True)
    print(f"{len(cases)} cases of {len(models)} models as expected")


if __name__ == "__main__":
    main()
