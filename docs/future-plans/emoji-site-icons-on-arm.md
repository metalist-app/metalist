# Emoji site icons on Linux arm64 (might do, after the first release)

**Status:** Not scheduled; after the first release (the maintainer, 2026-12-05: "a very minor
case"). Found 2026-12-05 by GitHub's arm64 runner.

## What happens

A link's site icon is fetched and drawn by the server (`docs/ui/content-formatting.md`, "Link
icons"; `app/services/link_icons.py`). A few sites declare as their icon an SVG whose only content
is one emoji drawn as text, such as a fox:

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">🦊</text></svg>
```

resvg (`resvg_py`, `_drawn_svg`) draws that text with the system's color emoji font. It draws it on
Windows, macOS and Linux x86-64, and draws nothing on Linux arm64, although the same font
(`fonts-noto-color-emoji`) is installed there. The blank picture is refused, and the link shows
with no icon. Nothing else is affected: no error, and every other icon (bitmaps, SVGs of shapes)
is drawn.

**Where it matters:** the hosted service's servers run Linux on arm64 (decided 2026-12-02), so a
hosted vault shows no icon for such a site where a person's own computer shows one.

**Pinned by tests:** `tests/unit/test_link_icons.py` draws the emoji icon everywhere but Linux
arm64, and checks there that the blank icon is refused; a resvg that starts drawing it there fails
that test, which then says to revisit this note.

## Not known yet

Why arm64 differs: either the arm64 build of resvg draws no color emoji, or it does not find the
installed font.

## Ways to fix it, cheapest first

1. **Hand resvg the font file** instead of letting it search the system's fonts. If arm64 then
   draws the emoji, the fix is a few lines.
2. **Draw an emoji-only icon ourselves:** an SVG whose only content is one `<text>` holding one
   emoji is easy to recognise; Pillow (already used for icons) can draw a color emoji from a font
   file. Everything else stays with resvg.

Either needs an emoji font shipped with MetaList, so the server's own fonts stop mattering, and
that is the choice to make:

- **Noto Color Emoji** (Google, free licence): about 10 MB, roughly doubling the download.
- **An emoji picture set, such as Twemoji** (free with credit): no font drawing at all, also several
  MB, and it ages as new emoji appear.

A change here is checked on GitHub's arm64 runner (a branch check), which this Mac cannot be.
