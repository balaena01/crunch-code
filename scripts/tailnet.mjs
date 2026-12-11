// npm run tailnet: start Crunch Code and open it to your own devices over Tailscale (phone, tablet, laptop).
//   - with HTTPS on the tailnet (MagicDNS + HTTPS certificates): the server stays on 127.0.0.1 and
//     `tailscale serve` passes https://<this machine>.<tailnet>.ts.net/ to it. Tailnet only, never the
//     internet (that would be `tailscale funnel`, which this never runs). HTTPS also lets a phone use
//     the microphone.
//   - without HTTPS: the server listens on this machine's Tailscale address only (http://100.x.y.z:3939).
// The address is printed with a QR code for the phone's camera. Ctrl+C stops the server and takes the
// `tailscale serve` entry away again (only the one this started).
//   PORT=3940 npm run tailnet      # another port
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeQR, qrToTerminal } from './lib/qr.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.CRUNCH_PORT || process.env.PORT || 3939);
const say = (s = '') => console.log(s);
const fail = (s) => {
  console.error(`\n  ✗ ${s}\n`);
  process.exit(1);
};

// the tailscale command: on PATH, or where the installers put it
function findTailscale() {
  const candidates = [
    process.env.TAILSCALE_BIN,
    process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe') : null,
    process.platform === 'darwin' ? '/Applications/Tailscale.app/Contents/MacOS/Tailscale' : null,
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', ['tailscale'], { stdio: 'ignore' });
    return 'tailscale';
  } catch {
    return null;
  }
}
const ts = findTailscale();
if (!ts) fail('Tailscale が見つかりません。https://tailscale.com/download から入れて、ログインしてください。');
const run = (args) => execFileSync(ts, args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
const json = (args) => {
  try {
    return JSON.parse(run(args) || '{}');
  } catch {
    return null;
  }
};

const st = json(['status', '--json']);
if (!st || st.BackendState !== 'Running' || !st.Self) fail('Tailscale がつながっていません。Tailscale を起動してログインしてから、もう一度どうぞ。');
const dns = String(st.Self.DNSName || '').replace(/\.$/, '');
const ip4 = (st.Self.TailscaleIPs || []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
const https = !!dns && (st.CertDomains || []).includes(dns);

// HTTPS: someone else's `tailscale serve` on 443 is left alone
let serveOurs = false;
if (https) {
  const sv = json(['serve', 'status', '--json']) || {};
  const web = (sv.Web || {})[`${dns}:443`];
  const proxy = web && web.Handlers && web.Handlers['/'] && web.Handlers['/'].Proxy;
  if (proxy && !new RegExp(`^https?://(127\\.0\\.0\\.1|localhost):${PORT}/?$`).test(proxy)) fail(`https://${dns}/ はもう別のもの（${proxy}）に使われています。tailscale serve status で確かめてください。`);
}

const url = https ? `https://${dns}/` : `http://${ip4}:${PORT}/`;
const env = { ...process.env, PORT: String(PORT) };
const allowed = String(env.CRUNCH_ALLOWED_HOSTS || '').split(',').filter(Boolean);
if (https) allowed.push(dns, `${dns}:443`);
else {
  if (!ip4) fail('この機械の Tailscale のアドレスが分かりません。');
  env.HOST = ip4; // only the tailnet address: not the LAN, not the internet
  allowed.push(`${ip4}:${PORT}`);
}
env.CRUNCH_ALLOWED_HOSTS = [...new Set(allowed)].join(',');

// (a channel to the server: it says when it restarted itself, server/restart.js)
const server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], { cwd: ROOT, env, stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
let stopping = false;
let restartedTo = null;
server.on('message', (m) => {
  if (m && m.type === 'restarted') restartedTo = m.pid;
});
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  if (serveOurs) {
    try {
      run(['serve', '--https=443', 'off']);
      say('  ▶ tailscale serve: 止めました');
    } catch (err) {
      console.error(`  ✗ tailscale serve を止められませんでした: tailscale serve --https=443 off を打ってください (${err.message.split('\n')[0]})`);
    }
  }
  if (server.exitCode === null) server.kill();
  process.exit(code);
};
// the server restarted itself (server/restart.js): the new server runs on its own, on the same port. tailscale serve
// stays as it is, and this script ends without stopping anything
server.on('exit', (code) => {
  if (restartedTo) {
    stopping = true;
    say(`  ⟳ サーバーが自分で再起動しました（新しいサーバー: pid ${restartedTo}）。このウィンドウとは別に動いています。tailscale serve はそのまま。`);
    say('    新しいサーバーの出力は、データフォルダの logs/server-restart.log にあります。');
    process.exit(0);
  }
  stop(code || 0);
});
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

// wait until the server answers, then open it to the tailnet and show the way in
const ping = () =>
  new Promise((resolve) => {
    const req = http.get({ host: https ? '127.0.0.1' : ip4, port: PORT, path: '/', timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
for (let i = 0; i < 60 && !stopping; i++) {
  if (await ping()) break;
  await new Promise((r) => setTimeout(r, 500));
}
if (stopping) process.exit(0);
if (https) {
  try {
    run(['serve', '--bg', String(PORT)]);
    serveOurs = true;
  } catch (err) {
    console.error(`\n  ✗ tailscale serve が動きませんでした: ${(err.stderr || err.message || '').toString().trim().split('\n')[0]}`);
    stop(1);
  }
}
say('');
say(`  ◆ スマホ・タブレットから（Tailscale につながっている端末だけ）: ${url}`);
if (!https) say('    HTTPS にするには、Tailscale の管理画面で MagicDNS と HTTPS Certificates を有効にしてください（マイクは HTTPS でないと使えません）');
say('    カメラで読むと開きます。iPhone は共有ボタン →「ホーム画面に追加」で、アプリのように開けます。');
say('');
say(qrToTerminal(makeQR(url, 'M')));
say('');
say('  Ctrl+C で止めます（tailscale serve も一緒に止めます）');
