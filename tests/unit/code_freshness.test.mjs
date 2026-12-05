import assert from 'node:assert/strict';
import test from 'node:test';

// The module reads its own version from its address when it loads; under node there is none, so
// only the parsing is tested here (the browser suite `leaving` tests the reload).
const source = await import('node:fs').then(fs => fs.readFileSync(new URL('../../app/static/js/modules/code-freshness.js', import.meta.url), 'utf8'));

test('the code version is read from a versioned static address', () => {
    const pattern = /const VERSION_IN_ADDRESS = (\/.*\/);/.exec(source);
    assert.notEqual(pattern, null, 'code-freshness.js names the pattern');
    const versionIn = new RegExp(pattern[1].slice(1, -1));
    assert.equal(versionIn.exec('https://host:9443/static/v/263651dec1b981dc/js/modules/code-freshness.js')[1], '263651dec1b981dc');
    assert.equal(versionIn.exec('<script type="importmap">{"imports": {"/static/js/": "/static/v/0123abcd/js/"}}</script>')[1], '0123abcd');
    assert.equal(versionIn.exec('/static/js/main.js'), null, 'an unversioned address has none');
});
