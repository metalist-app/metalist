import assert from 'node:assert/strict';
import test from 'node:test';

import {
    TAG_PROPOSAL_CLICK, decideTagProposalClick,
} from '../../app/static/js/modules/mode-manager/services/control-click-policy-service.js';

const CASES = [
    ['accept', { isAccept: true, isConnected: true }, TAG_PROPOSAL_CLICK.ACCEPT],
    ['reject', { isAccept: false, isConnected: true }, TAG_PROPOSAL_CLICK.REJECT],
    ['accept while disconnected', { isAccept: true, isConnected: false }, TAG_PROPOSAL_CLICK.REFUSE_DISCONNECTED],
    ['reject while disconnected', { isAccept: false, isConnected: false }, TAG_PROPOSAL_CLICK.REFUSE_DISCONNECTED],
];

for (const [what, facts, expected] of CASES) {
    test(`tag proposal click: ${what}`, () => {
        assert.equal(decideTagProposalClick(facts), expected);
    });
}

test('tag proposal click refuses a fact that is not a boolean', () => {
    assert.throws(() => decideTagProposalClick({ isAccept: 'accept', isConnected: true }), /isAccept must be a boolean/);
});
