import assert from 'node:assert/strict';
import test from 'node:test';

async function session(t, name, entries) {
    const stored = new Map(entries);
    globalThis.sessionStorage = {
        getItem: key => stored.get(key) ?? null,
        setItem: (key, value) => stored.set(key, String(value)),
    };
    t.after(() => { delete globalThis.sessionStorage; });
    const api = await import(`../../app/static/js/modules/session-auth.js?test=${name}`);
    return {api, stored};
}

test('requests before session initialization fail without silently creating an identity', async t => {
    const {api, stored} = await session(t, 'uninitialized', []);
    assert.throws(() => api.buildSessionHeaders(false), /not been initialized/);
    assert.equal(stored.size, 0);
});

test('a new page creates one identity and keeps it even if storage changes', async t => {
    const {api, stored} = await session(t, 'new-page', []);
    api.initializeSessionIdentity();
    const tabId = api.getRequiredTabId();
    assert.match(tabId, /^[0-9a-f-]{36}$/);
    assert.equal(stored.get('metalist_tab_id'), tabId);
    stored.set('metalist_tab_id', 'unrelated-identity');
    api.initializeSessionIdentity();
    assert.equal(api.buildSessionHeaders(false)['X-Metalist-Tab-Id'], tabId);
    assert.equal(stored.get('metalist_tab_id'), 'unrelated-identity');
});

test('reload reuses stored identity and active requests no longer depend on storage access', async t => {
    const {api} = await session(t, 'reload', [['metalist_tab_id', 'existing-tab']]);
    api.initializeSessionIdentity();
    globalThis.sessionStorage.getItem = () => { throw new Error('Storage no longer accessible'); };
    assert.equal(api.getRequiredTabId(), 'existing-tab');
    const pageId = api.EDITOR_PAGE_HEADERS['X-Metalist-Page'];
    assert.ok(pageId);
    assert.deepEqual(api.buildSessionHeaders(true), {
        'X-Metalist-Tab-Id': 'existing-tab', 'Content-Type': 'application/json',
        // Dates the person sees follow their zone (viewer_time.py).
        'X-Metalist-Time-Zone': Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
});

test('requests say the person is active only just after their input (last_interaction.py)', async t => {
    const {api} = await session(t, 'person-active', [['metalist_tab_id', 'existing-tab']]);
    const {personActivity} = await import('../../app/static/js/modules/person-activity.js');
    api.initializeSessionIdentity();
    assert.equal('X-Metalist-Person-Active' in api.buildSessionHeaders(false), false);
    personActivity.noteInput();
    assert.equal(api.buildSessionHeaders(false)['X-Metalist-Person-Active'], '1');
});
