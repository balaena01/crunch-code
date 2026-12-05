import net from 'node:net';

const help = `Usage: node check-port.mjs <test-port>
Check one TCP port on 127.0.0.1. Port 3939 is excluded.
Exit codes: 0 FREE, 1 IN USE, 2 unavailable or invalid argument.`;
const [arg, ...extra] = process.argv.slice(2);
if (arg === '--help' && !extra.length) {
  console.log(help);
  process.exit(0);
}

const port = Number(arg);
if (!/^\d+$/.test(arg ?? '') || port < 1 || port > 65535 || port === 3939 || extra.length) {
  console.error(help);
  process.exit(2);
}

const host = '127.0.0.1';
const endpoint = `${host}:${port}`;
const connection = await new Promise((resolve) => {
  const socket = net.connect({ host, port });
  function finish(result) {
    socket.destroy();
    resolve(result);
  }
  socket.once('connect', () => finish('connected'));
  socket.once('error', (error) => finish(error.code));
  socket.setTimeout(1000, () => finish('ETIMEDOUT'));
});

// A listener can accept connections even where a second bind is permitted.
const result = connection === 'ECONNREFUSED'
  ? await new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', (error) => resolve(error.code));
    probe.listen({ host, port }, () => probe.close(() => resolve('free')));
  })
  : connection;

if (result === 'free') {
  console.log(`FREE ${endpoint}`);
} else if (result === 'connected' || result === 'EADDRINUSE') {
  console.log(`IN USE ${endpoint}`);
  process.exitCode = 1;
} else {
  console.error(`CHECK FAILED ${endpoint} (${result})`);
  process.exitCode = 2;
}
