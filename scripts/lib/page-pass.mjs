// The page pass for the scripts that talk to a test server (server/pass.js): every change through the API needs it, as
// from the page. A script asks for it the way the page does when it opens (POST /api/pass with Origin, as a browser's
// fetch sends it) and sends its cookie and header with every change. Only for test servers (never port 3939).
//   const p = await fetchPass(port);              // { cookie: 'crunch_pass=…', header: '…' }
//   http.request({ …, headers: { ...passHeaders(p), … } })
//   const h = await passFor(port);                // the same, asked once per port
import http from 'node:http';

export function fetchPass(port, { host = '127.0.0.1', hostHeader = null, cookie = '' } = {}) {
  const h = hostHeader || `${host}:${port}`;
  if (Number(port) === 3939) return Promise.reject(new Error('port 3939 is the server in daily use: a test script changes nothing there'));
  return new Promise((resolve, reject) => {
    const body = Buffer.from('{}');
    const r = http.request({ host, port, path: '/api/pass', method: 'POST', headers: { Host: h, Origin: `http://${h}`, 'Content-Type': 'application/json', 'Content-Length': body.length, ...(cookie ? { Cookie: cookie } : {}) } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        const set = [].concat(res.headers['set-cookie'] || []).map((c) => String(c).split(';')[0]).find((c) => c.startsWith('crunch_pass='));
        if (res.statusCode !== 200 || !json || !json.pass) return reject(new Error(`no page pass (${res.statusCode} ${text.slice(0, 120)})`));
        // (a cookie sent along that was good already: the server keeps it and sets none)
        const kept = String(cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith('crunch_pass='));
        resolve({ cookie: set || kept || '', header: json.pass });
      });
    });
    r.on('error', reject);
    r.setTimeout(8000, () => r.destroy(new Error('timeout')));
    r.end(body);
  });
}

// the headers for a change; `more`: a cookie already sent (the LAN sign-in), joined to the pass's
export const passHeaders = (p, more = '') => (p ? { Cookie: [more, p.cookie].filter(Boolean).join('; '), 'X-Crunch-Pass': p.header } : more ? { Cookie: more } : {});

export const changes = (method) => !/^(GET|HEAD|OPTIONS)$/i.test(String(method || 'GET'));

const asked = new Map(); // port → Promise of the pass
export function passFor(port) {
  if (!asked.has(port)) {
    const p = fetchPass(port);
    asked.set(port, p);
    p.catch(() => asked.delete(port)); // a server not up yet: asked again next time
  }
  return asked.get(port);
}
export const forgetPass = (port) => asked.delete(port);
