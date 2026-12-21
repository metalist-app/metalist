# Ontology Rules (v1)


Status: DB-backed (SQLite) and hot-editable via API/UI; rules are cached in memory.

## Scope

This document describes the ontology rule language currently implemented in:
- `app/services/tag_ontology.py`

Rules are stored in:
- SQLite `ontology_rules` table (loaded at startup into memory; edits update cache)

## Syntax

One rule per non-empty, non-comment line.

Operators:
- Implication: `LHS => RHS`
- Equality: `LHS = RHS` (syntactic sugar for `LHS => RHS` and `RHS => LHS`)

Comments:
- Blank lines are ignored
- Whole-line comments are ignored when they start with `#` or `//`
- Inline comments are not supported in v1

### Tags

- Tags are plain tokens (no special prefix required).
- `#` is allowed in tag tokens.
- Tags must be a single token with no spaces.
- Exact uppercase `OR` is reserved by search and is not a valid ontology tag;
  lowercase and mixed-case variants remain valid.

### LHS forms

LHS is one or more groups separated by uppercase `OR` (built 2026-10-29), each group a
conjunction of atoms, as in a search:
- A single atom: `foo => bar`
- Adjacent atoms, ANDed: `metalist version => metalist-version`
- A parenthesized group: `(atom atom atom) => bar` (nested parentheses are not allowed in v1)
- Groups joined by `OR`: `a b OR c d e => f` is sugar for the rules `(a b) => f` and
  `(c d e) => f`; `metalist:version OR metalist version => metalist-version` mixes a
  super tag term group with a tag group. Every atom type is allowed in any group.
- Date atoms combine the same way: `apartment @created>=2016 @created<2026-12-13 => Ghallager`.
- `OR` needs a term on each side (`OR needs a term before it` / `after it`); `=` stays a
  synonym between two single tags, never with `OR`.

Each group is its own rule everywhere: validation, the notes a saved rule refreshes (a line
with both a value group and a plain group refreshes both kinds of note: `rule_text_has_
plain_groups`; it had refreshed only the value notes), and About this tag, which names a
tag-only group that inferred a tag: `Also implied by "metalist" and "version" together`
(`AppliesThrough._tag_group_implying`). Tests: `tests/unit/test_rule_or_groups.py`.

### Atoms

Allowed atoms on the LHS:

1) Tag atom

```
foo
```

2) Text atom (quoted)

```
"some phrase"
'some phrase'
```

3) Regex atom

```
/.../
/.../i
```

Regex notes:
- `/.../i` is case-insensitive.
- Escaping a literal slash inside the pattern uses `\/`.

4) Super tag atom (a tag's values; `docs/design/tag-properties.md`)

```
jogging:miles>10
drug:dosage>500mg
task:status=done
task:due
task:due?
```

Every super tag search form except MAX and MIN: a comparison (`>`, `<`, `>=`, `<=`, `=`),
a property present (`task:due`) or missing on the note's own tag (`task:due?`). Examples:
`jogging:miles>10 => long-run`, `(jogging:miles>=26.2 race) => marathon`,
`task:due? => needs-date`.

Super tag atom notes:
- A rule with one decides from one note: its own values, read through implications as a
  search reads them (`exercise:duration>60` matches `swimming:duration=75` when
  `swimming => exercise`); its tag atoms read the tags the note carries, inherited ones
  too; its text atoms read the note's text.
- The tag it gives is the note's own: children inherit it like a written tag, and so do
  notes referencing the note (from the note's own tags: a tag atom satisfied only by an
  inherited tag does not reach them, as references never carry inherited tags). Values
  are never inherited.
- MAX and MIN are refused: whether a note holds the largest value depends on the other
  notes, so a tag could move between notes when one is added.
- In Edit Tag Relationships such a rule is an incoming condition of the tag it gives (its
  left column, the tag's own part a chip). Typing one suggests property names (from the
  tag and the tags implying it), units after a number, and saving warns when no note has
  that property on that tag ("No note has jogging:mile yet; check the spelling.").
- Renaming a tag rewrites its terms in rules (`jogging:miles>10` becomes
  `running:miles>10`); deleting a tag deletes the rules testing its values.
- Saving such a rule recomputes the tags of the notes it can concern (with a value of a property it tests, or carrying a tag a `?` term tests), their children and the notes referencing them; not the whole vault.

5) Date atom (a date the note has; `docs/ui/search-semantics.md`, Date Terms; built 2026-12-13)

```
@created>=2016
@updated<2026-01
@datetime<2026-12-13
```

Read as a search reads it: `@created` is when the note was typed, `@updated` when it was
last saved, `@datetime` the date written on it (a note with none never matches). Example:
`apartment @created<2026-12-13 @created>=2016 => Ghallager`.

Date atom notes:
- A rule with one is decided from the note alone, like a super tag rule, and the tag it gives
  is the note's own: children inherit it, whenever they were typed.
- Days are counted in the vault's own time zone, never the viewer's
  (`vault_time_zone.in_vault_zone`): a note's tags must not depend on who is looking. The
  first browser to open the vault gives it its zone, and Time Zone… changes it
  (`docs/ui/controls.md`, "Vault time zone"; decided 2026-12-19, since on the hosted service
  the server runs in UTC and a rule's day started at midnight UTC). Changing the zone
  decides these rules' tags again for every note; the notes' times are stored in UTC, so
  nothing is lost and changing back gives the same tags. A vault no browser has opened yet
  counts on the server's clock. A search's `@created` and `@updated` count the same days
  (decided 2026-12-20), so a search and a rule always agree about a note.
- A rule on `@updated` can give or take its tag at any save of the note, also one that
  changes no tag (`NoteStore.update_note_content`), and at Reset Updated to Created.
- Saving a rule with a date atom recomputes every note's tags (`@datetime`: the notes
  carrying one), since every note has the dates it reads.
- In Edit Tag Relationships it is an incoming condition shown as written; it names no tag to
  open, and saving it warns of no missing property.

## Semantics

A folder tag implies its parent folders (built 2026-11-11, `TagOntology.infer_effective_tags` and `infer_implication_only` with `parent_folder_tags`; `docs/design/folders-tab-and-multiple-folders.md` §6), with no rule written: a rule on `Projects/` reaches notes in `Projects/Client-A/`, and a rule giving `Archive/2026/` files the note in `Archive/` too. The tag bar still shows only the folder written in it.

Rules are applied per note as a monotone fixed point:
- Start with a set of tags.
- Repeatedly apply rules, only adding tags.
- Stop when no new tags are produced.

### Text atom semantics (word-boundary sugar)

Quoted text atoms are compiled as whole-word matches using `\b` boundaries.

- If the phrase is all-lowercase, it is treated as case-insensitive:
  - `"todo"` behaves like `/\btodo\b/i`
- Otherwise it is treated as case-sensitive:
  - `"TODO"` behaves like `/\bTODO\b/`
  - `"Todo"` behaves like `/\bTodo\b/`

This prevents accidental substring matches (e.g. `"TODO"` does not match `TODORS`).

## Testing

- Unit tests: `tests/unit/test_ontology_rules_store_sqlite.py`

## UI Interaction Spec (v1)

This section defines the initial UI interaction model for exploring and editing ontology rules.

In a read-only vault (the hosted service, a lapsed account; `docs/future-plans/hosted-account-states.md` §3.1) the dialog opens for exploring only: the controls that add, edit or remove a tag or a rule are left out.

### Concepts

- **Focus tag**: the tag currently centered in the UI.
- **Selected rule**: the rule currently shown in the center editor.

### Columns

- **Left column (incoming, direct-only)**
  - Direct tag implications: tags `A` where `A => focusTag`, excluding tags already in the focus SCC (synonyms).
  - Direct derivation rules: rules with `RHS == focusTag` where the LHS is not a single tag.
    - Display only the LHS expression (RHS is redundant with the current focus).
    - An incoming condition such as `"I'll" OR "I owe"` is one editable line. The
      focus view returns all its alternatives in `lhsGroups`, in order. Adding or
      editing keeps `OR` between groups. Parentheses enclose only terms that
      must match together. A misplaced `OR` leaves the field open for correction.
      See `scripts/browser-tag-relationship-regressions.mjs`.
- **Center column (focus + editor)**
  - Default: focus tag view (including equal/SCC members).
  - When a rule is selected: show the full rule and editing controls.
  - Editing only happens in the center column.
- **Right column (outgoing, direct-only)**
  - Only direct tag implications: tags `B` where `focusTag => B`.
  - Rules never appear in the right column in v1.

### Click behavior

Rule rows in the left column are clickable as a whole:
- Clicking the row (background/parentheses/whitespace) selects the rule for editing in the center.

Tag atoms inside rule rows are styled as chips and are clickable:
- Clicking a tag chip changes the focus tag to that tag.
- Clicking a tag chip must not also select the rule.

Text/regex atoms are styled but not clickable.

Implementation note (DOM):
- Rule row has an onClick handler for selecting the rule.
- Tag chips have their own onClick handler and call `event.stopPropagation()` to prevent the row click.

### Tag search

- An empty search loads only the namespace-wide distinct-tag count; it does not materialize thousands of hidden suggestion rows. Typing opens a capped dropdown sorted by prefix, substring, fuzzy match, then frequency.
- The footer reports the distinct catalog size as **N total unique tags** (explicit note tags plus tags referenced by ontology rules) and does not claim that every catalog entry is visible.
- The dropdown is anchored to the search input, not the adjacent **Add new tag…** action, and keeps compact suggestion rows over the columns.
- While typing, results prioritize **prefix matches**, then substring matches, then fuzzy (subsequence) matches.
- Each suggestion shows a count badge with the number of notes containing that tag.
- Arrow keys move selection (first item is selected by default); `Enter` applies the selected suggestion, fills the input, and blurs the field.
- Enter and the arrow keys act only on a result list built for the text in the box. While the list for what you just typed is on its way, the one on screen is for older text: Enter then closes it and opens the tag you typed, and the arrows wait for the new list.

### Relationship dialogs

- The add/edit dialogs for implications, synonyms, incoming conditions, and tags keep their visible submit button.
- **Add new tag…** presents only the tag input and actions; it omits redundant introductory copy and a redundant field label.
- The focused tag has a ✎ (edit) and a 🗑 (delete) button. 🗑 deletes it after the same confirmation as ✎ → **Delete tag…**.
- Editing the focused tag supports both rename and **Delete tag…**. Deletion requires a separate confirmation, removes the exact tag token from every note tag bar, and deletes every ontology rule that references the tag. Quoted text and regular-expression matchers with the same characters are not tag references and remain intact.
- **A condition is checked as it is typed** (built 2026-12-13; the maintainer typed `@created >= 2017 @created <= 2018`, pressed Add rule and got the red "Something went wrong.": "disallow while I'm typing and give me feedback"). In Add condition and Edit incoming rule the reason a condition can't be saved floats just above the field (`setFieldMessageAbove`, `docs/ui/modals.md` "Messages under a field": the suggestions sit under it), and Add rule / Save rule is dimmed with the reason as its tooltip, also while nothing is typed. Only a rule the server accepts leaves the dialog: the dialog asks `POST /ontology/rules/check` (`{"problem"}`, '' when nothing; the parser that saves the rule, saving nothing), and Enter pressed before the answer waits for it. What shows stays until the next answer, an answer for text typed over or for a closed dialog is dropped, and typing after Enter takes the Enter back (`OntologyModal._checkDialogRule`). A comparison split by a space says "Write a comparison without spaces (for example jogging:miles>2)". Tests: `tests/unit/ontology_rule_check.test.mjs`, `tests/unit/test_rule_check.py`, the `tag-relationships` suite.
- **A refused rule is rejected input** (`OntologyParseError` is an `InputRejected`, 2026-12-13): `400 {detail, inputRejected: true, problem}`, shown in the error dialog over the editor, and its failed request reloads nothing (`transactional_route`). Before, the editor threw it as an unexpected error.
- Suggestions open without an automatic selection; clicking a row selects it, and one `ArrowDown` selects the first row.
- Search and relationship-dialog inputs explicitly reset inherited modal margins, keeping suggestion panels directly below the field for incoming conditions, implications, synonyms, and edits.
- While a dialog input is focused, `Enter` performs the same submit action as that button when the user has not explicitly navigated to a suggestion.
- Arrow-key navigation marks the highlighted suggestion as explicit; the next `Enter` fills the input with that suggestion without submitting the relationship.
- Clicking a suggestion fills the input without submitting it and preserves that selection boundary for the next `Enter`.

### UI Mock

![Ontology UI mock](../tag-ui.jpg)
