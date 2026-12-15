"""The skin regression should be caught at review time without banning precise pointer tests."""
from scripts.check_browser_clicks import changed_lines, unchecked_clicks


SKIN = b"""const notePoint = await page.evaluate(() => {
  const {left, top, width} = note.getBoundingClientRect();
  return {x: Math.round(left + width / 2), y: Math.round(top + 12)};
});
// click the note
await page.mouse.click(notePoint.x, notePoint.y, {button: 'right'});
"""


def test_warn_when_either_the_measurement_or_its_click_changes():
    assert unchecked_clicks(SKIN, {2}) == [6]
    assert unchecked_clicks(SKIN, {6}) == [6]
    assert unchecked_clicks(SKIN, {7}) == []
    assert unchecked_clicks(SKIN.replace(b"evaluate(", b"$eval(selector, "), {1}) == [6]
    assert unchecked_clicks(SKIN.replace(b"  const", b"/* note.scrollIntoView() */ const"), {1}) == [6]


def test_ignore_checked_points_other_targets_and_element_clicks():
    for guard in (b"note.scrollIntoView();", b"if (!note.contains(document.elementFromPoint(x, y))) throw Error();"):
        assert unchecked_clicks(SKIN.replace(b"  const", guard + b"  const"), {2}) == []
    assert unchecked_clicks(SKIN.replace(b"notePoint.y", b"other.y"), {6}) == []
    assert unchecked_clicks(SKIN.replace(b"page.mouse.click", b"page.click"), {6}) == []


def test_diff_limits_warnings_to_changed_browser_test_lines():
    diff = """diff --git a/scripts/browser-a.mjs b/scripts/browser-a.mjs
+++ b/scripts/browser-a.mjs
@@ -2 +2 @@
@@ -4,0 +5,2 @@
@@ -17,2 +19,0 @@
diff --git a/scripts/other.mjs b/scripts/other.mjs
+++ b/scripts/other.mjs
@@ -0,0 +1,3 @@
"""
    assert changed_lines(diff) == {"scripts/browser-a.mjs": {2, 5, 6, 19}}
