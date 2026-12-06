"""The problem report's command labels (`commandLabels` in app/static/config/problem-report-spec.json)
are exactly the labels the page can record (docs/ready-to-build/error-reports.md, section 3: "command
labels become a closed list"). A report keeps a label off the list only as `unlisted`, which is safe
but says nothing, so the list follows the code: a new command fails here until its label is listed,
and a label no code makes any more fails until it is taken off.

CommandGate records a label in `run`, which `runWhenFree` and `asCommand` go through
(command-gate-service.js); its background turns record nothing. A label is a fixed string, or built
where noted below, from a wrapper's callers' fixed strings or from the few values the code checks for.
"""

import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
MODULES = REPO / "app" / "static" / "js" / "modules"
SPEC_PATH = REPO / "app" / "static" / "config" / "problem-report-spec.json"

# A call that records its label: what it is called with, as written.
RECORDING_CALL = re.compile(
    r"CommandGate\.(?:run|runWhenFree|asCommand)\(\s*(?P<label>'[^']*'|`[^`]*`|[A-Za-z_$][\w$]*)"
)
FIXED_STRING = re.compile(r"'([^']*)'")

CONTEXT_MENU = "mode-manager/events/context-menu-events.js"
MOUSE = "mode-manager/events/mouse-events.js"
PALETTE = "command-palette/command-palette-controller.js"
REMOVAL = "mode-manager/services/referenced-note-removal-service.js"
VIRTUAL_FOLDERS = "mode-manager/services/virtual-folders-service.js"
ONTOLOGY = "modals/ontology-modal.js"
FIND = "mode-manager/services/find-in-list-service.js"

# Values the code itself checks for before it builds a label (each throws on any other).
TAG_PROPOSAL_ACTIONS = ("accept", "reject")  # mouse-events.js, "Tag proposal action must be accept or reject"
IMAGE_RESIZE_ACTIONS = ("bigger", "smaller")  # context-menu-events.js, IMAGE_RESIZE_ACTION_BY_KEY(_CODE)
MOVE_DROP_KINDS = ("reorder", "indent", "outdent")  # mouse-events.js, resolveMoveDragDrop
MOVE_DROP_DIRECTIONS = ("up", "down")  # mouse-events.js, resolveMoveDragDrop
FIND_DIRECTIONS = ("next", "previous")  # find-in-list-service.js, moveToMatch
PRIORITIZE_DIRECTIONS = ("front", "back")  # command-palette-controller.js, _prioritizeTag
ALPHABETIZE_DIRECTIONS = ("asc", "desc")  # command-palette-controller.js, _alphabetizeRootNotes


def source(relative: str) -> str:
    return (MODULES / relative).read_text(encoding="utf-8")


def every_source() -> dict[str, str]:
    return {
        path.relative_to(MODULES).as_posix(): path.read_text(encoding="utf-8")
        for path in sorted(MODULES.rglob("*.js"))
    }


def wrapper_calls(text: str, wrapper: str, leading_arguments: int) -> list[str]:
    """What each call of `wrapper` passes where the label goes, as written (definitions left out)."""
    skipped = r"[^,()]+,\s*" * leading_arguments
    calls = re.finditer(rf"(?<![\w$]){re.escape(wrapper)}\(\s*{skipped}([^,)]+?)\s*[,)]", text)
    definition = re.compile(rf"\s*(?:export\s+)?(?:async\s+)?(?:function\s+)?{re.escape(wrapper)}\([^)]*\)\s*\{{")
    written = []
    for call in calls:
        line_start = text.rfind("\n", 0, call.start()) + 1
        if definition.match(text, line_start) is not None:
            continue  # The function's own definition: `wrapper(name, …) {`.
        written.append(call.group(1).strip())
    return written


def wrapper_labels(text: str, wrapper: str, leading_arguments: int, built_elsewhere: frozenset[str]) -> set[str]:
    """The fixed strings `wrapper` is called with; any other argument must be one named in
    built_elsewhere, whose labels the caller lists itself."""
    labels = set()
    for written in wrapper_calls(text, wrapper, leading_arguments):
        fixed = FIXED_STRING.fullmatch(written)
        if fixed is not None:
            labels.add(fixed.group(1))
            continue
        assert written in built_elsewhere, (
            f"{wrapper}({written}) passes a label this test can't read: pass a fixed string, "
            "or say here where its values come from"
        )
    return labels


def built_labels() -> dict[tuple[str, str], set[str]]:
    """Each recording call whose label is not a fixed string: (file, label as written) -> its labels."""
    palette = source(PALETTE)
    prepared = wrapper_labels(
        palette, "_prepareForModalOpen", 0,
        frozenset({"commandName", "`commandPalette.prioritize.${direction}`",
                   "`commandPalette.alphabetizeRootNotes.${direction}`"}),
    )
    prepared |= wrapper_labels(palette, "_confirmAction", 0, frozenset())
    prepared |= {f"commandPalette.prioritize.{direction}" for direction in PRIORITIZE_DIRECTIONS}
    prepared |= {f"commandPalette.alphabetizeRootNotes.{direction}" for direction in ALPHABETIZE_DIRECTIONS}
    verbs_object = re.search(r"const VERBS = Object\.freeze\(\{([^}]*)\}\)", source(REMOVAL))
    assert verbs_object is not None, "referenced-note-removal-service.js names its removals in VERBS"
    verbs = re.findall(r"(\w+):", verbs_object.group(1))
    deleting = set()
    for text in every_source().values():
        deleting |= wrapper_labels(text, "deleteEditedNoteAskingIfReferenced", 1, frozenset())
    return {
        (ONTOLOGY, "name"): wrapper_labels(source(ONTOLOGY), "runBlockingCommand", 0, frozenset()),
        (CONTEXT_MENU, "`contextMenu.note.${commandName}`"): {
            f"contextMenu.note.{name}" for name in wrapper_labels(source(CONTEXT_MENU), "runOutlineMove", 0, frozenset())
        },
        (CONTEXT_MENU, "`contextMenu.tagProposals.${action}All`"): {
            f"contextMenu.tagProposals.{action}All" for action in TAG_PROPOSAL_ACTIONS
        },
        (CONTEXT_MENU, "`keyboard.image.${action}`"): {f"keyboard.image.{action}" for action in IMAGE_RESIZE_ACTIONS},
        (MOUSE, "`mouse.window_drag_${drop.kind}`"): {f"mouse.window_drag_{kind}" for kind in MOVE_DROP_KINDS},
        (MOUSE, "`mouse.drag_reorder_${drop.direction}`"): {
            f"mouse.drag_reorder_{direction}" for direction in MOVE_DROP_DIRECTIONS
        },
        # The filter chips' table: [chip, its ×, the command's name, what clears it].
        (MOUSE, "commandName"): set(re.findall(r"'(\w+Indicator\.clear)'", source(MOUSE))),
        (MOUSE, "`tagProposal.${action}`"): {f"tagProposal.{action}" for action in TAG_PROPOSAL_ACTIONS},
        (FIND, "`find.${direction}`"): {f"find.{direction}" for direction in FIND_DIRECTIONS},
        (REMOVAL, "`${action}.count_references`"): {f"{verb}.count_references" for verb in verbs},
        (REMOVAL, "`${action}.exit_editing_for_warning`"): {f"{verb}.exit_editing_for_warning" for verb in verbs},
        (REMOVAL, "commandName"): deleting,
        (VIRTUAL_FOLDERS, "name"): wrapper_labels(source(VIRTUAL_FOLDERS), "asCommand", 0, frozenset()),
        (PALETTE, "name"): wrapper_labels(palette, "_asViewCommand", 0, frozenset()),
        (PALETTE, "`commandPalette.prioritize.${direction}`"): {
            f"commandPalette.prioritize.{direction}" for direction in PRIORITIZE_DIRECTIONS
        },
        (PALETTE, "`commandPalette.alphabetizeRootNotes.${direction}`"): {
            f"commandPalette.alphabetizeRootNotes.{direction}" for direction in ALPHABETIZE_DIRECTIONS
        },
        (PALETTE, "`commandPalette.${commandName}`"): {
            f"commandPalette.{name}" for name in wrapper_labels(palette, "_setAllNotesCollapsed", 0, frozenset())
        },
        (PALETTE, "`${commandName}.exitEditing`"): {f"{name}.exitEditing" for name in prepared},
    }


def recording_calls() -> list[tuple[str, str]]:
    return [
        (relative, call.group("label"))
        for relative, text in every_source().items()
        for call in RECORDING_CALL.finditer(text)
    ]


def labels_the_page_records() -> set[str]:
    built = built_labels()
    labels = set()
    for relative, written in recording_calls():
        fixed = FIXED_STRING.fullmatch(written)
        if fixed is not None:
            labels.add(fixed.group(1))
            continue
        assert (relative, written) in built, (
            f"{relative}: CommandGate records the label {written}, which this test can't read: "
            "pass a fixed string, or add where its values come from to built_labels"
        )
        labels |= built[(relative, written)]
    return labels


def listed_labels() -> list[str]:
    return json.loads(SPEC_PATH.read_text(encoding="utf-8"))["commandLabels"]


def test_every_built_label_still_has_its_call() -> None:
    calls = set(recording_calls())
    stale = sorted(f"{relative}: {written}" for relative, written in built_labels() if (relative, written) not in calls)
    assert stale == [], f"built_labels names calls the code no longer makes: {stale}"


def test_each_built_label_set_is_found() -> None:
    empty = sorted(f"{relative}: {written}" for (relative, written), labels in built_labels().items() if not labels)
    assert empty == [], f"no label found for {empty}"


def test_every_label_the_page_records_is_listed() -> None:
    missing = sorted(labels_the_page_records() - set(listed_labels()))
    assert missing == [], f"add to commandLabels in {SPEC_PATH.name}: {missing}"


def test_the_list_holds_only_labels_the_page_records() -> None:
    stale = sorted(set(listed_labels()) - labels_the_page_records())
    assert stale == [], f"take out of commandLabels in {SPEC_PATH.name}: {stale}"


def test_the_list_is_sorted_and_has_no_repeats() -> None:
    listed = listed_labels()
    assert listed == sorted(set(listed))
