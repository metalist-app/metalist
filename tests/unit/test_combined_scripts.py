"""The page's scripts joined into two files (app/services/combined_scripts.py), run in Node to
check that a joined module means what it meant in a file of its own."""

from __future__ import annotations

import gzip
import json
import os
from pathlib import Path
import re
import subprocess

import pytest

from app.services.combined_scripts import (
    PLACES_MODULE,
    RUNNER_MODULE,
    SIGN_IN_FILE,
    WORKSPACE_FILE,
    CombinedScripts,
    ScriptNotJoinable,
    read_module,
)

SCRIPTS = Path(__file__).resolve().parents[2] / "app" / "static" / "js"
LATER_NS = 10**18
MAIN = "main.js"


def _folder(tmp_path: Path, scripts: dict[str, str]) -> Path:
    folder = tmp_path / "js"
    for name, text in {**scripts, RUNNER_MODULE: (SCRIPTS / RUNNER_MODULE).read_text(encoding="utf-8")}.items():
        path = folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode("utf-8"))
    return folder


def _write_answers(folder: Path, target: Path) -> None:
    """What the server answers for each address, as files Node can import."""
    (target / "modules").mkdir(parents=True, exist_ok=True)
    (target / "package.json").write_text('{"type": "module"}', encoding="utf-8")
    (target / RUNNER_MODULE).write_bytes((folder / RUNNER_MODULE).read_bytes())
    for name, file in CombinedScripts(folder).files().items():
        path = target / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(file.text)


def _run(target: Path, script: str) -> str:
    (target / "check.mjs").write_text(script, encoding="utf-8")
    done = subprocess.run(["node", "check.mjs"], cwd=target, capture_output=True, text=True, encoding="utf-8", check=False)
    assert done.returncode == 0, done.stderr
    return done.stdout


FORMS = {
    MAIN: """import { shown, Named as Renamed } from './modules/forms.js';
import * as forms from './modules/forms.js';
import { passedOn, usedAndPassed } from './modules/passing.js';
import './modules/side-effect.js';
globalThis.found = [shown(), new Renamed().name, forms.LIST.join(), Object.keys(forms).sort().join(),
  passedOn, usedAndPassed, globalThis.sideEffect];
export async function later() {
  const { WHERE, whichLine } = await import('./modules/lazy.js');
  return [WHERE, whichLine()];
}
""",
    "modules/forms.js": """// `import x from 'y'` in a comment, and "export const" in a string, stay as they are.
const said = "export const NOT = 'an export'; import('./nothing.js')";
export function shown() { return said.length + helper(); }
function helper() { return 1; }
export class Named { name = 'named'; }
export const LIST = [1, 2], OTHER = `a ${LIST_NAME()} b`
function LIST_NAME() { return 'list'; }
const late = 'late';
export { late, helper as assist };
// the last line, a comment with no line break""",
    "modules/passing.js": """import { LIST } from './forms.js';
export { late as passedOn, OTHER } from './forms.js';
export { LIST as usedAndPassed };
export const COUNT = LIST.length;
""",
    "modules/side-effect.js": "globalThis.sideEffect = 'ran';\n",
    "modules/lazy.js": """export const WHERE = import.meta.url;
export function whichLine() {
  return new Error('here').stack.split('\\n')[1];
}
""",
}


def test_every_form_the_page_uses_means_the_same_joined(tmp_path: Path) -> None:
    folder = _folder(tmp_path, FORMS)
    target = tmp_path / "answers"
    _write_answers(folder, target)
    script = """
const main = await import('./main.js');
const [where, line] = await main.later();
const forms = await import('./modules/forms.js');
console.log(JSON.stringify({found: globalThis.found, where, line, exported: Object.keys(forms).sort(),
  again: new forms.Named() instanceof (await import('./modules/forms.js')).Named}));
"""
    joined = json.loads(_run(target, script))
    (folder / "package.json").write_text('{"type": "module"}', encoding="utf-8")
    separate = json.loads(_run(folder, script))

    assert joined["found"] == separate["found"]
    assert joined["exported"] == separate["exported"] == ["LIST", "Named", "OTHER", "assist", "late", "shown"]
    assert joined["again"] is True
    # Each module keeps its own address, and its lines keep their distance from its first.
    assert joined["where"].endswith("/modules/lazy.js") and separate["where"].endswith("/modules/lazy.js")
    text = (target / WORKSPACE_FILE).read_text(encoding="utf-8").split("\n")
    definition = next(index for index, line in enumerate(text, 1) if line.startswith('scripts.define("modules/lazy.js"'))
    assert f'"modules/lazy.js", {definition}, ' in text[definition - 1]
    where_joined = re.search(r"workspace\.js:(\d+):", joined["line"])
    where_separate = re.search(r"lazy\.js:(\d+):", separate["line"])
    assert where_joined is not None and where_separate is not None
    assert int(where_joined[1]) - definition == int(where_separate[1]) == 3


def test_a_module_asked_for_by_its_address_is_the_one_the_page_runs(tmp_path: Path) -> None:
    folder = _folder(tmp_path, {
        MAIN: "import { counter } from './modules/state.js';\ncounter.value += 1;\n",
        "modules/state.js": "export const counter = {value: 0};\n",
    })
    target = tmp_path / "answers"
    _write_answers(folder, target)
    printed = _run(target, """
const { counter } = await import('./modules/state.js');
const before = counter.value;
await import('./main.js');
console.log(before, counter.value);
""")
    assert printed.split() == ["0", "1"]


def test_the_sign_in_page_asks_for_its_own_code_only(tmp_path: Path) -> None:
    folder = _folder(tmp_path, {
        MAIN: "import './modules/login.js';\nexport function start() { return import('./modules/workspace.js'); }\n",
        "modules/login.js": "export const A = 1;\n",
        "modules/workspace.js": "import './login.js';\nexport const B = 2;\n",
        "modules/never-imported.js": "export default 1;\n",
    })
    files = CombinedScripts(folder).files()
    assert "modules/login.js" in files[SIGN_IN_FILE].text.decode()
    assert "scripts.define(\"modules/workspace.js\"" not in files[SIGN_IN_FILE].text.decode()
    workspace = files[WORKSPACE_FILE].text.decode()
    assert "scripts.define(\"modules/workspace.js\"" in workspace and "scripts.define(\"modules/login.js\"" not in workspace
    assert set(files) == {SIGN_IN_FILE, WORKSPACE_FILE, MAIN, "modules/login.js", "modules/workspace.js"}
    assert gzip.decompress(files[WORKSPACE_FILE].compressed) == files[WORKSPACE_FILE].text


def test_a_changed_script_is_joined_again_and_nothing_else_read(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    folder = _folder(tmp_path, {MAIN: "import { A } from './modules/a.js';\nglobalThis.a = A;\n",
                                "modules/a.js": "export const A = 1;\n"})
    scripts = CombinedScripts(folder)
    first = scripts.files()
    assert scripts.files() is first, "nothing changed: the same files"
    (folder / "modules" / "a.js").write_bytes(b"export const A = 22;\n")
    os.utime(folder / "modules" / "a.js", ns=(LATER_NS, LATER_NS))
    read: list[str] = []
    monkeypatch.setattr("app.services.combined_scripts.read_module",
                        lambda name, source: (read.append(name), read_module(name, source))[1])
    assert "const A = 22;" in scripts.files()[SIGN_IN_FILE].text.decode()
    assert read == ["modules/a.js"]


@pytest.mark.parametrize(("text", "why"), [
    ("export default 1;\n", "main.js:1: a default or a star export"),
    ("export * from './modules/a.js';\n", "main.js:1: a default or a star export"),
    ("\nimport a from './modules/a.js';\n", "main.js:2: a default import"),
    ("export let a = 1;\n", "main.js:1: an exported variable that can change"),
    ("export const { a } = globalThis;\n", "main.js:1: an exported destructuring"),
    ("const a = 1;\nawait a;\n", "main.js:2: an await outside functions"),
    ("console.log(import.meta.env);\n", "main.js:1: a use of import.meta other than import.meta.url"),
    ("import { a } from 'package';\n", "main.js:1: an import of package"),
    ("import '../outside.js';\n", "main.js:1: an import of ../outside.js, outside the scripts' folder"),
    ("const $import = 1;\n", "are taken by the joined files"),
    ("const = ;\n", "main.js is not valid JavaScript"),
])
def test_a_form_the_joined_files_do_not_carry_is_refused_by_name(text: str, why: str) -> None:
    with pytest.raises(ScriptNotJoinable) as refused:
        read_module(MAIN, text.encode("utf-8"))
    assert why in str(refused.value)


def test_a_missing_module_or_export_is_refused_by_name(tmp_path: Path) -> None:
    missing = _folder(tmp_path / "one", {MAIN: "import './modules/none.js';\n"})
    with pytest.raises(ScriptNotJoinable, match="modules/none.js is imported"):
        CombinedScripts(missing).files()
    unnamed = _folder(tmp_path / "two", {MAIN: "import { b } from './modules/a.js';\n", "modules/a.js": "export const a = 1;\n"})
    with pytest.raises(ScriptNotJoinable, match="main.js: modules/a.js exports no b"):
        CombinedScripts(unnamed).files()


def test_the_pages_own_scripts_join_with_every_line_in_its_place(tmp_path: Path) -> None:
    files = CombinedScripts(SCRIPTS).files()
    joined: set[str] = set()
    for name in (SIGN_IN_FILE, WORKSPACE_FILE):
        path = tmp_path / Path(name).with_suffix(".mjs").name
        path.write_bytes(files[name].text)
        subprocess.run(["node", "--check", str(path)], check=True)
        lines = files[name].text.decode("utf-8").split("\n")
        for match in re.finditer(r'^scripts\.define\("([^"]+)", (\d+), ', files[name].text.decode("utf-8"), re.MULTILINE):
            module, before = match[1], int(match[2])
            assert module not in joined
            joined.add(module)
            source = (SCRIPTS / module).read_text(encoding="utf-8").split("\n")
            comments = [index for index, line in enumerate(source) if line.lstrip().startswith("//")]
            assert all(lines[before + index].rstrip("\r") == source[index].rstrip("\r") for index in comments), module
    assert {MAIN, "modules/app-start.js", PLACES_MODULE} <= joined
    assert RUNNER_MODULE not in joined
