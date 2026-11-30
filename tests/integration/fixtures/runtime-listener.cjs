const { fork } = require('node:child_process');
const net = require('node:net');

const [role, port, workerPort] = process.argv.slice(2);
const server = net.createServer(socket => socket.end(String(process.pid)));
if (role === 'worker') {
  process.on('SIGTERM', () => {}); // Exercise a helper that outlives its parent.
}
server.listen(Number(port), '127.0.0.1', () => {
  if (role === 'worker') {
    process.send({ workerPid: process.pid, workerPort: server.address().port });
    return;
  }
  const worker = fork(__filename, ['worker', workerPort]);
  worker.once('exit', code => process.exit(code ?? 1));
  worker.once('message', info => process.send({ ...info, port: server.address().port }));
});
