"""Warn on new browser tests that click a measured point without checking visibility."""
from __future__ import annotations

import argparse
from pathlib import Path
import re
import subprocess

from tree_sitter import Language, Node, Parser, Query, QueryCursor
import tree_sitter_javascript

JS = Language(tree_sitter_javascript.language())
MEASUREMENT = Query(JS, """
(lexical_declaration
  (variable_declarator name: (identifier) @point
    value: (await_expression (call_expression
      function: (member_expression object: (identifier) @page property: (property_identifier) @method)
      arguments: (arguments) @args)))) @declaration
""")
MEMBERS = Query(JS, "(member_expression property: (property_identifier) @name)")
VISIBILITY_CHECKS = {b"scrollIntoView", b"scrollTo", b"elementFromPoint", b"elementsFromPoint", b"innerHeight"}
ADVICE = ("Click the element by selector, or bring it into view and verify the hit target "
          "before clicking measured coordinates. Reload can leave the element offscreen.")


def _unchecked_measurement(arguments: Node) -> bool:
    names = {node.text for _, match in QueryCursor(MEMBERS).matches(arguments) for node in match["name"]}
    return b"getBoundingClientRect" in names and names.isdisjoint(VISIBILITY_CHECKS)


def unchecked_clicks(source: bytes, changed: set[int]) -> list[int]:
    """Recognize adjacent measurement and click statements. Helpers may establish visibility elsewhere."""
    root = Parser(JS).parse(source).root_node
    findings = []
    for _, match in QueryCursor(MEASUREMENT).matches(root):
        if match["method"][0].text not in (b"evaluate", b"$eval"):
            continue
        declaration = match["declaration"][0]
        click = declaration.next_named_sibling
        while click and click.type == "comment":
            click = click.next_named_sibling
        if not click or click.type != "expression_statement":
            continue
        first_line = declaration.start_point.row + 1
        last_line = click.end_point.row + 1
        if changed.isdisjoint(range(first_line, last_line + 1)):
            continue
        point = match["point"][0].text
        page = match["page"][0].text
        prefix = b"await" + page + b".mouse.click(" + point + b".x," + point + b".y"
        call = b"".join(click.text.split())
        if not call.startswith((prefix + b")", prefix + b",")):
            continue
        if _unchecked_measurement(match["args"][0]):
            findings.append(click.start_point.row + 1)
    return findings


def changed_lines(diff: str) -> dict[str, set[int]]:
    """Line numbers on the new side of a zero-context git diff."""
    files: dict[str, set[int]] = {}
    path = None
    for line in diff.splitlines():
        if line.startswith("diff --git "):
            path = None
        file = re.fullmatch(r"\+\+\+ b/(scripts/browser-[\w/-]+\.mjs)", line)
        if file:
            path = file[1]
            files[path] = set()
        hunk = re.match(r"@@ -[\d,]+ \+(?P<start>\d+)(?:,(?P<count>\d+))? @@", line)
        if path is not None and hunk:
            start = int(hunk["start"])
            # Git omits the count for a single added line. A deletion can
            # remove a guard between the measurement and the click.
            if hunk["count"] is None:
                files[path].add(start)
            else:
                count = int(hunk["count"])
                files[path].update(range(start, start + max(1, count)))
    return files


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    args = parser.parse_args()
    diff = subprocess.run(
        ["git", "diff", "--no-color", "--no-renames", "--unified=0", args.base, "--", "scripts/browser-*.mjs"],
        check=True, capture_output=True, text=True, encoding="utf-8",
    ).stdout
    for path, lines in changed_lines(diff).items():
        for line in unchecked_clicks(Path(path).read_bytes(), lines):
            print(f"::warning file={path},line={line},title=Browser click visibility::{ADVICE}")


if __name__ == "__main__":
    main()
