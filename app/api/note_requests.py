"""Required HTTP request contracts; null remains explicit where the protocol allows it."""

from app.utils.byte_sizes import KIB, MIB
from typing import Annotated, Literal
from app.services.resource_limits import SHELL_SECONDS
from app.services.search_history_storage import MAX_TAG_ACTIVITY_RETENTION_DAYS
from typing_extensions import NotRequired, TypedDict
from pydantic import AfterValidator, ConfigDict, Field, with_config

MAX_IDENTIFIER_LENGTH = 256
MAX_TAG_ACTIVITY_WINDOWS = 20
# The AI proposes at most this many tags for one note.
MAX_PROPOSED_TAGS_PER_NOTE = 12
MAX_TAG_PROPOSAL_NOTES = 20_000

Identifier = Annotated[str, Field(min_length=1, max_length=MAX_IDENTIFIER_LENGTH)]
Text = Annotated[str, Field(max_length=MIB)]
# The longest note content (HTML) one request may carry, in characters: 16 Mi (2**24),
# so a single request cannot make the server hold an unbounded note.
MAX_NOTE_CONTENT_CHARS = 16_777_216
Content = Annotated[str, Field(max_length=MAX_NOTE_CONTENT_CHARS)]
# Clients build undo contexts as "tab:<id>|search:<executed query>|epoch:<n>", so the
# limit must admit any Text-sized search query (for example an "Open all references"
# query ORing every cited note ID) plus that small fixed envelope.
UndoContext = Annotated[str, Field(min_length=1, max_length=MIB + KIB)]
Nonnegative = Annotated[int, Field(ge=0)]
# A note's revision starts at 1 (app/db/schema.py, NOTE_REVISION_COLUMN).
NoteRevision = Annotated[int, Field(ge=1)]


def _unique_windows(value):
    if len(value) != len(set(value)):
        raise ValueError('Search windows must be unique')
    return value


WindowDays = Annotated[
    list[Annotated[int, Field(ge=1, le=MAX_TAG_ACTIVITY_RETENTION_DAYS)]],
    Field(max_length=MAX_TAG_ACTIVITY_WINDOWS),
    AfterValidator(_unique_windows),
]

@with_config(ConfigDict(strict=True))
class SortKey(TypedDict):
    domIndex: Nonnegative

@with_config(ConfigDict(strict=True))
class ScrollAnchor(TypedDict):
    anchorId: Identifier
    anchorBias: Literal['center', 'top']
    intraOffset: Nonnegative
    beltPrev: list[Identifier]
    beltNext: list[Identifier]
    anchorSortKey: SortKey

@with_config(ConfigDict(strict=True))
class Viewport(TypedDict):
    scrollY: Nonnegative
    scrollAnchor: ScrollAnchor | None

# A root sort order, and the same order reversed (app/services/root_sorting.py).
SortMode = Literal[
    'normal', 'created', 'updated', 'alphabetical', 'content-volume', 'file-size',
    'normal-reversed', 'created-reversed', 'updated-reversed', 'alphabetical-reversed', 'content-volume-reversed',
    'file-size-reversed',
]

@with_config(ConfigDict(strict=True))
class ViewDiffRequest(TypedDict):
    # Only a new input search changes the tab. An open quote runs closed but is saved as typed.
    searchInput: NotRequired[Text]
    clientId: Identifier
    editingNoteId: Text | None
    # The note find opened to show a match folded away, for this view only (docs/ui/find.md).
    findRevealNoteId: Text | None
    search: Text | None
    tabId: Identifier
    undoContext: UndoContext
    tabViewEmpty: bool
    visibleTopRootId: Text | None
    visibleBottomRootId: Text | None
    isUntaggedView: bool
    startAtListEnd: bool
    # editingNoteId is edited in a floating window: this view holds its lock, and the list draws
    # it as a note edited elsewhere (docs/ui/state-handling.md, "Floating note windows").
    editingInWindow: bool


# What one action changes, in order, and the list after it, in one request (docs/design/
# differential-view-protocol.md, "Changes and their view in one request"). Each change carries the
# fields its own route takes, checked against that route's model before any of them runs
# (app/api/routes/note_changes.py). noteId is empty for a change that is about no single note.
@with_config(ConfigDict(strict=True))
class NoteChange(TypedDict):
    kind: Identifier
    noteId: Annotated[str, Field(max_length=MAX_IDENTIFIER_LENGTH)]
    fields: dict[str, object]


# An action saves and unfolds the note being left, makes its change and credits it: four, with
# room for the few that make two.
MAX_CHANGES_PER_REQUEST = 8


@with_config(ConfigDict(strict=True))
class ChangesViewRequest(ViewDiffRequest):
    changes: Annotated[list[NoteChange], Field(min_length=1, max_length=MAX_CHANGES_PER_REQUEST)]
    # The view edits the note a change made or pasted; editingNoteId when none did.
    editsAnsweredNote: bool
    # Where the changes' undo steps go back to.
    viewport: Viewport


# What a view makes of its search contexts, in order, and the list after it, in one request (docs/
# design/differential-view-protocol.md, "Search contexts and their view in one request"): each with
# the fields its own route takes (app/api/routes/context_changes.py).
@with_config(ConfigDict(strict=True))
class ContextChange(TypedDict):
    kind: Identifier
    fields: dict[str, object]


# One for the action itself, or for each tab it closes, and one for each tab whose scroll, search or
# reference page the server was not told of yet. A view has at most 1,000 tabs (MAX_TABS, config.js).
MAX_CONTEXT_CHANGES_PER_REQUEST = 5000


@with_config(ConfigDict(strict=True))
class ContextsViewRequest(ViewDiffRequest):
    contextChanges: Annotated[list[ContextChange], Field(min_length=1, max_length=MAX_CONTEXT_CHANGES_PER_REQUEST)]


# An undo or a redo, which its own route takes in its address.
@with_config(ConfigDict(strict=True))
class HistoryStepRequest(TypedDict):
    clientId: Identifier
    undoContext: UndoContext


# A new note at the top with a text in it, and its tags beside those its search gives it: an
# AI answer kept as a note on the phone, or a new password, which is never shown being typed.
@with_config(ConfigDict(strict=True))
class NewNoteWithTextRequest(TypedDict):
    content: Content
    tags: Text
    # The root it goes above, as for an empty new note; None or '': the top of the vault.
    first_visible_note_id: Text | None
    search_query: Text | None
    tabId: Identifier
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport


# Search credit for a note, or (noteId empty) for the note the change before it made.
@with_config(ConfigDict(strict=True))
class CreditRequest(TypedDict):
    interactionType: Literal['edit', 'expand', 'command', 'fullscreen', 'move', 'indent', 'outdent']


# Find in the list (docs/ui/find.md): one step from a root position of the view.
@with_config(ConfigDict(strict=True))
class FindInListRequest(TypedDict):
    tabId: Identifier
    search: Text | None
    isUntaggedView: bool
    text: Annotated[str, Field(min_length=1, max_length=KIB)]
    fromRootIndex: Nonnegative
    direction: Literal['forward', 'backward']

@with_config(ConfigDict(strict=True))
class FindFileSnippetRequest(TypedDict):
    fileId: Identifier
    text: Annotated[str, Field(min_length=1, max_length=KIB)]

@with_config(ConfigDict(strict=True))
class ReferenceOriginScope(TypedDict):
    scopeTabId: Identifier
    searchQuery: Text
    sortMode: SortMode
    isUntaggedView: bool

@with_config(ConfigDict(strict=True))
class UpdateTabSortModeRequest(TypedDict):
    tabId: Identifier
    sortMode: SortMode
    clientId: Identifier
    undoContext: UndoContext

@with_config(ConfigDict(strict=True))
class UpdateTabDateFilterRequest(TypedDict):
    tabId: Identifier
    field: Literal["created", "updated"]
    # "none" shows every date again.
    rangeKind: Literal["none", "today", "last-7-days", "last-30-days", "this-year", "custom"]
    # A custom range's ends (YYYY-MM-DD); "" for an open end, and for every other range.
    fromDate: Text
    toDate: Text
    clientId: Identifier
    undoContext: UndoContext

@with_config(ConfigDict(strict=True))
class UpdateTabFileFilterRequest(TypedDict):
    tabId: Identifier
    # "none" shows every note again; else a kind checked by make_file_filter.
    kind: str
    clientId: Identifier
    undoContext: UndoContext

@with_config(ConfigDict(strict=True))
class SearchContextForSearchRequest(TypedDict):
    # A search link's search (docs/design/search-links.md).
    search: str


@with_config(ConfigDict(strict=True))
class TakeOverEditingRequest(TypedDict):
    # The note tapped: its root, being edited in another view, is taken over (multi-view step 4),
    # to edit it or for a change there (a fold, a tick).
    noteId: str
    isForChange: bool


@with_config(ConfigDict(strict=True))
class CreateNewTabRequest(TypedDict):
    copyFromTabId: Identifier
    # True duplicates the tab, everything it shows included; False opens a blank one.
    copiesView: bool
    # A reference page belongs to the view that opened it alone (multi-view editing step 2).
    isPage: bool
    clientId: Identifier

@with_config(ConfigDict(strict=True))
class ShowTabRequest(TypedDict):
    # This view now shows tab tabId: the one way a view changes the tab it shows.
    tabId: Identifier


@with_config(ConfigDict(strict=True))
class SetReferencePageRequest(TypedDict):
    # Tab tabId of this view is a reference page showing referenceQuery, opened from fromTabId.
    tabId: Identifier
    fromTabId: Identifier
    referenceQuery: Text
    viewKind: Literal['source', 'backlinks', 'reference', 'references']
    originScope: ReferenceOriginScope


# A new search context beside copyFromTabId, searching searchQuery ("" for every note) and shown,
# as one change.
@with_config(ConfigDict(strict=True))
class NewContextRequest(TypedDict):
    copyFromTabId: Identifier
    searchQuery: Text
    clientId: Identifier


# A reference page opened from fromTabId and shown: a new tab of this view, its page set and the tab
# shown, as one change.
@with_config(ConfigDict(strict=True))
class OpenReferenceRequest(TypedDict):
    fromTabId: Identifier
    referenceQuery: Text
    viewKind: Literal['source', 'backlinks', 'reference', 'references']
    originScope: ReferenceOriginScope
    clientId: Identifier


@with_config(ConfigDict(strict=True))
class UpdateTabScrollRequest(TypedDict):
    # This view's scroll in tab tabId is now this: the one way a view's scroll in a tab changes.
    tabId: Identifier
    scrollY: Nonnegative
    anchorRootId: Text | None
    scrollAnchor: ScrollAnchor | None
    # The tab-state version the browser had when it measured the scroll.
    version: Nonnegative


@with_config(ConfigDict(strict=True))
class MoveTabRequest(TypedDict):
    # Tab tabId now sits where toTabId was: the one way the order of the tabs changes.
    tabId: Identifier
    toTabId: Identifier


@with_config(ConfigDict(strict=True))
class UpdateTabSearchRequest(TypedDict):
    # The search of tab tabId is now searchQuery: the one way a view changes a search.
    tabId: Identifier
    searchQuery: Text


@with_config(ConfigDict(strict=True))
class UpdateTabUntaggedViewRequest(TypedDict):
    tabId: Identifier
    isUntaggedView: bool
    clientId: Identifier
    undoContext: UndoContext

@with_config(ConfigDict(strict=True))
class DeleteTabRequest(TypedDict):
    tabId: Identifier

@with_config(ConfigDict(strict=True))
class SearchSuggestionsRequest(TypedDict):
    query: Text
    windowDays: WindowDays

@with_config(ConfigDict(strict=True))
class PrioritizeTagSuggestionsRequest(TypedDict):
    query: Text
    search_query: Text | None

@with_config(ConfigDict(strict=True))
class TagInteractionsRequest(TypedDict):
    noteId: Identifier
    interactionType: Literal['edit', 'expand', 'command', 'fullscreen', 'move', 'indent', 'outdent']

@with_config(ConfigDict(strict=True))
class SearchSuggestionInteractionRequest(TypedDict):
    tag: Identifier

@with_config(ConfigDict(strict=True))
class TabSearchInteractionRequest(TypedDict):
    searchQuery: Text

@with_config(ConfigDict(strict=True))
class DictationPasteRequest(TypedDict):
    """Text pasted into the search bar or the tag bar, and the field's current value."""
    text: Text
    target: Literal["search", "tags", "tag"]
    current_value: Text
    # The spoken phrases around a quoted phrase (Dictation Settings).
    quote_open: Identifier
    quote_close: Identifier
    # Spoken before a search term to exclude it (Dictation Settings).
    negate_phrase: Identifier

@with_config(ConfigDict(strict=True))
class ReferenceSuggestionsRequest(TypedDict):
    """What was typed after `[[` in a note, the note it is typed in, and the tab's view
    (its search, '' for none, and kind), whose notes rank first."""
    query: Text
    editing_note_id: Identifier
    search: Text
    tabId: Identifier
    isUntaggedView: bool

@with_config(ConfigDict(strict=True))
class ReferenceLinesRequest(TypedDict):
    """What was typed after `[[` up to a `#` (a note's name, or its id) and after the `#` (words
    of a line in it), the note it is typed in, and the tab's view, as ReferenceSuggestionsRequest."""
    note_query: Text
    line_query: Text
    editing_note_id: Identifier
    search: Text
    tabId: Identifier
    isUntaggedView: bool

@with_config(ConfigDict(strict=True))
class TagSuggestionsRequest(TypedDict):
    note_id: Identifier
    anchors: list[Identifier]
    explicit_tags: list[Identifier]
    prefix: Text
    content_html: Content
    # The search of the list the note is edited in: a tag it excludes is not offered unasked.
    search: Text

@with_config(ConfigDict(strict=True))
class FormatPreviewRequest(TypedDict):
    # Pasted text and the format the "Apply as …" card offers for it (`@csv`, `@code=python`).
    text: Content
    tags_text: Text

@with_config(ConfigDict(strict=True))
class EditPreviewRequest(TypedDict):
    # The edited note's content with the caret marked (app/services/edit_previews.py).
    marked_content_html: Content
    tags_text: Text

@with_config(ConfigDict(strict=True))
class TagDetailsRequest(TypedDict):
    note_id: Identifier
    tag: Identifier
    tags_text: Text
    content_html: Content

@with_config(ConfigDict(strict=True))
class SearchTagDetailsRequest(TypedDict):
    query: Text
    tag: Identifier
    start: Nonnegative
    end: Nonnegative
    excluded: bool
    windowDays: WindowDays

@with_config(ConfigDict(strict=True))
class CreateNoteTopRequest(TypedDict):
    first_visible_note_id: Text | None
    search_query: Text | None
    # The search context the note is made in: its virtual folder (an experiment) files it there.
    tabId: Identifier
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class CreateSiblingRequest(TypedDict):
    search_query: Text | None
    tabId: Identifier
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class CreateChildRequest(TypedDict):
    search_query: Text | None
    tabId: Identifier
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class SaveNoteRequest(TypedDict):
    clientId: Identifier
    content: Content
    tags: Text
    # The note's revision this page opened it at, or had from its last save (§3.3).
    baseRevision: NoteRevision
    # The editing pass the save belongs to: one pass is one undo step (§3.1).
    editPass: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class AddSelectedTextTagRequest(TypedDict):
    selectedText: Identifier
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class AcceptTagProposalRequest(TypedDict):
    proposal: Identifier
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class AddTagProposalsRequest(TypedDict):
    # note id -> the AI's tags for it: the edited note and maybe notes below it.
    proposals: Annotated[dict[Identifier, Annotated[list[Identifier], Field(min_length=1, max_length=MAX_PROPOSED_TAGS_PER_NOTE)]],
                         Field(min_length=1, max_length=MAX_TAG_PROPOSAL_NOTES)]
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

# The fields naming a tab's view: its tab, search ('' for none) and kind. Every
# request below that names a view carries them (routes/notes.py _view_note_ids).
class ViewScope(TypedDict):
    search: Text
    tabId: Identifier
    isUntaggedView: bool

# Deleting the notes a view shows (Delete Notes (Current View)…): first counted for the
# confirmation, then deleted only if that count still holds.
@with_config(ConfigDict(strict=True))
class CountNotesInViewRequest(TypedDict):
    search: Text
    tabId: Identifier
    isUntaggedView: bool
    # The tab asking: its own undo history is cleared by the deletion, so it keeps no file.
    clientId: Identifier

@with_config(ConfigDict(strict=True))
class DeleteNotesInViewRequest(TypedDict):
    search: Text
    tabId: Identifier
    isUntaggedView: bool
    expectedNoteCount: Nonnegative
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

# Tag Notes in View… (app/usecases/tag_notes_in_view.py): the tags it suggests as one is typed,
# how many notes adding or removing one changes, then the change, made only if that count holds.
@with_config(ConfigDict(strict=True))
class TagNotesInViewSuggestionsRequest(TypedDict):
    search: Text
    tabId: Identifier
    isUntaggedView: bool
    action: Literal['add', 'remove']
    prefix: Text

@with_config(ConfigDict(strict=True))
class CountTagNotesInViewRequest(TypedDict):
    search: Text
    tabId: Identifier
    isUntaggedView: bool
    action: Literal['add', 'remove']
    tag: Identifier

@with_config(ConfigDict(strict=True))
class TagNotesInViewRequest(TypedDict):
    search: Text
    tabId: Identifier
    isUntaggedView: bool
    action: Literal['add', 'remove']
    tag: Identifier
    expectedNoteCount: Nonnegative
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

# Replace Text (Global)… (app/usecases/replace_text.py): how many notes and matches replacing
# changes in the whole vault, then the change, made only if that count of notes holds.
# replaceWith may be empty: the matches are removed.
@with_config(ConfigDict(strict=True))
class CountReplaceTextRequest(TypedDict):
    findText: Text
    replaceWith: Text

@with_config(ConfigDict(strict=True))
class ReplaceTextRequest(TypedDict):
    findText: Text
    replaceWith: Text
    expectedNoteCount: Nonnegative
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

# The view a robot count (🤖 N) was shown in: its tab, search ('' for none) and kind.
@with_config(ConfigDict(strict=True))
class OpenToTagProposalsRequest(TypedDict):
    search: Text
    tabId: Identifier
    isUntaggedView: bool
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class ResolveRobotProposalsRequest(TypedDict):
    action: Literal["accept", "reject"]
    includesHiddenChildren: bool
    search: Text
    tabId: Identifier
    isUntaggedView: bool
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class RejectTagProposalRequest(TypedDict):
    proposal: Identifier
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class SplitNoteRequest(TypedDict):
    clientId: Identifier
    segments: Annotated[list[Content], Field(min_length=1)]
    tags: Text
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class ToggleTodoDoneRequest(TypedDict):
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

# A click on box taskIndex of a Markdown note's tasks: isTicked is the state asked for.
@with_config(ConfigDict(strict=True))
class ToggleMarkdownTaskRequest(TypedDict):
    clientId: Identifier
    taskIndex: Nonnegative
    isTicked: bool
    undoContext: UndoContext
    viewport: Viewport

# A click on folding callout calloutIndex's title in a Markdown note: isOpen is the state asked for.
@with_config(ConfigDict(strict=True))
class ToggleMarkdownCalloutRequest(TypedDict):
    clientId: Identifier
    calloutIndex: Nonnegative
    isOpen: bool
    undoContext: UndoContext
    viewport: Viewport

# A click on the title of <details> fold foldIndex in a Markdown note: isOpen is the state asked for.
@with_config(ConfigDict(strict=True))
class ToggleMarkdownFoldRequest(TypedDict):
    clientId: Identifier
    foldIndex: Nonnegative
    isOpen: bool
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class UnformatNoteContentRequest(TypedDict):
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

# Convert to Note: the file whose card it is, and which of the note's references that card is.
@with_config(ConfigDict(strict=True))
class ConvertFileToNoteRequest(TypedDict):
    clientId: Identifier
    fileId: Identifier
    occurrenceIndex: Nonnegative
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class ResizeNoteImageRequest(TypedDict):
    clientId: Identifier
    sourceKind: Literal['inline', 'file']
    occurrenceIndex: Nonnegative
    action: Literal['bigger', 'smaller', 'reset']
    undoContext: UndoContext
    viewport: Viewport

# The edited note's text and tags as the editor has them, unsaved; image sources
# may be left out (only the structure decides sizes).
@with_config(ConfigDict(strict=True))
class EditingImageSizesRequest(TypedDict):
    content: Content
    tags: Text

@with_config(ConfigDict(strict=True))
class FinishFileEditSessionRequest(TypedDict):
    clientId: Identifier
    hostNoteId: Identifier
    contentRevision: Annotated[int, Field(ge=1)]
    isNewDiagram: bool
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class RenameFileRequest(TypedDict):
    # The whole new name, extension included (it must be the file's own).
    name: Annotated[str, Field(min_length=1, max_length=KIB)]

@with_config(ConfigDict(strict=True))
class DiscardFileEditSessionRequest(TypedDict):
    contentRevision: Annotated[int, Field(ge=1)]

@with_config(ConfigDict(strict=True))
class RunShellEndpointRequest(TypedDict):
    timeoutSeconds: Annotated[int, Field(ge=0, le=SHELL_SECONDS)]

@with_config(ConfigDict(strict=True))
class MoveNoteEndpointRequest(TypedDict):
    tab_id: Identifier
    new_parent_id: Text | None
    sibling_id: Identifier
    position: Literal['BEFORE', 'AFTER']
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class MoveNoteToTopEndpointRequest(TypedDict):
    search_query: Text | None
    tab_id: Identifier
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class MoveNoteToBottomEndpointRequest(TypedDict):
    search_query: Text | None
    tab_id: Identifier
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class IndentNoteEndpointRequest(TypedDict):
    visible_prev_id: Text | None
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class OutdentNoteEndpointRequest(TypedDict):
    search_query: Text | None
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class CollapseEndpointRequest(TypedDict):
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class ExpandEndpointRequest(TypedDict):
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class SetCollapsedBulkEndpointRequest(TypedDict):
    note_ids: Annotated[list[Identifier], Field(min_length=1)]
    collapsed: bool
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class SetCollapsedInContextEndpointRequest(TypedDict):
    search_query: Text | None
    collapsed: bool
    recursive: bool
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class SetCollapsedSubtreeEndpointRequest(TypedDict):
    collapsed: bool
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class PrioritizeInViewEndpointRequest(TypedDict):
    tag: Identifier
    direction: Literal['front', 'back']
    search_query: Text | None
    tab_id: Identifier
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class AlphabetizeRootNotesEndpointRequest(TypedDict):
    direction: Literal['asc', 'desc']
    search_query: Text | None
    tab_id: Identifier
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class ResetUpdatedAtToCreatedAtEndpointRequest(TypedDict):
    search_query: Text | None
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class DeleteNoteRequest(TypedDict):
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

@with_config(ConfigDict(strict=True))
class CopyNoteEndpointRequest(TypedDict):
    clientId: Identifier

@with_config(ConfigDict(strict=True))
class PasteSiblingEndpointRequest(TypedDict):
    search_query: Text | None
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

# Paste Note at Top asks first, before it makes the note the paste fills.
@with_config(ConfigDict(strict=True))
class PasteAtTopCheckRequest(TypedDict):
    search_query: Text | None
    clientId: Identifier

@with_config(ConfigDict(strict=True))
class PasteChildEndpointRequest(TypedDict):
    search_query: Text | None
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport


# Password Audit (app/usecases/password_audit.py): the threshold and whether to ask about leaks.
@with_config(ConfigDict(strict=True))
class PasswordAuditRequest(TypedDict):
    # Below 3 or below 4: audit_passwords refuses any other, as WEAK_THRESHOLDS says.
    weakBelow: int
    checkLeaks: bool
    # True when the panel opens: everything checked again. False for an update while it is open.
    fresh: bool


# One password replaced, as the audit found it: the note's fingerprint then, and the new one.
@with_config(ConfigDict(strict=True))
class ReplacePasswordRequest(TypedDict):
    kind: Literal['note', 'region']
    regionIndex: Nonnegative
    fingerprint: Identifier
    passwordId: Identifier
    newPassword: Annotated[str, Field(min_length=1, max_length=KIB)]
    clientId: Identifier
    undoContext: UndoContext
    viewport: Viewport

