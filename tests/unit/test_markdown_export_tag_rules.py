"""Which tag rules a Markdown export writes (docs/design/markdown-export.md, "Tag rules"): the
rules about the tags the export writes, and the rules those lead to; never the whole list."""
from __future__ import annotations

from app.services.markdown_export.tag_rules import rule_lines_about, rules_section

RULES = (
    "jogging => exercise",
    "exercise => health",
    "cooking => home",
    "swim = swimming",
    "(trips lisbon) => portugal",
    '"metalist version" => metalist-version',
    "rowing OR jogging => cardio",
    "jogging:miles>10 => long-run",
)


def test_a_rule_about_a_tag_the_export_writes_is_written_with_the_rules_it_leads_to() -> None:
    # exercise is not written in the export, but jogging gives it, and it gives health.
    assert rule_lines_about(RULES, frozenset({"jogging"})) == (
        "jogging => exercise", "exercise => health", "rowing OR jogging => cardio", "jogging:miles>10 => long-run")


def test_rules_about_other_tags_stay_out() -> None:
    assert rule_lines_about(RULES, frozenset({"cooking"})) == ("cooking => home",)
    assert rule_lines_about(RULES, frozenset({"unrelated"})) == ()
    assert rule_lines_about(RULES, frozenset()) == ()


def test_a_rule_that_gives_a_written_tag_is_written() -> None:
    # Its left side is text, not a tag: it says where metalist-version comes from.
    assert rule_lines_about(RULES, frozenset({"metalist-version"})) == ('"metalist version" => metalist-version',)
    # health is given by exercise; what gives exercise is not about this export.
    assert rule_lines_about(RULES, frozenset({"health"})) == ("exercise => health",)


def test_a_rule_naming_a_written_tag_among_several_is_written() -> None:
    assert rule_lines_about(RULES, frozenset({"lisbon"})) == ("(trips lisbon) => portugal",)


def test_two_names_for_one_tag_are_written_from_either() -> None:
    assert rule_lines_about(RULES, frozenset({"swimming"})) == ("swim = swimming",)
    assert rule_lines_about(RULES, frozenset({"swim"})) == ("swim = swimming",)


def test_the_rules_keep_their_own_order() -> None:
    assert rule_lines_about(RULES, frozenset({"health", "cooking", "jogging"})) == (
        "jogging => exercise", "exercise => health", "cooking => home", "rowing OR jogging => cardio",
        "jogging:miles>10 => long-run")


def test_the_section_is_a_heading_a_line_and_the_rules_as_code() -> None:
    assert rules_section(("jogging => exercise", "exercise => health")) == (
        "## MetaList tag rules\n\n"
        "MetaList adds the tag on the right to every note the left side matches.\n\n"
        "```\njogging => exercise\nexercise => health\n```\n")


def test_a_rule_holding_backticks_gets_a_longer_fence() -> None:
    assert rules_section(("/```+/ => fenced",)).endswith("````\n/```+/ => fenced\n````\n")
