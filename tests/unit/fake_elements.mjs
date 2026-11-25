// Stand-in page elements for tests that run a handler without a browser: enough of an element
// to answer closest(), matches(), contains(), classList.contains(), dataset and getAttribute().
// Selectors: lists of tag, #id, .class and [attribute] or [attribute="value"] parts, with
// descendants ("a b"). Anything else throws, so a test never passes on a selector it misread.

const COMPOUND = /^([a-zA-Z][\w-]*)?((?:#[\w-]+|\.[\w-]+|\[[\w-]+(?:="[^"]*")?\])*)$/;
const COMPOUND_PART = /#[\w-]+|\.[\w-]+|\[[\w-]+(?:="[^"]*")?\]/g;

function matchesCompound(element, compound) {
    const parsed = COMPOUND.exec(compound);
    if (parsed === null || compound === '') {
        throw new Error(`fake_elements cannot read the selector "${compound}"`);
    }
    const [, tag, rest] = parsed;
    if (tag !== undefined && tag.toLowerCase() !== element.tagName.toLowerCase()) {
        return false;
    }
    return (rest.match(COMPOUND_PART) ?? []).every((part) => {
        if (part.startsWith('#')) {
            return element.id === part.slice(1);
        }
        if (part.startsWith('.')) {
            return element.classList.contains(part.slice(1));
        }
        const [name, quoted] = part.slice(1, -1).split('=');
        if (quoted === undefined) {
            return element.hasAttribute(name);
        }
        return element.getAttribute(name) === quoted.slice(1, -1);
    });
}

function matchesSelector(element, selector) {
    const compounds = selector.trim().split(/\s+/);
    if (!matchesCompound(element, compounds[compounds.length - 1])) {
        return false;
    }
    let ancestor = element.parentElement;
    for (const compound of compounds.slice(0, -1).reverse()) {
        while (ancestor !== null && !matchesCompound(ancestor, compound)) {
            ancestor = ancestor.parentElement;
        }
        if (ancestor === null) {
            return false;
        }
        ancestor = ancestor.parentElement;
    }
    return true;
}

export class FakeElement {
    constructor({ tag, id, classes, attributes, parent }) {
        this.tagName = tag.toUpperCase();
        this.id = id;
        this.parentElement = parent;
        this.nodeType = 1;
        this.attributes = { ...attributes };
        const classNames = [...classes];
        this.classList = { contains: (name) => classNames.includes(name) };
        this.dataset = {};
        for (const [name, value] of Object.entries(attributes)) {
            if (name.startsWith('data-')) {
                const key = name.slice('data-'.length).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
                this.dataset[key] = value;
            }
        }
    }

    hasAttribute(name) {
        return Object.hasOwn(this.attributes, name);
    }

    getAttribute(name) {
        if (!this.hasAttribute(name)) {
            return null;
        }
        return this.attributes[name];
    }

    matches(selectorList) {
        return selectorList.split(',').some((selector) => matchesSelector(this, selector));
    }

    closest(selectorList) {
        let element = this;
        while (element !== null) {
            if (element.matches(selectorList)) {
                return element;
            }
            element = element.parentElement;
        }
        return null;
    }

    contains(other) {
        let element = other;
        while (element !== null && element !== undefined) {
            if (element === this) {
                return true;
            }
            element = element.parentElement;
        }
        return false;
    }
}

/**
 * An element written as its selector ("div#untagged-view-indicator.chip"), inside `parent`
 * (null for none), with `attributes`.
 */
export function element(selector, parent, attributes) {
    const parsed = COMPOUND.exec(selector);
    if (parsed === null) {
        throw new Error(`fake_elements cannot build "${selector}"`);
    }
    const [, tag, rest] = parsed;
    const parts = rest.match(COMPOUND_PART) ?? [];
    const ids = parts.filter((part) => part.startsWith('#')).map((part) => part.slice(1));
    let id = '';
    if (ids.length > 0) [id] = ids;
    let tagName = 'div';
    if (tag !== undefined) tagName = tag;
    return new FakeElement({
        tag: tagName,
        id,
        classes: parts.filter((part) => part.startsWith('.')).map((part) => part.slice(1)),
        attributes,
        parent,
    });
}

/** A click or press on `target` that records what was done to it. */
export function pressOn(target) {
    const press = {
        target,
        done: [],
        preventDefault() { press.done.push('preventDefault'); },
        stopPropagation() { press.done.push('stopPropagation'); },
    };
    return press;
}
