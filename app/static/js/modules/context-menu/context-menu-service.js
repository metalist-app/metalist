import { parseDecimalInteger } from '../decimal-integer.js';
import { ApplicationState } from '../application-state.js';
import { isVaultReadOnly } from '../deployment-profile.js';
import { menuItemsOfReadOnlyVault } from './read-only-items.js';
const MENU_PADDING_PX = 8;
// Moving the pointer this far outside the menu (and its open submenu) closes it,
// like the tab overlay: far enough that small movements near the edge do not.
const POINTER_DISMISS_BUFFER_PX = 28;
// The .context-menu padding in main.css: a submenu sits this much above the
// item that opens it, so its first item lines up with that item.
const SUBMENU_PADDING_TOP_PX = 6;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
// Icons that are a character rather than a line drawing: the robot marks AI
// tag proposals on notes (🤖 N), so AI tagging items use the same one.
const CONTEXT_MENU_CHARACTER_ICONS = {
    robot: '🤖',
};
// Icons drawn on the top bar's 40 by 30 grid, not the menu's 24 by 24.
const WIDE_ICONS = new Set(['tabs']);
const CONTEXT_MENU_ICONS = {
    undo: ['M9 14 4 9l5-5', 'M4 9h11a5 5 0 0 1 0 10h-3'],
    redo: ['M15 14l5-5-5-5', 'M20 9H9a5 5 0 0 0 0 10h3'],
    view: ['M4 5h16l-6 8v6l-4-2v-4z'],
    outline: ['M4 6h2', 'M10 6h10', 'M8 12h2', 'M14 12h6', 'M8 18h2', 'M14 18h6'],
    arrow_up: ['M12 19V5', 'M6 11l6-6 6 6'],
    arrow_down: ['M12 5v14', 'M6 13l6 6 6-6'],
    arrow_bottom: ['M12 4v15', 'M6 13l6 6 6-6', 'M5 20h14'],
    indent: ['M4 6h16', 'M11 12h9', 'M11 18h9', 'M4 10l4 3-4 3'],
    outdent: ['M4 6h16', 'M11 12h9', 'M11 18h9', 'M8 10l-4 3 4 3'],
    show: ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z', 'M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0'],
    theme: ['M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0', 'M12 3v18', 'M12 3a9 9 0 0 1 0 18z'],
    reminder: ['M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z', 'M10 20a2 2 0 0 0 4 0'],
    namespace: ['M12 3 3 8l9 5 9-5z', 'M3 13l9 5 9-5'],
    log_out: ['M15 4h4v16h-4', 'M10 8l-4 4 4 4', 'M6 12h10'],
    print: ['M7 9V3h10v6', 'M7 18H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2', 'M7 14h10v7H7z'],
    diagram: [
        'M3 4h8v6H3z',
        'M14.5 17.5a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0',
        'M11 7h4a3 3 0 0 1 3 3v4',
        'M16 12l2 2 2-2',
    ],
    add_top: [
        'M5 4h14',
        'M12 8v12',
        'M6 14h12',
    ],
    floating_window: [
        'M4 4h12v4',
        'M4 4v12h4',
        'M9 9h11v11H9z',
        'M9 12h11',
    ],
    fullscreen: [
        'M9 4H4v5',
        'M15 4h5v5',
        'M4 15v5h5',
        'M20 15v5h-5',
    ],
    expand_all: [
        'M7 8l5-5 5 5',
        'M7 16l5 5 5-5',
        'M4 12h16',
    ],
    collapse_all: [
        'M7 3l5 5 5-5',
        'M7 21l5-5 5 5',
        'M4 12h16',
    ],
    tabs: [
        // Search contexts: two cards and a magnifier, as the top bar draws them (the
        // maintainer, 2026-11-02), the parts the front card and the lens hide left out so
        // the icon works on both normal and hovered menu surfaces.
        'M11 8V5.5A2.5 2.5 0 0 1 13.5 3h16A2.5 2.5 0 0 1 32 5.5v10.2',
        'M22.5 23H7.5A2.5 2.5 0 0 1 5 20.5v-10A2.5 2.5 0 0 1 7.5 8h16a2.5 2.5 0 0 1 2.5 2.5v2.6',
        'M33 19a6 6 0 1 1-12 0a6 6 0 1 1 12 0z',
        'M31.5 23.5l4 4',
    ],
    // A warning: a triangle with an exclamation mark (Report a Problem…, the maintainer 2026-11-12).
    warning: ['M12 4 2.5 20h19z', 'M12 10v4', 'M12 17h.01'],
    // One folder (virtual folders, an experiment).
    folder: [
        'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
    ],
    sort: [
        'M4 6h16',
        'M4 12h11',
        'M4 18h6',
    ],
    // Two arrows, up and down: the order turned around.
    reverse_order: ['M8 20V4', 'M4 8l4-4 4 4', 'M16 4v16', 'M12 16l4 4 4-4'],
    manual_order: [
        'M9 5h11',
        'M9 12h11',
        'M9 19h11',
        'M4 4v16',
        'M2 6l2-2 2 2',
        'M2 18l2 2 2-2',
    ],
    calendar: [
        'M4 5h16v15H4z',
        'M8 3v4',
        'M16 3v4',
        'M4 10h16',
        'M8 14h2',
        'M14 14h2',
    ],
    // A calendar with a span of days marked.
    date_range: [
        'M4 5h16v15H4z',
        'M8 3v4',
        'M16 3v4',
        'M4 10h16',
        'M7 15h10',
        'M7 13v4',
        'M17 13v4',
    ],
    // A paperclip: attached files.
    lock: ['M5 11h14v10H5z', 'M8 11V7a4 4 0 0 1 8 0v4'],
    rename: ['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4'],
    attachment: ['M20 11.5 12 19.5a5 5 0 0 1-7-7L13.5 4a3.5 3.5 0 0 1 5 5L10 17.5a2 2 0 0 1-3-3L14.5 7'],
    clock: [
        'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',
        'M12 7v5l3 2',
    ],
    alphabetical: [
        'M3 11l3-8 3 8',
        'M4 8h4',
        'M3 15h6l-6 6h6',
        'M17 4v16',
        'M14 17l3 3 3-3',
    ],
    volume: [
        'M4 5h16v3H4z',
        'M4 11h12v3H4z',
        'M4 17h8v3H4z',
    ],
    add_child: [
        'M6 4h8',
        'M10 8V2',
        'M6 18h12',
        'M12 14v8',
        'M4 10v4c0 2.2 1.8 4 4 4h4',
    ],
    add_sibling: [
        'M12 4v8',
        'M8 8h8',
        'M5 18h14',
    ],
    arrow_top: [
        'M12 20V5',
        'M6 11l6-6 6 6',
        'M5 4h14',
    ],
    copy: [
        'M8 8h10v12H8z',
        'M6 16H4V4h10v2',
    ],
    chat: [
        'M4 5h16v11H9l-5 4z',
    ],
    clear_formatting: [
        'M5 15 14 6l5 5-9 9H5z',
        'M12 18h8',
    ],
    download: [
        'M12 4v10',
        'M7 10l5 5 5-5',
        'M5 20h14',
    ],
    // The reference icon notes use (main.css --note-reference-icon): a page with an
    // arrow coming into it.
    note_reference: [
        'M14 3H7a2 2 0 0 0-2 2v6',
        'M14 3v4a1 1 0 0 0 1 1h4',
        'M19 8v11a2 2 0 0 1-2 2h-6',
        'M4 21v-3a3 3 0 0 1 3-3h5',
        'M10 12l3 3-3 3',
    ],
    external: [
        'M14 4h6v6',
        'M10 14 20 4',
        'M18 13v7H4V6h7',
    ],
    image: [
        'M4 6h16v12H4z',
        'M8 10h.01',
        'M4 16l4-4 3 3 3-4 6 5',
    ],
    // A paintbrush: Add Style.
    style: [
        'M20.5 3.5 12.5 11.5',
        'M10 10.5l3.5 3.5',
        'M10.5 13.5c-2-1.6-4.6-.6-5 1.8-.3 1.8-.9 3.3-2.5 4.7 3 .6 6.2-.1 7.6-2 1-1.4 1.1-3.2-.1-4.5z',
    ],
    // A sigma: Insert ▸ LaTeX.
    latex: [
        'M18 5H6l6 7-6 7h12',
    ],
    link: [
        'M9 12a3 3 0 0 1 3-3h3',
        'M15 12a3 3 0 0 1-3 3H9',
        'M8 8H7a4 4 0 0 0 0 8h1',
        'M16 8h1a4 4 0 0 1 0 8h-1',
    ],
    link_child: [
        'M9 8h4a3 3 0 0 1 0 6H9',
        'M8 11h6',
        'M6 4v10c0 2.2 1.8 4 4 4h4',
        'M14 16l2 2-2 2',
    ],
    paste: [
        'M8 5h8',
        'M9 3h6v4H9z',
        'M6 6h12v14H6z',
    ],
    paste_child: [
        'M8 5h8',
        'M9 3h6v4H9z',
        'M6 6h12v9H6z',
        'M10 19h8',
        'M14 15v8',
    ],
    // Two arrows the opposite way: Replace Text, one word for another.
    replace: [
        'M4 8h15',
        'M15 4l4 4-4 4',
        'M20 16H5',
        'M9 12l-4 4 4 4',
    ],
    tag: [
        'M4 4h7l9 9-7 7-9-9z',
        'M8 8h.01',
    ],
    trash: [
        'M5 7h14',
        'M9 7V4h6v3',
        'M8 10v9',
        'M12 10v9',
        'M16 10v9',
    ],
    zoom: [
        'M10 17a7 7 0 1 1 0-14 7 7 0 0 1 0 14z',
        'M15 15l5 5',
        'M10 7v6',
        'M7 10h6',
    ],
    zoom_in: [
        'M10 17a7 7 0 1 1 0-14 7 7 0 0 1 0 14z',
        'M15 15l5 5',
        'M10 7v6',
        'M7 10h6',
    ],
    zoom_out: [
        'M10 17a7 7 0 1 1 0-14 7 7 0 0 1 0 14z',
        'M15 15l5 5',
        'M7 10h6',
    ],
    restart_alt: [
        'M5 9V4h5',
        'M5.8 8.7A7 7 0 1 1 5 15',
    ],
};

export function isContextMenuIconSupported(iconName) {
    if (typeof iconName !== 'string' || iconName.length === 0) {
        return false;
    }
    if (Object.prototype.hasOwnProperty.call(CONTEXT_MENU_CHARACTER_ICONS, iconName)) {
        return true;
    }
    return Object.prototype.hasOwnProperty.call(CONTEXT_MENU_ICONS, iconName);
}

const moduleState = ApplicationState.createFields('context-menu-service', {
    menuElement: null,
    submenuElement: null,
    activeMenu: null,
    menuCount: 0,
    activeSubmenuItems: [],
    activeSubmenuParent: null,
    initialized: false,
});

/** Which menu showContextMenu opened when it opened none. */
export const NO_CONTEXT_MENU = 0;

/**
 * A submenu whose rows the server has yet to name. Its row shows like any submenu's, and opens
 * once updateContextMenu brings the rows.
 */
export const SUBMENU_ON_ITS_WAY = 'on-its-way';

function opensSubmenu(item) {
    if (item.submenu === SUBMENU_ON_ITS_WAY) return true;
    return Array.isArray(item.submenu);
}


// A click's detail counts the pointer's presses; a button pressed by Enter or Space has none.
const KEYBOARD_CLICK_DETAIL = 0;

// Pressing a menu item keeps focus (the note's caret, the tag bar's) where it
// was: choosing an item does not move what the user was working in.
function keepFocusWhereItWas(event) {
    event.preventDefault();
}

function ensureMenuElement() {
    if (moduleState.menuElement) {
        return moduleState.menuElement;
    }

    const element = document.createElement('div');
    element.id = 'context-menu';
    element.className = 'context-menu';
    element.setAttribute('role', 'menu');
    element.style.display = 'none';
    document.body.appendChild(element);

    element.addEventListener('mousedown', keepFocusWhereItWas);
    element.addEventListener('click', handleMenuClick);
    moduleState.menuElement = element;
    return element;
}

function ensureSubmenuElement() {
    if (moduleState.submenuElement) {
        return moduleState.submenuElement;
    }

    const element = document.createElement('div');
    element.id = 'context-submenu';
    element.className = 'context-menu context-menu-submenu';
    element.setAttribute('role', 'menu');
    element.style.display = 'none';
    document.body.appendChild(element);

    element.addEventListener('mousedown', keepFocusWhereItWas);
    element.addEventListener('click', handleMenuClick);
    moduleState.submenuElement = element;
    return element;
}

// The item a row stands for now: an open menu may have been given newer ones (updateContextMenu).
function menuItemOf(button) {
    const menuLevel = button.dataset.menuLevel;
    if (menuLevel !== 'root' && menuLevel !== 'submenu') {
        throw new Error('Context menu item missing menu level');
    }
    const items = menuLevel === 'submenu' ? moduleState.activeSubmenuItems : moduleState.activeMenu.items;
    const indexAttr = button.dataset.index;
    if (typeof indexAttr !== 'string' || indexAttr.trim() === '') {
        throw new Error('Context menu item missing index');
    }
    const index = parseDecimalInteger(indexAttr);
    if (!Number.isInteger(index) || index < 0 || index >= items.length) {
        throw new Error(`Context menu item index invalid: ${indexAttr}`);
    }

    const item = items[index];
    if (!item) {
        throw new Error('Context menu item missing in active items');
    }
    return item;
}

function handleMenuClick(event) {
    if (!event) {
        throw new Error('handleMenuClick called without event');
    }
    const target = event.target;
    if (!(target instanceof Element)) {
        return;
    }

    const button = target.closest('.context-menu-item');
    if (!button) {
        return;
    }

    const item = menuItemOf(button);
    if (!item.enabled) {
        return;
    }
    if (opensSubmenu(item)) {
        if (button.dataset.menuLevel !== 'root') {
            throw new Error('Nested context submenus are not supported');
        }
        event.preventDefault();
        event.stopPropagation();
        // A click opens the submenu and leaves focus where it was (the tag bar's caret), as
        // hovering does; Enter or Space (a click with no pointer, detail 0) moves into it.
        // Moving focus on a click left typing outside the tag bar after the choice (2026-12-07).
        showSubmenuForButton(button, item.submenu, event.detail === KEYBOARD_CLICK_DETAIL);
        return;
    }
    if (typeof item.onSelect !== 'function') {
        throw new Error('Context menu leaf item missing onSelect handler');
    }

    event.preventDefault();
    event.stopPropagation();
    hideContextMenu();
    item.onSelect();
}

function validateMenuItems(items, depth) {
    if (!Number.isInteger(depth) || depth < 0) {
        throw new Error('validateMenuItems requires non-negative depth');
    }
    if (!Array.isArray(items) || items.length === 0) {
        throw new Error('Context menu requires non-empty items array');
    }

    items.forEach((item, index) => {
        if (!item || typeof item !== 'object') {
            throw new Error(`Context menu item ${index} must be an object`);
        }
        if (typeof item.id !== 'string' || item.id.trim() === '') {
            throw new Error(`Context menu item ${index} missing id`);
        }
        if (typeof item.label !== 'string' || item.label.trim() === '') {
            throw new Error(`Context menu item ${index} missing label`);
        }
        if (item.kind === 'info') {
            if (!Array.isArray(item.rows) || item.rows.length === 0) {
                throw new Error(`Context menu info item ${index} missing rows`);
            }
            item.rows.forEach((row, rowIndex) => {
                if (!row || typeof row !== 'object') {
                    throw new Error(`Context menu info item ${index} row ${rowIndex} must be an object`);
                }
                if (typeof row.label !== 'string' || row.label.trim() === '') {
                    throw new Error(`Context menu info item ${index} row ${rowIndex} missing label`);
                }
                if (typeof row.value !== 'string' || row.value.trim() === '') {
                    throw new Error(`Context menu info item ${index} row ${rowIndex} missing value`);
                }
            });
            if (item.enabled !== undefined || item.onSelect !== undefined || item.submenu !== undefined) {
                throw new Error(`Context menu info item ${index} cannot be interactive`);
            }
            return;
        }
        if (item.kind === 'explanation') {
            if (!Array.isArray(item.lines) || item.lines.length === 0) {
                throw new Error(`Context menu explanation item ${index} missing lines`);
            }
            item.lines.forEach((line, lineIndex) => {
                if (typeof line !== 'string' || line.trim() === '') {
                    throw new Error(`Context menu explanation item ${index} line ${lineIndex} must be text`);
                }
            });
            if (item.enabled !== undefined || item.onSelect !== undefined || item.submenu !== undefined) {
                throw new Error(`Context menu explanation item ${index} cannot be interactive`);
            }
            return;
        }
        if (item.kind !== undefined) {
            throw new Error(`Context menu item ${index} has unknown kind: ${item.kind}`);
        }
        if (typeof item.enabled !== 'boolean') {
            throw new Error(`Context menu item ${index} missing enabled boolean`);
        }
        const hasSubmenu = item.submenu !== undefined;
        if (hasSubmenu) {
            if (depth > 0) {
                throw new Error('Nested context submenus are not supported');
            }
            if (item.onSelect !== undefined) {
                throw new Error(`Context menu submenu item ${index} cannot have onSelect`);
            }
            if (item.submenu !== SUBMENU_ON_ITS_WAY) validateMenuItems(item.submenu, depth + 1);
        } else if (typeof item.onSelect !== 'function') {
            throw new Error(`Context menu item ${index} missing onSelect handler`);
        }
        if (item.separated !== undefined && typeof item.separated !== 'boolean') {
            throw new Error(`Context menu item ${index} separated must be boolean when provided`);
        }
        if (item.icon !== undefined && typeof item.icon !== 'string') {
            throw new Error(`Context menu item ${index} icon must be string when provided`);
        }
        if (item.shortcut !== undefined && (typeof item.shortcut !== 'string' || item.shortcut === '')) {
            throw new Error(`Context menu item ${index} shortcut must be a non-empty string when provided`);
        }
        if (item.checked !== undefined && typeof item.checked !== 'boolean') {
            throw new Error(`Context menu item ${index} checked must be boolean when provided`);
        }
    });
}

function resolvePosition(position, menuRect) {
    if (!position || typeof position !== 'object') {
        throw new Error('resolvePosition requires position object');
    }
    if (!menuRect) {
        throw new Error('resolvePosition requires menuRect');
    }

    const x = position.x;
    const y = position.y;
    if (typeof x !== 'number' || typeof y !== 'number') {
        throw new Error('Context menu position requires numeric x/y');
    }

    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    if (typeof viewportWidth !== 'number' || typeof viewportHeight !== 'number') {
        throw new Error('Viewport dimensions missing');
    }

    let left = x;
    let top = y;

    if (left + menuRect.width + MENU_PADDING_PX > viewportWidth) {
        left = viewportWidth - menuRect.width - MENU_PADDING_PX;
    }
    if (top + menuRect.height + MENU_PADDING_PX > viewportHeight) {
        top = viewportHeight - menuRect.height - MENU_PADDING_PX;
    }

    if (left < MENU_PADDING_PX) {
        left = MENU_PADDING_PX;
    }
    if (top < MENU_PADDING_PX) {
        top = MENU_PADDING_PX;
    }

    return { left, top };
}

function resolveSubmenuPosition(parentRect, submenuRect) {
    if (!parentRect || !submenuRect) {
        throw new Error('resolveSubmenuPosition requires menu rectangles');
    }
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    if (typeof viewportWidth !== 'number' || typeof viewportHeight !== 'number') {
        throw new Error('Viewport dimensions missing');
    }

    let left = parentRect.right - 1;
    if (left + submenuRect.width + MENU_PADDING_PX > viewportWidth) {
        left = parentRect.left - submenuRect.width + 1;
    }
    let top = parentRect.top - SUBMENU_PADDING_TOP_PX;
    if (top + submenuRect.height + MENU_PADDING_PX > viewportHeight) {
        top = viewportHeight - submenuRect.height - MENU_PADDING_PX;
    }
    if (left < MENU_PADDING_PX) {
        left = MENU_PADDING_PX;
    }
    if (top < MENU_PADDING_PX) {
        top = MENU_PADDING_PX;
    }
    return { left, top };
}

function renderMenuItems(menu, items, menuLevel) {
    if (menuLevel !== 'root' && menuLevel !== 'submenu') {
        throw new Error('renderMenuItems requires a valid menu level');
    }
    menu.innerHTML = '';
    items.forEach((item, index) => menu.appendChild(createMenuRow(item, index, menuLevel)));
}

function createMenuRow(item, index, menuLevel) {
    if (item.kind === 'explanation') {
        // Non-interactive text: a heading and short lines (why a tag is suggested).
        const explanation = document.createElement('div');
        explanation.className = 'context-menu-explanation';
        explanation.setAttribute('role', 'group');
        explanation.setAttribute('aria-label', item.label);
        const heading = document.createElement('div');
        heading.className = 'context-menu-explanation-heading';
        heading.textContent = item.label;
        explanation.appendChild(heading);
        item.lines.forEach((text) => {
            const line = document.createElement('div');
            line.className = 'context-menu-explanation-line';
            line.textContent = text;
            explanation.appendChild(line);
        });
        return explanation;
    }
    if (item.kind === 'info') {
        const info = document.createElement('div');
        info.className = 'context-menu-info';
        info.setAttribute('role', 'group');
        info.setAttribute('aria-label', item.label);
        item.rows.forEach((rowData) => {
            const row = document.createElement('div');
            row.className = 'context-menu-info-row';
            const label = document.createElement('span');
            label.className = 'context-menu-info-label';
            label.textContent = rowData.label;
            const value = document.createElement('span');
            value.className = 'context-menu-info-value';
            value.textContent = rowData.value;
            row.appendChild(label);
            row.appendChild(value);
            info.appendChild(row);
        });
        return info;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'context-menu-item';
    button.dataset.index = String(index);
    button.dataset.menuLevel = menuLevel;
    button.setAttribute('role', 'menuitem');

    // Items with a checked state (Show, Theme, View, Sort by) keep a column for
    // the check mark so their labels line up.
    if (item.checked !== undefined) {
        const check = document.createElement('span');
        check.className = 'context-menu-item-check';
        check.setAttribute('aria-hidden', 'true');
        check.textContent = item.checked ? '✓' : '';
        button.appendChild(check);
        button.setAttribute('role', 'menuitemcheckbox');
        button.setAttribute('aria-checked', item.checked ? 'true' : 'false');
    }

    const icon = createMenuIcon(item.icon);
    if (icon) {
        button.appendChild(icon);
    }

    const label = document.createElement('span');
    label.className = 'context-menu-item-label';
    label.textContent = item.label;
    button.appendChild(label);

    if (item.shortcut !== undefined) {
        const shortcut = document.createElement('span');
        shortcut.className = 'context-menu-item-shortcut';
        shortcut.textContent = item.shortcut;
        button.appendChild(shortcut);
    }

    if (opensSubmenu(item)) {
        button.classList.add('has-submenu');
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
        const arrow = document.createElement('span');
        arrow.className = 'context-menu-submenu-arrow';
        arrow.textContent = '›';
        arrow.setAttribute('aria-hidden', 'true');
        button.appendChild(arrow);
    }

    if (item.separated === true) {
        button.classList.add('is-separated');
    }
    if (!item.enabled) {
        button.disabled = true;
        button.classList.add('is-disabled');
    }
    if (menuLevel === 'root') {
        button.addEventListener('mouseenter', () => followRow(button, false));
        button.addEventListener('focus', () => followRow(button, true));
    }
    return button;
}

// The pointer or the keyboard is on a row: its submenu shows, or any other row's goes.
function followRow(button, focusFirstItem) {
    const item = menuItemOf(button);
    if (opensSubmenu(item) && item.enabled) {
        showSubmenuForButton(button, item.submenu, focusFirstItem);
        return;
    }
    hideSubmenu();
}

function showSubmenuForButton(parentButton, submenuItems, focusFirstItem) {
    if (!(parentButton instanceof HTMLButtonElement)) {
        throw new Error('showSubmenuForButton requires parent button');
    }
    if (typeof focusFirstItem !== 'boolean') {
        throw new Error('showSubmenuForButton requires focusFirstItem boolean');
    }
    hideSubmenu();
    moduleState.activeSubmenuParent = parentButton;
    parentButton.classList.add('is-submenu-open');
    if (submenuItems === SUBMENU_ON_ITS_WAY) {
        // updateContextMenu opens it, if this is still the row the user is on.
        return;
    }
    validateMenuItems(submenuItems, 1);
    const submenu = ensureSubmenuElement();
    moduleState.activeSubmenuItems = submenuItems;
    parentButton.setAttribute('aria-expanded', 'true');

    renderMenuItems(submenu, submenuItems, 'submenu');
    submenu.style.display = 'block';
    submenu.style.visibility = 'hidden';
    submenu.style.left = '0px';
    submenu.style.top = '0px';
    placeSubmenuBeside(parentButton, submenu);
    submenu.style.visibility = 'visible';
    submenu.classList.add('is-visible');
    if (focusFirstItem) {
        const firstEnabledItem = submenu.querySelector('.context-menu-item:not(:disabled)');
        if (firstEnabledItem instanceof HTMLButtonElement) {
            firstEnabledItem.focus();
        }
    }
}

function placeSubmenuBeside(parentButton, submenu) {
    const resolved = resolveSubmenuPosition(parentButton.getBoundingClientRect(), submenu.getBoundingClientRect());
    submenu.style.left = `${resolved.left}px`;
    submenu.style.top = `${resolved.top}px`;
}

function hideSubmenu() {
    // Pointer movement repeatedly asks to dismiss a submenu that may never have opened.
    if (moduleState.activeSubmenuParent === null) return;
    if (moduleState.activeSubmenuParent) {
        moduleState.activeSubmenuParent.classList.remove('is-submenu-open');
        moduleState.activeSubmenuParent.setAttribute('aria-expanded', 'false');
    }
    moduleState.activeSubmenuParent = null;
    // Its rows may not have come yet (SUBMENU_ON_ITS_WAY): none shows.
    if (moduleState.activeSubmenuItems.length === 0) {
        return;
    }
    moduleState.activeSubmenuItems = [];
    moduleState.submenuElement.classList.remove('is-visible');
    moduleState.submenuElement.style.display = 'none';
    moduleState.submenuElement.style.visibility = 'hidden';
    moduleState.submenuElement.innerHTML = '';
}

function createMenuIcon(iconName) {
    if (typeof iconName !== 'string' || iconName.length === 0) {
        return null;
    }
    if (!isContextMenuIconSupported(iconName)) {
        throw new Error(`Unknown context menu icon: ${iconName}`);
    }
    if (Object.prototype.hasOwnProperty.call(CONTEXT_MENU_CHARACTER_ICONS, iconName)) {
        const character = document.createElement('span');
        character.classList.add('context-menu-item-icon', 'context-menu-item-icon-character');
        character.setAttribute('aria-hidden', 'true');
        character.textContent = CONTEXT_MENU_CHARACTER_ICONS[iconName];
        return character;
    }
    const paths = CONTEXT_MENU_ICONS[iconName];
    assertMenuIconPaths(paths, iconName);

    const svg = document.createElementNS(SVG_NAMESPACE, 'svg');
    svg.classList.add('context-menu-item-icon');
    svg.setAttribute('viewBox', WIDE_ICONS.has(iconName) ? '0 0 40 30' : '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');

    paths.forEach((pathData) => {
        const path = document.createElementNS(SVG_NAMESPACE, 'path');
        path.setAttribute('d', pathData);
        svg.appendChild(path);
    });
    return svg;
}

// A menu icon as SVG markup, for views built from HTML strings (it matches the
// menu's own drawing).
export function contextMenuIconMarkup(iconName, className) {
    if (typeof className !== 'string' || className.length === 0) {
        throw new Error('contextMenuIconMarkup requires a class name');
    }
    const paths = CONTEXT_MENU_ICONS[iconName];
    assertMenuIconPaths(paths, iconName);
    const pathMarkup = paths.map((pathData) => `<path d="${pathData}"></path>`).join('');
    return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${pathMarkup}</svg>`;
}

function assertMenuIconPaths(paths, iconName) {
    if (!Array.isArray(paths) || paths.length === 0) {
        throw new Error(`Context menu icon has no paths: ${iconName}`);
    }
    for (const pathData of paths) {
        if (typeof pathData !== 'string' || pathData.length === 0) {
            throw new Error(`Context menu icon has an invalid path: ${iconName}`);
        }
    }
}

export function isContextMenuOpen() {
    return Boolean(moduleState.menuElement && moduleState.menuElement.classList.contains('is-visible'));
}

// Control with the primary button opens the context menu on a Mac (a right-click there).
export function isMacControlClick(event) {
    return event.ctrlKey === true && navigator.platform.toUpperCase().includes('MAC');
}

function handleGlobalMouseDown(event) {
    if (!isContextMenuOpen()) {
        return;
    }
    if (!event) {
        throw new Error('handleGlobalMouseDown called without event');
    }
    const target = event.target;
    if (!(target instanceof Element)) {
        hideContextMenu();
        return;
    }
    const menu = moduleState.menuElement;
    if (!menu) {
        hideContextMenu();
        return;
    }
    if (menu.contains(target) || (moduleState.submenuElement && moduleState.submenuElement.contains(target))) {
        return;
    }
    hideContextMenu();
}

function handleGlobalContextMenu(event) {
    if (!isContextMenuOpen()) {
        return;
    }
    if (!event) {
        throw new Error('handleGlobalContextMenu called without event');
    }
    const target = event.target;
    if (!(target instanceof Element)) {
        hideContextMenu();
        return;
    }
    const menu = moduleState.menuElement;
    if (!menu) {
        hideContextMenu();
        return;
    }
    if (menu.contains(target) || (moduleState.submenuElement && moduleState.submenuElement.contains(target))) {
        return;
    }
    hideContextMenu();
}

function handleGlobalKeyDown(event) {
    if (!isContextMenuOpen()) {
        return;
    }
    if (!event) {
        throw new Error('handleGlobalKeyDown called without event');
    }
    if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        hideContextMenu();
        return;
    }
    if (event.key !== 'Enter') {
        return;
    }
    let actionButton = document.activeElement;
    const isFocusedMenuButton = actionButton instanceof HTMLButtonElement
        && ((moduleState.menuElement && moduleState.menuElement.contains(actionButton))
            || (moduleState.submenuElement && moduleState.submenuElement.contains(actionButton)));
    if (!isFocusedMenuButton) {
        actionButton = moduleState.menuElement.querySelector('.context-menu-item:not(:disabled)');
    }
    if (!(actionButton instanceof HTMLButtonElement)) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    actionButton.click();
}

// Whether the pointer is within the buffer around any of the menu rectangles.
export function isPointerNearMenu(rects, pointerX, pointerY) {
    if (!Array.isArray(rects) || rects.length === 0) {
        throw new Error('isPointerNearMenu requires menu rectangles');
    }
    if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY)) {
        throw new Error('isPointerNearMenu requires pointer coordinates');
    }
    return rects.some((rect) => pointerX >= rect.left - POINTER_DISMISS_BUFFER_PX
        && pointerX <= rect.right + POINTER_DISMISS_BUFFER_PX
        && pointerY >= rect.top - POINTER_DISMISS_BUFFER_PX
        && pointerY <= rect.bottom + POINTER_DISMISS_BUFFER_PX);
}

function handleGlobalPointerMove(event) {
    if (!isContextMenuOpen()) {
        return;
    }
    const rects = [moduleState.menuElement.getBoundingClientRect()];
    const submenu = moduleState.submenuElement;
    if (submenu !== null && submenu.classList.contains('is-visible')) {
        rects.push(submenu.getBoundingClientRect());
    }
    if (!isPointerNearMenu(rects, event.clientX, event.clientY)) {
        hideContextMenu();
    }
}

function handleGlobalScroll() {
    if (isContextMenuOpen()) {
        hideContextMenu();
    }
}

function handleGlobalResize() {
    if (isContextMenuOpen()) {
        hideContextMenu();
    }
}

export function initContextMenuService() {
    if (moduleState.initialized) {
        return;
    }

    document.addEventListener('mousedown', handleGlobalMouseDown, { capture: true });
    document.addEventListener('contextmenu', handleGlobalContextMenu, { capture: true });
    // On the window, so an open menu gets Escape and Enter before the app's
    // document shortcuts: Escape closes only the menu (a note being edited
    // stays in edit mode).
    window.addEventListener('keydown', handleGlobalKeyDown, { capture: true });
    document.addEventListener('scroll', handleGlobalScroll, { capture: true });
    document.addEventListener('pointermove', handleGlobalPointerMove, { capture: true, passive: true });
    window.addEventListener('resize', handleGlobalResize);
    moduleState.initialized = true;
}

// A read-only vault's menus leave out what would change it.
function itemsOfThisVault(items) {
    validateMenuItems(items, 0);
    return isVaultReadOnly() ? menuItemsOfReadOnlyVault(items) : items;
}

/**
 * Opens a menu at `position` and answers which menu it is, for updateContextMenu and
 * closeContextMenu (NO_CONTEXT_MENU when a read-only vault leaves nothing to show).
 *
 * A menu never waits for the server: it opens with what the page knows, and updateContextMenu
 * brings the rest. `roomFor` names the rows it may grow to, so near the window's bottom it opens
 * where those fit and no row moves when they come.
 */
export function showContextMenu(payload) {
    if (!payload || typeof payload !== 'object') {
        throw new Error('showContextMenu requires payload object');
    }

    const position = payload.position;
    const items = itemsOfThisVault(payload.items);
    if (items.length === 0) {
        if (typeof payload.onClose === 'function') payload.onClose();
        return NO_CONTEXT_MENU;
    }

    const menu = ensureMenuElement();
    const menuId = moduleState.menuCount + 1;
    moduleState.menuCount = menuId;
    hideSubmenu();
    menu.style.display = 'block';
    menu.style.visibility = 'hidden';
    menu.style.left = '0px';
    menu.style.top = '0px';
    if (Object.hasOwn(payload, 'roomFor')) {
        renderMenuItems(menu, itemsOfThisVault(payload.roomFor), 'root');
    } else {
        renderMenuItems(menu, items, 'root');
    }
    const place = resolvePosition(position, menu.getBoundingClientRect());
    if (Object.hasOwn(payload, 'roomFor')) {
        renderMenuItems(menu, items, 'root');
    }

    moduleState.activeMenu = { id: menuId, items, place, onClose: payload.onClose };
    menu.style.left = `${place.left}px`;
    menu.style.top = `${place.top}px`;
    menu.style.visibility = 'visible';
    menu.classList.add('is-visible');
    return menuId;
}

function isShowingMenu(menuId) {
    return moduleState.activeMenu !== null && moduleState.activeMenu.id === menuId;
}

// What a row looks like: two items that look the same can share the row on screen.
function rowLook(item) {
    return JSON.stringify([
        item.kind, item.label, item.enabled, item.separated, item.icon, item.shortcut, item.checked,
        item.lines, item.rows, opensSubmenu(item),
    ]);
}

/**
 * Gives an open menu the items the server's answer makes. A row that looks the same stays the same
 * element, so a press or a hover under way is not lost. Does nothing once that menu has closed.
 */
export function updateContextMenu(menuId, nextItems) {
    if (!isShowingMenu(menuId)) return;
    const items = itemsOfThisVault(nextItems);
    const menu = moduleState.menuElement;
    const { items: shownItems, place: shownPlace, onClose } = moduleState.activeMenu;
    const shownRows = new Map(shownItems.map((item, index) => [item.id, { look: rowLook(item), row: menu.children[index] }]));
    if (shownRows.size !== shownItems.length) {
        throw new Error('A menu that is updated requires an id of its own for each item');
    }
    const rows = items.map((item, index) => {
        const shown = shownRows.get(item.id);
        if (shown === undefined || shown.look !== rowLook(item)) {
            return createMenuRow(item, index, 'root');
        }
        shown.row.dataset.index = String(index);
        return shown.row;
    });
    for (const { row } of shownRows.values()) {
        if (!rows.includes(row)) row.remove();
    }
    rows.forEach((row, index) => {
        if (menu.children[index] !== row) menu.insertBefore(row, menu.children.item(index));
    });

    // It moves only if it grew past the window's edge, and then as little as shows it.
    const place = resolvePosition({ x: shownPlace.left, y: shownPlace.top }, menu.getBoundingClientRect());
    menu.style.left = `${place.left}px`;
    menu.style.top = `${place.top}px`;
    moduleState.activeMenu = { id: menuId, items, place, onClose };
    updateSubmenu(rows);
}

function updateSubmenu(rows) {
    const parentButton = moduleState.activeSubmenuParent;
    if (parentButton === null) return;
    if (!rows.includes(parentButton)) {
        hideSubmenu();
        return;
    }
    if (moduleState.activeSubmenuItems.length > 0) {
        placeSubmenuBeside(parentButton, moduleState.submenuElement);
        return;
    }
    // The user is on a row whose submenu had yet to come: it opens now, as it would have.
    showSubmenuForButton(parentButton, menuItemOf(parentButton).submenu, document.activeElement === parentButton);
}

/** Closes that menu, unless it has closed already (another may show by now). */
export function closeContextMenu(menuId) {
    if (isShowingMenu(menuId)) hideContextMenu();
}

export function hideContextMenu() {
    if (moduleState.activeMenu === null) return;
    hideSubmenu();
    if (!moduleState.menuElement) {
        return;
    }
    if (moduleState.menuElement.classList.contains('is-visible')) {
        moduleState.menuElement.classList.remove('is-visible');
    }
    moduleState.menuElement.style.display = 'none';
    moduleState.menuElement.style.visibility = 'hidden';
    moduleState.menuElement.innerHTML = '';
    const onClose = moduleState.activeMenu.onClose;
    moduleState.activeMenu = null;
    if (typeof onClose === 'function') {
        onClose();
    }
}
