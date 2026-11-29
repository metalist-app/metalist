"""The tag rules a Markdown export writes (docs/design/markdown-export.md, "Tag rules"): the
rules about the tags the export writes, and the rules those tags lead to, in MetaList's own
syntax, for people to read. Never the whole list: a small export does not carry the vault's
every rule (decided 2026-11-29)."""
from __future__ import annotations

import re
from collections.abc import Sequence

from app.services.tag_ontology import PropertyAtom, Rule, TagAtom, parse_rules_text

# The rules' file in a .zip, beside the documents.
RULES_FILE_NAME = "MetaList rules.md"
_HEADING = "## MetaList tag rules"
_EXPLANATION = "MetaList adds the tag on the right to every note the left side matches."
_FENCE_MARK = "`"
# A code fence is three marks, or one more than the longest run of marks inside it.
_SHORTEST_FENCE = 3
_MARK_RUN_RE = re.compile(f"{_FENCE_MARK}+")


def _tags_tested(rule: Rule) -> frozenset[str]:
    """The tags a rule's left side reads: its tags, and the tags whose values it tests."""
    tested = set()
    for atom in rule.lhs:
        if isinstance(atom, TagAtom):
            tested.add(atom.tag)
        if isinstance(atom, PropertyAtom):
            tested.add(atom.condition.tag)
    return frozenset(tested)


def _tags_reached(rules: Sequence[Rule], written_tags: frozenset[str]) -> frozenset[str]:
    """The written tags and every tag the rules give from them, however many rules it takes."""
    reached = set(written_tags)
    is_growing = True
    while is_growing:
        is_growing = False
        for rule in rules:
            if rule.rhs not in reached and not _tags_tested(rule).isdisjoint(reached):
                reached.add(rule.rhs)
                is_growing = True
    return frozenset(reached)


def rule_lines_about(rule_lines: Sequence[str], written_tags: frozenset[str]) -> tuple[str, ...]:
    """The rule lines about the tags an export writes, in the rules' own order: a line that gives
    one of those tags, or reads one of them or a tag they lead to. A line holding several rules
    (`a = b`, `a OR b => c`) is written whole when any of its rules is."""
    rules_of_line = [parse_rules_text(text=f"{line}\n", filename="tag rules for an export") for line in rule_lines]
    reached = _tags_reached([rule for rules in rules_of_line for rule in rules], written_tags)
    chosen = tuple(
        line for line, rules in zip(rule_lines, rules_of_line)
        if any(rule.rhs in written_tags or not _tags_tested(rule).isdisjoint(reached) for rule in rules)
    )
    assert all(line in rule_lines for line in chosen)
    return chosen


def rules_section(rule_lines: Sequence[str]) -> str:
    """The rules as a document reads them: a heading, a line saying what a rule does, and the
    rules as code, so no Markdown reader takes `#`, `=>` or a quote in them for its own marks."""
    if len(rule_lines) == 0:
        raise ValueError("A rules section is written only when there are rules to write")
    longest_run = max((len(run) for line in rule_lines for run in _MARK_RUN_RE.findall(line)), default=0)
    fence = _FENCE_MARK * max(_SHORTEST_FENCE, longest_run + 1)
    rules = "\n".join(rule_lines)
    return f"{_HEADING}\n\n{_EXPLANATION}\n\n{fence}\n{rules}\n{fence}\n"


__all__ = ["RULES_FILE_NAME", "rule_lines_about", "rules_section"]
