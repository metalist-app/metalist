// A free port is still unbound while the child builds its cache. On Windows a
// probe then received its own GET as the response. Wait for this child's actual
// bind (safe_log.py), including on restart, before checking the HTTP endpoint.
const LISTENING = 'server stage=listening';

export function serverReadiness(child, getLogs, checkHttp) {
  let listening = false;
  for (const stream of [child.stdout, child.stderr]) {
    // Keep just enough of each pipe to recognize a line split between chunks.
    let tail = '';
    stream.on('data', chunk => {
      if (listening) return;
      const text = tail + chunk;
      listening = text.includes(LISTENING);
      tail = text.slice(-LISTENING.length);
    });
  }
  return async () => {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Server exited: ${getLogs()}`);
    if (!listening) return false;
    return checkHttp();
  };
}
