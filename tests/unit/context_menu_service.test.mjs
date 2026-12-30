import assert from 'node:assert/strict';
import test from 'node:test';

import {
    hideContextMenu,
    showContextMenu,
} from '../../app/static/js/modules/context-menu/context-menu-service.js';

test('context menus without close callbacks support repeated open and dismissal lifecycles', async () => {
    const { hideContextMenu, showContextMenu } = await import('../../app/static/js/modules/context-menu/context-menu-service.js?null-close');
    const dom = installFakeDom();
    try {
        for (let count = 0; count < 2; count += 1) {
            showContextMenu({ items: [{ id: 'clear', label: 'Remove Formatting', enabled: true, onSelect() {} }], position: {x: 20, y: 20}, onClose: null });
            hideContextMenu();
            hideContextMenu();
        }
    } finally {
        hideContextMenu();
        dom.restore();
    }
});


class FakeClassList {
    constructor() {
        this.values = new Set();
    }

    add(...classNames) {
        classNames.forEach((className) => this.values.add(className));
    }

    remove(...classNames) {
        classNames.forEach((className) => this.values.delete(className));
    }

    contains(className) {
        return this.values.has(className);
    }
}


const ROW_HEIGHT = 40;

class FakeChildren extends Array {
    // What .map() and .splice() answer is a plain array, as Array.from(element.children) is.
    static get [Symbol.species]() {
        return Array;
    }

    item(index) {
        return index < this.length ? this[index] : null;
    }
}


class FakeElement {
    constructor(tagName, ownerDocument) {
        this.tagName = tagName.toUpperCase();
        this.ownerDocument = ownerDocument;
        this.id = '';
        this.classList = new FakeClassList();
        this._className = '';
        this.style = {};
        this.dataset = {};
        this.children = new FakeChildren();
        this.parentElement = null;
        this.attributes = new Map();
        this.listeners = new Map();
        this.disabled = false;
        this.focusCount = 0;
        this.textContent = '';
    }

    set className(value) {
        this._className = value;
        this.classList = new FakeClassList();
        value.split(/\s+/).filter(Boolean).forEach((className) => this.classList.add(className));
    }

    get className() {
        return this._className;
    }

    set innerHTML(value) {
        assert.equal(value, '');
        this.children = new FakeChildren();
    }

    appendChild(child) {
        return this.insertBefore(child, null);
    }

    insertBefore(child, next) {
        child.remove();
        child.parentElement = this;
        if (next === null) this.children.push(child);
        else this.children.splice(this.children.indexOf(next), 0, child);
        return child;
    }

    remove() {
        if (this.parentElement === null) return;
        const siblings = this.parentElement.children;
        if (siblings.includes(this)) siblings.splice(siblings.indexOf(this), 1);
        this.parentElement = null;
    }

    setAttribute(name, value) {
        this.attributes.set(name, value);
    }

    addEventListener(type, listener) {
        this.listeners.set(type, listener);
    }

    dispatch(type) {
        const listener = this.listeners.get(type);
        assert.equal(typeof listener, 'function');
        listener({ target: this });
    }

    contains(candidate) {
        if (candidate === this) {
            return true;
        }
        return this.children.some((child) => child.contains(candidate));
    }

    querySelector(selector) {
        assert.equal(selector, '.context-menu-item:not(:disabled)');
        return this.children.find((child) => (
            child.classList.contains('context-menu-item') && !child.disabled
        )) ?? null;
    }

    getBoundingClientRect() {
        if (this.classList.contains('context-menu-item')) {
            return { left: 100, right: 300, top: 100, width: 200, height: 32 };
        }
        return { left: 100, right: 300, top: 100, width: 200, height: this.children.length * ROW_HEIGHT };
    }

    focus() {
        this.focusCount += 1;
        this.ownerDocument.activeElement = this;
    }
}


class FakeButtonElement extends FakeElement {
    constructor(ownerDocument) {
        super('button', ownerDocument);
        this.type = 'button';
    }
}


function installFakeDom() {
    const originalDocument = globalThis.document;
    const originalWindow = globalThis.window;
    const originalElement = globalThis.Element;
    const originalHtmlButtonElement = globalThis.HTMLButtonElement;

    const fakeDocument = {
        activeElement: null,
        listeners: new Map(),
        addEventListener(type, listener) {
            this.listeners.set(type, listener);
        },
        createElement(tagName) {
            if (tagName === 'button') {
                return new FakeButtonElement(this);
            }
            return new FakeElement(tagName, this);
        },
        createElementNS(_namespace, tagName) {
            return new FakeElement(tagName, this);
        },
        // The page says whether its vault takes changes (deployment-profile.js); these menus are a vault's that does.
        getElementById(id) {
            assert.equal(id, 'deployment-profile');
            return { dataset: { vaultAccess: 'full' } };
        },
    };
    fakeDocument.body = new FakeElement('body', fakeDocument);

    globalThis.document = fakeDocument;
    globalThis.window = {
        innerWidth: 1200,
        innerHeight: 800,
        addEventListener() {},
    };
    globalThis.Element = FakeElement;
    globalThis.HTMLButtonElement = FakeButtonElement;

    return {
        fakeDocument,
        restore() {
            globalThis.document = originalDocument;
            globalThis.window = originalWindow;
            globalThis.Element = originalElement;
            globalThis.HTMLButtonElement = originalHtmlButtonElement;
        },
    };
}


test('context menu renders submenu actions and a non-interactive info footer', () => {
    const dom = installFakeDom();
    try {
        showContextMenu({
            items: [{
                id: 'add-style',
                label: 'Add Style',
                enabled: true,
                submenu: [{
                    id: 'add-style-highlighter',
                    label: 'Highlighter',
                    enabled: true,
                    onSelect() {},
                }],
            }],
            position: { x: 100, y: 100 },
        });

        const rootMenu = dom.fakeDocument.body.children.find(
            (element) => element.id === 'context-menu',
        );
        assert.ok(rootMenu);
        assert.equal(rootMenu.children.length, 1);

        rootMenu.children[0].dispatch('mouseenter');

        const submenu = dom.fakeDocument.body.children.find(
            (element) => element.id === 'context-submenu',
        );
        assert.ok(submenu);
        assert.equal(submenu.style.display, 'block');
        assert.equal(submenu.children.length, 1);
        assert.equal(submenu.children[0].focusCount, 0);
        assert.equal(dom.fakeDocument.activeElement, null);

        rootMenu.children[0].dispatch('focus');

        assert.equal(submenu.children.length, 1);
        assert.equal(submenu.children[0].focusCount, 1);
        assert.equal(dom.fakeDocument.activeElement, submenu.children[0]);

        hideContextMenu();
        showContextMenu({
            items: [
                {
                    id: 'copy-note',
                    label: 'Copy Note',
                    enabled: true,
                    onSelect() {},
                },
                {
                    id: 'note-timestamps',
                    kind: 'info',
                    label: 'Note timestamps',
                    rows: [
                        { label: 'Created', value: 'Aug 17, 2026, 11:00 AM' },
                        { label: 'Updated', value: 'Aug 17, 2026, 12:45 PM' },
                    ],
                },
            ],
            position: { x: 100, y: 100 },
        });

        assert.equal(rootMenu.children.length, 2);
        const footer = rootMenu.children[1];
        assert.equal(footer.tagName, 'DIV');
        assert.equal(footer.classList.contains('context-menu-info'), true);
        assert.equal(footer.attributes.get('role'), 'group');
        assert.equal(footer.attributes.get('aria-label'), 'Note timestamps');
        assert.equal(footer.children.length, 2);
        assert.deepEqual(
            footer.children.map((row) => row.children.map((cell) => cell.textContent)),
            [
                ['Created', 'Aug 17, 2026, 11:00 AM'],
                ['Updated', 'Aug 17, 2026, 12:45 PM'],
            ],
        );
    } finally {
        hideContextMenu();
        dom.restore();
    }
});

test('context menu renders a non-interactive explanation above its actions', async () => {
    // Its own module instance, so the menu element is created in this test's page.
    const { hideContextMenu, showContextMenu } = await import('../../app/static/js/modules/context-menu/context-menu-service.js?explanation');
    const dom = installFakeDom();
    try {
        showContextMenu({
            items: [
                {
                    kind: 'explanation',
                    id: 'tag-suggestion-reasons',
                    label: 'Why suggested',
                    lines: ['Named in this note: "project alpha"', "You've tagged 12 notes with it"],
                },
                { id: 'edit-tag-relationships', label: 'Edit Tag Relationships', enabled: true, separated: true, onSelect() {} },
            ],
            position: { x: 100, y: 100 },
        });

        const rootMenu = dom.fakeDocument.body.children.find((element) => element.id === 'context-menu');
        assert.equal(rootMenu.children.length, 2);
        const explanation = rootMenu.children[0];
        assert.equal(explanation.tagName, 'DIV');
        assert.equal(explanation.classList.contains('context-menu-explanation'), true);
        assert.equal(explanation.attributes.get('role'), 'group');
        assert.equal(explanation.attributes.get('aria-label'), 'Why suggested');
        assert.deepEqual(explanation.children.map((line) => line.textContent), [
            'Why suggested', 'Named in this note: "project alpha"', "You've tagged 12 notes with it",
        ]);
        assert.equal(rootMenu.children[1].tagName, 'BUTTON');

        hideContextMenu();
        assert.throws(() => showContextMenu({
            items: [{ kind: 'explanation', id: 'why', label: 'Why suggested', lines: [], enabled: true }],
            position: { x: 100, y: 100 },
        }), /missing lines/);
    } finally {
        hideContextMenu();
        dom.restore();
    }
});

// --- What the server answers after a menu has opened -----------------------------------------------

async function openedMenu(name, body) {
    // Its own module instance, so the menu element is created in this test's page.
    const service = await import(`../../app/static/js/modules/context-menu/context-menu-service.js?${name}`);
    const dom = installFakeDom();
    const find = (id) => dom.fakeDocument.body.children.find((element) => element.id === id);
    try {
        await body({ ...service, dom, root: () => find('context-menu'), submenu: () => find('context-submenu') });
    } finally {
        service.hideContextMenu();
        dom.restore();
    }
}

function action(id, onSelect) {
    return { id, label: id, enabled: true, onSelect };
}

function labels(menu) {
    return menu.children.map((row) => row.children.find((part) => part.classList.contains('context-menu-item-label')).textContent);
}

test('rows that stay are the same elements, and each does what the newer items say', async () => {
    await openedMenu('update', async ({ showContextMenu, updateContextMenu, root }) => {
        const chosen = [];
        const menu = showContextMenu({
            items: [action('copy', () => chosen.push('copy')), action('delete', () => chosen.push('delete'))],
            position: { x: 100, y: 100 }, onClose: null,
        });
        const [copy, remove] = root().children;
        updateContextMenu(menu, [
            action('copy', () => chosen.push('copy')), action('suggest', () => chosen.push('suggest')),
            action('delete', () => chosen.push('delete')),
        ]);
        assert.deepEqual(labels(root()), ['copy', 'suggest', 'delete']);
        assert.equal(root().children[0], copy);
        assert.equal(root().children[2], remove, 'a press on Delete under way when the row came is not lost');

        remove.closest = () => remove;
        root().listeners.get('click')({ target: remove, preventDefault() {}, stopPropagation() {}, detail: 1 });
        assert.deepEqual(chosen, ['delete'], 'the row moved down one still does its own thing');
    });
});

test('what the server says about a menu that has closed, or been replaced, changes nothing', async () => {
    await openedMenu('closed', async ({ showContextMenu, updateContextMenu, closeContextMenu, hideContextMenu, isContextMenuOpen, root }) => {
        const first = showContextMenu({ items: [action('first', () => {})], position: { x: 1, y: 1 }, onClose: null });
        hideContextMenu();
        updateContextMenu(first, [action('late', () => {})]);
        assert.equal(isContextMenuOpen(), false);

        const second = showContextMenu({ items: [action('second', () => {})], position: { x: 1, y: 1 }, onClose: null });
        updateContextMenu(first, [action('late', () => {})]);
        closeContextMenu(first);
        assert.deepEqual(labels(root()), ['second']);
        closeContextMenu(second);
        assert.equal(isContextMenuOpen(), false);
    });
});

test('a submenu whose rows are still coming opens when they arrive, if its row is the one pointed at', async () => {
    await openedMenu('pending', async ({ showContextMenu, updateContextMenu, SUBMENU_ON_ITS_WAY, root, submenu }) => {
        const files = (rows) => ({ id: 'files', label: 'files', enabled: true, submenu: rows });
        const rows = [action('images', () => {})];
        const open = () => showContextMenu({
            items: [files(SUBMENU_ON_ITS_WAY), action('other', () => {})], position: { x: 100, y: 100 }, onClose: null,
        });

        const pointedAt = open();
        root().children[0].dispatch('mouseenter');
        assert.equal(submenu(), undefined, 'nothing half-filled shows');
        assert.equal(root().children[0].classList.contains('is-submenu-open'), true);
        updateContextMenu(pointedAt, [files(rows), action('other', () => {})]);
        assert.deepEqual(labels(submenu()), ['images']);
        assert.equal(submenu().children[0].focusCount, 0, 'the pointer opened it: focus stays where it was');

        const movedOn = open();
        root().children[0].dispatch('mouseenter');
        root().children[1].dispatch('mouseenter');
        updateContextMenu(movedOn, [files(rows), action('other', () => {})]);
        assert.equal(submenu().style.display, 'none', 'the pointer has gone on: it does not open');
        root().children[0].dispatch('mouseenter');
        assert.equal(submenu().style.display, 'block', 'and opens as any submenu when pointed at again');
    });
});

test('with room kept for a row, a menu at the bottom of the window opens where the whole menu fits', async () => {
    await openedMenu('room', async ({ showContextMenu, updateContextMenu, root }) => {
        const items = [action('copy', () => {}), action('delete', () => {})];
        const larger = [action('copy', () => {}), action('suggest', () => {}), action('delete', () => {})];
        const menu = showContextMenu({ items, roomFor: larger, position: { x: 100, y: 780 }, onClose: null });
        assert.deepEqual(labels(root()), ['copy', 'delete']);
        const top = root().style.top;
        assert.equal(Number.parseFloat(top) + 3 * ROW_HEIGHT <= window.innerHeight, true);
        updateContextMenu(menu, larger);
        assert.equal(root().style.top, top, 'no row above the new one moves');
    });
});

test('a menu that grows past the bottom of the window moves up only as far as it must', async () => {
    await openedMenu('grows', async ({ showContextMenu, updateContextMenu, root }) => {
        const edit = action('edit', () => {});
        const high = showContextMenu({ items: [edit], position: { x: 100, y: 100 }, onClose: null });
        const about = { kind: 'explanation', id: 'about', label: 'About', lines: ['One note'] };
        updateContextMenu(high, [edit, about]);
        assert.equal(root().style.top, '100px', 'with room below, it stays');

        const low = showContextMenu({ items: [edit], position: { x: 100, y: 750 }, onClose: null });
        const topAlone = Number.parseFloat(root().style.top);
        updateContextMenu(low, [edit, about]);
        const lowestTop = Number.parseFloat(root().style.top);
        assert.equal(lowestTop < topAlone, true);
        assert.equal(topAlone - lowestTop <= ROW_HEIGHT, true, 'by no more than what was added');
    });
});
