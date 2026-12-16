import assert from 'node:assert/strict';
import test from 'node:test';

// What AI Agent Settings says when what is sent to the provider can't use post-quantum key
// exchange on this install (post-quantum-key-exchange.md, section 6).
const { postQuantumLineHtml } = await import('../../app/static/js/modules/modals/post-quantum-line.js');

const FIX = 'uv tool install --managed-python --python 3.14 --force metalist';

test('one line, with why and the fix in its tooltip, when this install cannot', () => {
    const html = postQuantumLineHtml({ sendsWithPostQuantum: false, postQuantumFix: FIX });
    assert.match(html, />Sent without post-quantum key exchange on this install\.</);
    assert.match(html, /title="[^"]*future quantum computer[^"]*install MetaList again with: uv tool install --managed-python --python 3\.14 --force metalist"/);
});

test('nothing when it can, or before the key status has answered', () => {
    assert.equal(postQuantumLineHtml({ sendsWithPostQuantum: true, postQuantumFix: FIX }), '');
    assert.equal(postQuantumLineHtml({ sendsWithPostQuantum: null, postQuantumFix: '' }), '');
});
