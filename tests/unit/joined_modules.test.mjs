import assert from 'node:assert/strict';
import test from 'node:test';
import { JoinedModules } from '../../app/static/js/modules/combined-modules.js';
import { nameJoinedPlaces, placesIn } from '../../scripts/browser-joined-scripts.mjs';

// The page's modules run from joined files with the meaning the browser gives modules of their own
// files (combined-modules.js; the joining itself: tests/unit/test_combined_scripts.py).

const FOLDER = 'http://metalist.test/static/v/abc/js/';
const nothingMore = () => { throw new Error('nothing more to load'); };
const emptyTable = () => new JoinedModules(FOLDER, nothingMore);

test('a module runs once, after what it imports', () => {
  const ran = [];
  const scripts = emptyTable();
  scripts.define('main.js', 1, ['a.js', 'b.js'], function* () { yield; ran.push('main'); });
  scripts.define('a.js', 1, ['c.js'], function* () { yield; ran.push('a'); });
  scripts.define('b.js', 1, ['c.js'], function* () { yield; ran.push('b'); });
  scripts.define('c.js', 1, [], function* () { yield; ran.push('c'); });
  scripts.run('main.js');
  scripts.run('a.js');
  assert.deepEqual(ran, ['c', 'a', 'b', 'main']);
});

test('in a circle, functions work before their module has run and values arrive as they are made', () => {
  const seen = [];
  const scripts = emptyTable();
  // a imports b, which imports a: b runs first, as in the browser.
  scripts.define('a.js', 1, ['b.js'], function* ($link, $all, $publish) {
    let fromB; $link('b.js', {fromB: ($value) => { fromB = $value; }});
    $publish({hello}); yield;
    function hello() { return 'hello from a'; }
    const VALUE = 'a value'; $publish({VALUE});
    seen.push(['a runs', fromB()]);
  });
  scripts.define('b.js', 1, ['a.js'], function* ($link, $all, $publish) {
    let hello, VALUE;
    $link('a.js', {hello: ($value) => { hello = $value; }, VALUE: ($value) => { VALUE = $value; }});
    $publish({fromB}); yield;
    function fromB() { return VALUE; }
    seen.push(['b runs', hello(), VALUE]);
  });
  scripts.run('a.js');
  assert.deepEqual(seen, [['b runs', 'hello from a', undefined], ['a runs', 'a value']]);
});

test('import() runs a module of the second file once it is loaded, and loads that file for it', async () => {
  let loads = 0;
  const scripts = new JoinedModules(FOLDER, async () => {
    loads += 1;
    scripts.define('modules/later.js', 1, [], function* ($link, $all, $publish) {
      yield; const LATER = 'later'; $publish({LATER});
    });
  });
  let found = null;
  scripts.define('main.js', 1, [], function* ($link, $all, $publish, $import, $address) {
    yield; found = $import('./modules/later.js').then(({LATER}) => [LATER, $address]);
  });
  scripts.run('main.js');
  assert.deepEqual(await found, ['later', `${FOLDER}main.js`]);
  assert.equal(loads, 1);
  scripts.run('modules/later.js');
  assert.equal(loads, 1);
});

test('a module that failed says so again, rather than giving half of itself', () => {
  const scripts = emptyTable();
  scripts.define('bad.js', 1, [], function* () { yield; throw new TypeError('broken on purpose'); });
  assert.throws(() => scripts.run('bad.js'), {name: 'TypeError', message: 'broken on purpose'});
  assert.throws(() => scripts.run('bad.js'), /bad\.js failed when it first ran/);
});

test('an unknown module, a second definition and a missing folder are refused', () => {
  const scripts = emptyTable();
  assert.throws(() => scripts.run('none.js'), /No module none\.js/);
  scripts.define('one.js', 1, [], function* () { yield; });
  assert.throws(() => scripts.define('one.js', 1, [], function* () { yield; }), /defined twice/);
  assert.throws(() => new JoinedModules('/js', nothingMore), /scripts' folder/);
});

test('the exports cannot be changed by an importer', () => {
  const scripts = emptyTable();
  scripts.define('one.js', 1, [], function* ($link, $all, $publish) { yield; const A = 1; $publish({A}); });
  assert.throws(() => { scripts.run('one.js').A = 2; }, TypeError);
});

test('a line of a joined file is named by its module and the line there', () => {
  const scripts = emptyTable();
  scripts.startFile('combined/sign-in.js');
  scripts.define('modules/a.js', 2, [], function* () { yield; });
  scripts.define('modules/b.js', 40, [], function* () { yield; });
  scripts.startFile('combined/workspace.js');
  scripts.define('modules/c.js', 2, [], function* () { yield; });
  assert.deepEqual(scripts.placeOf('combined/sign-in.js', 3), {file: 'modules/a.js', line: 1});
  assert.deepEqual(scripts.placeOf('combined/sign-in.js', 52), {file: 'modules/b.js', line: 12});
  assert.deepEqual(scripts.placeOf('combined/workspace.js', 52), {file: 'modules/c.js', line: 50});
  assert.deepEqual(scripts.placeOf('key-timing.js', 7), {file: 'key-timing.js', line: 7});
});

test('a suite\'s printed stack names the module and its own line', () => {
  const text = 'opening\nscripts.define("modules/a.js", 2, [], (function* () {yield;\n1\n2\n\n}));\n'
    + 'scripts.define("modules/b.js", 7, [], (function* () {yield;\n1\n';
  assert.deepEqual(placesIn(text), [{module: 'modules/a.js', lineBefore: 2}, {module: 'modules/b.js', lineBefore: 7}]);
  const places = new Map([['combined/sign-in.js', placesIn(text)], ['combined/workspace.js', []]]);
  assert.equal(
    nameJoinedPlaces('at f (http://h/static/v/ab/js/combined/sign-in.js:4:9) at g (combined/sign-in.js:8:1) combined/workspace.js:3', places),
    'at f (http://h/static/v/ab/js/modules/a.js:2:9) at g (modules/b.js:1:1) combined/workspace.js:3',
  );
});
