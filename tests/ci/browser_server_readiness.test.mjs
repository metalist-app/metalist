import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {serverReadiness} from '../../scripts/browser-server-readiness.mjs';

function server() {
  return {stdout: new EventEmitter(), stderr: new EventEmitter(), exitCode: null, signalCode: null};
}

test('no readiness GET before bind, even when a previous process on this port was listening', async () => {
  const first = server();
  const restarted = server();
  const probed = [];
  const logs = () => 'old process | server stage=listening';
  const probe = child => serverReadiness(child, logs, async () => {
    probed.push(child);
    return true;
  });
  const ready = probe(first);
  first.stdout.emit('data', 'MetaList HTTP listener: http://127.0.0.1:52514\n');
  first.stderr.emit('data', 'server stage=startup_complete\n');
  assert.equal(await ready(), false);
  assert.equal(probed.length, 0);
  first.stderr.emit('data', Buffer.from('pid=1 | server stage=list'));
  first.stdout.emit('data', 'unrelated output\n');
  assert.equal(await ready(), false);
  first.stderr.emit('data', Buffer.from('ening\r\n'));
  assert.equal(await ready(), true);
  const afterRestart = probe(restarted);
  first.stderr.emit('data', 'server stage=listening\n');
  assert.equal(await afterRestart(), false);
  assert.deepEqual(probed, [first]);
  restarted.stdout.emit('data', 'pid=2 | server stage=listening\n');
  assert.equal(await afterRestart(), true);
  assert.deepEqual(probed, [first, restarted]);
});

test('listening still requires HTTP success and propagates parser failures', async () => {
  const child = server();
  const error = new TypeError('fetch failed');
  const ready = serverReadiness(child, () => '', async () => { throw error; });
  child.stderr.emit('data', 'server stage=listening\n');
  await assert.rejects(ready(), failure => failure === error);
});

test('a child that exits or is killed before bind fails with its diagnostics', async () => {
  for (const exit of [{exitCode: 1}, {signalCode: 'SIGTERM'}]) {
    const child = Object.assign(server(), exit);
    const ready = serverReadiness(child, () => 'startup failed', () => assert.fail('unexpected probe'));
    await assert.rejects(ready(), /Server exited: startup failed/);
  }
});
