// The text of a note being edited as one string, and where each of its characters is in the page.
// The editor keeps each line in an element of its own, a child of the note's content (the first
// line can be text straight in the content); lines are joined by a line break here, so brackets
// at the end of one line and the start of the next are not read as one run.

const LINE_BREAK = '\n';
const INLINE = 'inline';

function childOfContent(content, node) {
    let line = node;
    while (line.parentNode !== content) line = line.parentNode;
    return line;
}

function isLineOfItsOwn(node) {
    return node instanceof HTMLElement && window.getComputedStyle(node).display !== INLINE;
}

/** Reads `content` now: a later change to the note needs another reading. */
export function readEditorText(content) {
    if (!(content instanceof HTMLElement)) throw new Error('readEditorText requires the content of a note');
    const pieces = [];
    let text = '';
    let line = null;
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (node instanceof HTMLBRElement) text += LINE_BREAK;
        if (!(node instanceof Text)) continue;
        const nextLine = childOfContent(content, node);
        const isNewLine = line !== null && nextLine !== line && [line, nextLine].some(isLineOfItsOwn);
        if (isNewLine && !text.endsWith(LINE_BREAK)) text += LINE_BREAK;
        line = nextLine;
        pieces.push({ node, start: text.length, end: text.length + node.data.length });
        text += node.data;
    }

    // Where a caret (a node and an offset in it) is in the text.
    function offsetOf(node, offset) {
        const own = pieces.find((piece) => piece.node === node);
        if (own !== undefined) return own.start + offset;
        const caret = document.createRange();
        caret.setStart(node, offset);
        const following = pieces.filter((piece) => caret.comparePoint(piece.node, 0) >= 0);
        if (following.length === 0) return text.length;
        return following[0].start;
    }

    // The page's range over the text from `start` to `end`, both in some piece of text.
    function rangeOf(start, end) {
        const first = pieces.find((piece) => piece.start <= start && start <= piece.end);
        const last = pieces.find((piece) => piece.start <= end && end <= piece.end);
        if (first === undefined || last === undefined) throw new Error('No text of the note at these offsets');
        const range = document.createRange();
        range.setStart(first.node, start - first.start);
        range.setEnd(last.node, end - last.start);
        return range;
    }

    return Object.freeze({ text, offsetOf, rangeOf });
}
