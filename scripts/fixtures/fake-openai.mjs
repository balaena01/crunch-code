// A loopback-only OpenAI-compatible fixture. Each completion consumes one queued reply.
import http from 'node:http';
import { once } from 'node:events';

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

export async function startFakeOpenAI({ host = '127.0.0.1', credential, models = ['fixture-model'] } = {}) {
  if (!['127.0.0.1', 'localhost'].includes(host)) throw new Error('The fixture only listens on loopback');
  const calls = [];
  const queue = [];
  const server = http.createServer((req, res) => {
    const received = req.headers.authorization;
    const call = { route: req.url, method: req.method, auth: !received ? 'none' : received === `Bearer ${credential}` ? 'expected' : 'other', closed: false };
    calls.push(call);
    res.on('close', () => { call.closed = true; });

    if (req.method === 'GET' && req.url === '/v1/models') {
      json(res, 200, { object: 'list', data: models.map((id) => ({ id, object: 'model' })) });
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      json(res, 404, { error: { message: 'Unknown fixture route' } });
      return;
    }
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', async () => {
      try {
        call.body = JSON.parse(raw);
      } catch {
        json(res, 400, { error: { message: 'Invalid fixture request' } });
        return;
      }
      const reply = queue.shift();
      if (!reply) {
        json(res, 500, { error: { message: 'No fixture reply queued' } });
        return;
      }
      // Only this test case reflects the synthetic credential, to check that the app removes it.
      if (reply.status) {
        const message = reply.echoAuth ? `Fixture rejected authorization ${received || '(missing)'}` : 'Fixture rejected the request';
        json(res, reply.status, { error: { message } });
        return;
      }
      if (reply.silent) return;
      const { model, stream } = call.body;
      const { deltas = [], finish = 'stop', usage, headers = {} } = reply;
      if (!stream) {
        const message = reply.message || { role: 'assistant', content: deltas.map((d) => d.content || '').join('') };
        json(res, 200, { id: 'fixture-completion', object: 'chat.completion', model, choices: [{ index: 0, message, finish_reason: finish }], usage });
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream', ...headers });
      const data = (value) => res.write(`data: ${JSON.stringify(value)}\n\n`);
      const chunk = (delta, finishReason = null) => data({ id: 'fixture-completion', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finishReason }] });
      for (const delta of deltas) chunk(delta);
      if (reply.idle) return;
      if (reply.beforeEnd) await reply.beforeEnd;
      if (res.destroyed) return;
      if (reply.cutOff) {
        res.end();
        return;
      }
      chunk({}, finish);
      if (usage) data({ choices: [], usage });
      res.end('data: [DONE]\n\n');
    });
  });
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.listen(0, host);
  await once(server, 'listening');
  return {
    baseURL: `http://${host}:${server.address().port}/v1`,
    calls,
    reply: (...replies) => queue.push(...replies),
    close: () => new Promise((resolve) => {
      server.close(resolve);
      for (const socket of sockets) socket.destroy();
    }),
  };
}
