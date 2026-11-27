import assert from 'node:assert/strict';
import test from 'node:test';

import {
    LINK_DROP, carriesLinkList, decideLinkDrop, linkDropEffect, linksInUriList, takesLinkDrag,
} from '../../app/static/js/modules/mode-manager/services/link-drop-policy-service.js';

// A link dragged from a browser (docs/ui/paste-sanitization.md, "A link dropped from a browser").

test('a dropped link list gives its web addresses, in order, each once', () => {
    assert.deepEqual(linksInUriList('https://example.com/a'), ['https://example.com/a']);
    assert.deepEqual(
        linksInUriList('# dragged tabs\r\nhttps://example.com/a\r\nhttp://example.org/b\r\n\r\nhttps://example.com/a\r\n'),
        ['https://example.com/a', 'http://example.org/b'],
    );
    assert.deepEqual(linksInUriList(''), []);
});

test('only web addresses become notes', () => {
    for (const address of [
        'javascript:alert(1)', 'file:///Users/someone/notes.txt', 'data:text/html,<p>x</p>',
        'mailto:someone@example.com', 'about:blank', 'not an address', 'ftp://example.com/file',
    ]) {
        assert.deepEqual(linksInUriList(address), [], address);
    }
    assert.deepEqual(linksInUriList('javascript:alert(1)\nhttps://example.com/kept'), ['https://example.com/kept']);
});

test('a dropped link loses its tracking parameters, as a pasted one does', () => {
    assert.deepEqual(
        linksInUriList('https://example.com/article?id=7&utm_source=newsletter&utm_medium=email'),
        ['https://example.com/article?id=7'],
    );
});

test('a drag says before the drop only whether it carries a link list', () => {
    assert.equal(carriesLinkList(['text/uri-list', 'text/plain', 'text/html']), true);
    assert.equal(carriesLinkList(['text/plain']), false);
    assert.equal(carriesLinkList([]), false);
    assert.throws(() => carriesLinkList(undefined));
});

const TAKEN = { hasLinkList: true, hasFiles: false, startedInThisPage: false, isOnTextField: false, hasOpenDialog: false };
const NOT_TAKEN = [
    [{ hasLinkList: false }, 'no link list (dragged text): left to the browser'],
    [{ hasFiles: true }, 'a drag that also carries files stays a file drop'],
    [{ startedInThisPage: true }, 'a link dragged from MetaList itself: no note'],
    [{ isOnTextField: true }, 'over the search box or a tag bar: the browser puts the address there'],
    [{ hasOpenDialog: true }, 'while a dialog is open'],
];

test('MetaList takes a link dragged from outside onto the notes or the folders', () => {
    assert.equal(takesLinkDrag(TAKEN), true);
});

for (const [change, name] of NOT_TAKEN) {
    test(`link drag not taken: ${name}`, () => {
        assert.equal(takesLinkDrag({ ...TAKEN, ...change }), false);
    });
}

const CASES = [
    // linkCount, hasEditingTarget -> what happens
    [1, false, LINK_DROP.NEW_NOTES, 'a link with no note edited: a new note'],
    [3, false, LINK_DROP.NEW_NOTES, 'several links: new notes'],
    [1, true, LINK_DROP.INTO_EDITED_NOTE, 'a link while a note is edited: into it'],
    [2, true, LINK_DROP.INTO_EDITED_NOTE, 'several links while a note is edited: into it'],
    [0, false, LINK_DROP.NOTHING, 'no web address: left to the browser'],
    [0, true, LINK_DROP.NOTHING, 'no web address while editing: left to the browser'],
];

for (const [linkCount, hasEditingTarget, expected, name] of CASES) {
    test(`link drop: ${name}`, () => {
        assert.equal(decideLinkDrop({ linkCount, hasEditingTarget }), expected);
    });
}

test('link drop facts must be given', () => {
    assert.throws(() => decideLinkDrop({ linkCount: 1 }));
    assert.throws(() => decideLinkDrop({ linkCount: -1, hasEditingTarget: false }));
    assert.throws(() => takesLinkDrag({ hasLinkList: true }));
});

test('the drop effect is one the drag\'s source allows', () => {
    for (const allowed of ['copy', 'copyLink', 'copyMove', 'all', 'uninitialized', 'none', 'move']) {
        assert.equal(linkDropEffect(allowed), 'copy', allowed);
    }
    for (const allowed of ['link', 'linkMove']) {
        assert.equal(linkDropEffect(allowed), 'link', allowed);
    }
});
