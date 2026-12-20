// A read-only vault's page (a lapsed hosted account's; docs/future-plans/hosted-account-states.md §3):
// what would change the vault is left out of the menus. The server refuses each change itself
// (tests/unit/test_read_only_vault.py).
import assert from 'node:assert/strict';
import test from 'node:test';

import { isCommandAvailable } from '../../app/static/js/modules/command-palette/endpoint-registry.js';
import { menuItemsOfReadOnlyVault } from '../../app/static/js/modules/context-menu/read-only-items.js';

const item = (id) => ({ id, label: id, enabled: true });
const group = (id, ...ids) => ({ id, label: id, enabled: true, submenu: ids.map(item) });
const ids = (items) => items.map((entry) => (Array.isArray(entry.submenu) ? [entry.id, ids(entry.submenu)] : entry.id));

test('a note menu keeps what reads and loses what changes', () => {
    const menu = [
        group('paste', 'paste-note', 'paste-note-child'),
        group('add', 'add-sibling-note', 'add-child-note'),
        group('focus', 'view-note-fullscreen', 'open-floating-note'),
        group('move', 'move-note-up', 'move-note-down'),
        group('outline', 'fully-expand-note', 'fully-collapse-note', 'indent-note', 'outdent-note'),
        group('export', 'export-note-html', 'export-view-html'),
        item('link-to'), item('embed'), item('delete-note'), item('note-timestamps'),
    ];
    assert.deepEqual(ids(menuItemsOfReadOnlyVault(menu)), [
        ['focus', ['view-note-fullscreen', 'open-floating-note']],
        ['outline', ['fully-expand-note', 'fully-collapse-note']],
        ['export', ['export-note-html', 'export-view-html']],
        'note-timestamps',
    ]);
});

test('a menu of nothing but changes is left empty', () => {
    assert.deepEqual(menuItemsOfReadOnlyVault([item('virtual-folder-new')]), []);
    assert.deepEqual(menuItemsOfReadOnlyVault([group('add', 'add-note-at-top', 'paste-note-at-top'), item('undo'), item('redo')]), []);
});

test('the reminders and the tag relationships stay in the menus: they open for reading', () => {
    const menu = [group('open', 'new-tab', 'reminders'), item('edit-tag-relationships'), item('virtual-folder-new')];
    assert.deepEqual(ids(menuItemsOfReadOnlyVault(menu)), [['open', ['new-tab', 'reminders']], 'edit-tag-relationships']);
});

test('the items given are not changed', () => {
    const menu = [group('outline', 'fully-expand-note', 'indent-note')];
    menuItemsOfReadOnlyVault(menu);
    assert.deepEqual(ids(menu), [['outline', ['fully-expand-note', 'indent-note']]]);
});

test('the command menu leaves out what changes the vault, and keeps the rest', () => {
    const takesChanges = {
        hasPassword: true, isRootReorderLocked: false, hasFileFilter: false, hasProblemReports: false,
        hasFolderBackups: false, hasServersOwnControls: false, canRemovePassword: false, hasStorageLimits: true, takesChanges: true,
    };
    const readOnly = { ...takesChanges, takesChanges: false };
    for (const id of ['form.import_wizard', 'action.attach_file_to_current_note', 'action.link_to', 'action.embed',
        'action.insert_latex', 'action.insert_csv', 'action.insert_mermaid', 'action.insert_password',
        'action.add_excalidraw_diagram', 'action.trim_unused_files', 'pref.trim_reminder', 'action.prioritize_tag_front',
        'action.alphabetize_root_notes_asc', 'action.reset_updated_at_to_created_at', 'action.tag_notes_in_view',
        'action.delete_notes_in_view', 'action.remove_all_tag_suggestions_current_context', 'form.proposals',
        'action.vault_time_zone']) {
        assert.equal(isCommandAvailable(id, takesChanges), true, id);
        assert.equal(isCommandAvailable(id, readOnly), false, id);
    }
    // Reading, exporting, the own copy, the password and the settings stay (hosted-account-states.md §2);
    // so do the reminders and the tag relationships, which open for reading (§3.1).
    for (const id of ['form.reminders', 'action.edit_tag_relationships', 'action.download_own_copy', 'pref.own_copy_reminder', 'action.export_html', 'action.export_markdown',
        'action.print_view', 'action.find_in_list', 'form.change_password', 'action.logout', 'form.session_timeout',
        'form.storage', 'action.expand_all', 'action.collapse_all', 'view.sort_mode.updated', 'pref.theme',
        'form.ai_agent_settings', 'action.report_problem']) {
        assert.equal(isCommandAvailable(id, readOnly), true, id);
    }
});
