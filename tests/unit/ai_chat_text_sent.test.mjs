import assert from 'node:assert/strict';
import test from 'node:test';

import { formatTextSize, textSentView } from '../../app/static/js/modules/ai-chat/ai-chat-text-sent.js';

// The line under the chat header (docs/ui/ai-chat.md, "How much text a chat has sent").

test('sizes are written short, a thousand bytes to the KB', () => {
    const cases = [
        [0, '0 KB'], [1, '1 KB'], [499, '1 KB'], [1400, '1 KB'], [1500, '2 KB'], [42000, '42 KB'], [999499, '999 KB'],
        [1000000, '1 MB'], [4200000, '4.2 MB'], [42000000, '42 MB'], [1500000000, '1.5 GB'], [2000000000000, '2000 GB'],
    ];
    for (const [bytes, written] of cases) assert.equal(formatTextSize(bytes), written, String(bytes));
    assert.throws(() => formatTextSize(-1));
    assert.throws(() => formatTextSize(1.5));
});

test('the line says how much this chat sent and received, and links to the provider for the money', () => {
    assert.deepEqual(textSentView({ sent_bytes: 42000000, received_bytes: 3000000 }, 'openai'), {
        isShown: true,
        amounts: 'This chat: 42 MB of text sent, 3 MB received',
        spentUrl: 'https://platform.openai.com/usage',
    });
    assert.equal(textSentView({ sent_bytes: 900, received_bytes: 0 }, 'anthropic').spentUrl, 'https://platform.claude.com/usage');
    assert.equal(textSentView({ sent_bytes: 900, received_bytes: 0 }, 'anthropic').amounts, 'This chat: 1 KB of text sent, 0 KB received');
});

test('the line is hidden until something has been sent', () => {
    assert.equal(textSentView({ sent_bytes: 0, received_bytes: 0 }, 'openai').isShown, false);
    assert.equal(textSentView({ sent_bytes: 1, received_bytes: 0 }, 'openai').isShown, true);
});

test('the counts must be counts of bytes', () => {
    assert.throws(() => textSentView({ sent_bytes: 1 }, 'openai'));
    assert.throws(() => textSentView(null, 'openai'));
    assert.throws(() => textSentView({ sent_bytes: 1, received_bytes: 1 }, 'nobody'));
});
