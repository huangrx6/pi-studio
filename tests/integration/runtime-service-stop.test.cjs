const assert = require('node:assert/strict');
const { fork, spawnSync } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const test = require('node:test');
const { createRuntimeServiceScanner } = require('../../electron/main/domains/runtime-services/service.cjs');

async function startService(t, port = 0, workerPort = 0) {
  const service = fork(path.join(__dirname, 'fixtures', 'runtime-listener.cjs'), [
    'service', String(port), String(workerPort),
  ], { detached: true, execArgv: [] });
  // Only the fixture owns this group. Clean up both processes even if a bind or assertion fails.
  t.after(() => {
    try { process.kill(-service.pid, 'SIGKILL'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  });
  const addresses = await new Promise((resolve, reject) => {
    service.once('error', reject);
    service.once('exit', (code, signal) => reject(new Error(`Service exited before listening: ${code ?? signal}`)));
    service.once('message', resolve);
  });
  return { pid: service.pid, ...addresses };
}

async function servingPid(port) {
  const client = net.connect(port, '127.0.0.1');
  let response = '';
  for await (const chunk of client) response += chunk;
  return Number(response);
}

test('stopping a POSIX service releases its worker port for immediate restart', { timeout: 30_000 }, async t => {
  if (!['darwin', 'linux'].includes(process.platform)) return t.skip('POSIX listener discovery required');
  if (process.getuid() === 0) return t.skip('Studio protects root-owned processes');
  if (process.platform === 'linux' && spawnSync('ss', ['-V']).error?.code === 'ENOENT') return t.skip('Linux listener discovery requires ss');

  const first = await startService(t);
  assert.equal(await servingPid(first.workerPort), first.workerPid);
  const scanner = createRuntimeServiceScanner();
  const { services } = await scanner.scan();
  const service = services.find(row => row.pid === first.pid && row.port === first.port);
  assert.ok(service?.canStop, 'fixture must be stoppable through listener discovery');
  const stopped = await scanner.stop(service);
  assert.equal(stopped.forced, true);
  assert.deepEqual(stopped.affectedPorts, [first.port, first.workerPort].sort((a, b) => a - b));

  // The first bind is the assertion: no port probing, retry, or delay before restart.
  const restarted = await startService(t, first.port, first.workerPort);
  assert.equal(await servingPid(first.port), restarted.pid);
  assert.equal(await servingPid(first.workerPort), restarted.workerPid);
});
