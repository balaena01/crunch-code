#!/usr/bin/env node
// Checks the LAN sign-in of Crunch Code (server/signin.js) in one run, against throwaway servers only:
//   checks  scripts/lib/signin-checks.mjs (unit + its own LAN test server), alone, in a child process with a temporary
//           CRUNCH_DATA_DIR. One PASS/FAIL row per check
//   shots   a test server opened to the LAN (HOST=0.0.0.0, CRUNCH_ALLOWED_HOSTS=<LAN address>:<port>), then
//           npm run shot --attach: /signin (?preview) and OPTIONS → DATA with the token and the QR code shown,
//           on the phone and the desktop
//   qr      on the same server, a headless browser opens the QR code's URL from the LAN address: a wrong token stays on
//           /signin, the right one opens the app, a reload stays signed in, a new token sends the page back to /signin,
//           the new token's QR code signs in again. One PASS/FAIL row per value
// The server it starts is stopped by the process id it got when it started it, and its data folder is removed.
// Port 3939 (the server in daily use) is refused. No model is called. Tokens are never printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HELP = `usage: node lan-signin.mjs --repo <crunch-code folder> [options]

  --repo <dir>      the Crunch Code repository (required)
  --port <n>        the LAN test server's port (default 3982; 3939 is refused)
  --only <list>     some of checks,shots,qr (default: all three)
  --out <dir>       where the PNG files go (default: a new folder in the system temp folder)
  --lang ja|en      the screens' language (default ja)
  --dry-run         print what would run and stop (starts nothing)
  --help            this text

Output: one row per check ("PASS"/"FAIL"), the PNG paths, then "summary: ..." with the counts.
Exit code: 0 all passed, 1 a check failed or a step stopped, 2 bad options.`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const home = os.homedir();
const clean = (s) => String(s).split(home).join('~').replace(/\s+/g, ' ');

// ── child mode: run signin-checks.mjs alone (CRUNCH_DATA_DIR must be set before the server modules load) ──
if (process.argv[2] === '--child-checks') {
  const repo = process.argv[3];
  const lib = await import(pathToFileURL(path.join(repo, 'scripts', 'lib', 'signin-checks.mjs')).href);
  const rows = [];
  const check = (ok, msg) => rows.push({ ok: !!ok, msg: clean(msg) });
  try {
    await lib.signinUnitChecks({ check });
    await lib.signinServerChecks({ check });
  } catch (err) {
    rows.push({ ok: false, msg: `stopped: ${clean(err && err.stack ? err.stack.split('\n')[0] : err)}` });
  }
  process.stdout.write(JSON.stringify(rows));
  process.exit(0);
}

// ── options ──
const o = { repo: '', port: 3982, only: ['checks', 'shots', 'qr'], out: '', lang: 'ja', dry: false };
const argv = process.argv.slice(2);
try {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} wants a value`);
      return argv[++i];
    };
    if (a === '--help' || a === '-h') {
      console.log(HELP);
      process.exit(0);
    } else if (a === '--repo') o.repo = path.resolve(take());
    else if (a === '--port') o.port = Number(take());
    else if (a === '--only') o.only = take().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out') o.out = path.resolve(take());
    else if (a === '--lang') o.lang = take();
    else if (a === '--dry-run') o.dry = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (!o.repo || !fs.existsSync(path.join(o.repo, 'scripts', 'lib', 'signin-checks.mjs'))) throw new Error('--repo wants the Crunch Code folder (scripts/lib/signin-checks.mjs not found)');
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65535) throw new Error('--port wants a port number (1024-65535)');
  if (o.port === 3939) throw new Error('port 3939 is the server in daily use: use another port');
  if (!o.only.length || o.only.some((s) => !['checks', 'shots', 'qr'].includes(s))) throw new Error('--only wants one or more of checks, shots, qr');
  if (!['ja', 'en'].includes(o.lang)) throw new Error('--lang wants ja or en');
} catch (err) {
  console.error(`lan-signin: ${err.message}\n\n${HELP}`);
  process.exit(2);
}

const TAILNET_IP = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const lanAddress = () => {
  const a = Object.values(os.networkInterfaces())
    .flat()
    .find((x) => x && !x.internal && x.family === 'IPv4' && !TAILNET_IP.test(x.address) && !/^169\.254\./.test(x.address));
  return a ? a.address : '';
};
const ip = lanAddress();
const needServer = o.only.includes('shots') || o.only.includes('qr');
const needOut = o.only.includes('shots');
const tmpRoot = process.env.CRUNCH_SCRATCH ? path.resolve(process.env.CRUNCH_SCRATCH) : os.tmpdir();
const out = o.out || (needOut && !o.dry ? (fs.mkdirSync(tmpRoot, { recursive: true }), fs.mkdtempSync(path.join(tmpRoot, 'crunch-lan-signin-'))) : '');

if (o.dry) {
  console.log(`steps: ${o.only.join(', ')}`);
  console.log(`checks: node <this script> --child-checks <repo> (CRUNCH_DATA_DIR = a new temp folder)`);
  console.log(`server: port ${o.port}, HOST=0.0.0.0, CRUNCH_ALLOWED_HOSTS=${ip ? '<LAN address>' : '(no LAN address: shots and qr are skipped)'}:${o.port}`);
  console.log(`shots: node scripts/shot.mjs --attach --port ${o.port} --phone --desk --lang ${o.lang} (/signin?preview, ?options=data + 2 clicks)`);
  console.log('qr: wrong token, QR token, reload, rotate, fresh QR token');
  console.log('dry run: nothing started');
  process.exit(0);
}

let pass = 0;
let fail = 0;
const row = (ok, name, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${clean(detail).slice(0, 220)}` : ''}`);
};

let activeChild = null;
const runNode = (args, env = {}) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd: o.repo, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    activeChild = p;
    let so = '';
    let se = '';
    p.stdout.on('data', (c) => (so += c));
    p.stderr.on('data', (c) => (se += c));
    p.on('error', (err) => { activeChild = null; resolve({ code: 1, so, se: `${se}\n${err.message}` }); });
    p.on('close', (code) => { activeChild = null; resolve({ code, so, se }); });
  });

// a POST from this PC carries the page pass, as from the page (the repository's scripts/lib/page-pass.mjs)
const post = async (port, p) => {
  const pp = await import(pathToFileURL(path.join(o.repo, 'scripts', 'lib', 'page-pass.mjs')).href);
  const pass = await pp.passFor(port);
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', timeout: 15000, headers: { 'Content-Type': 'application/json', ...pp.passHeaders(pass) } }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) return reject(new Error(`POST ${p} -> HTTP ${res.statusCode}: ${b.slice(0, 120)}`));
        try {
          resolve(JSON.parse(b));
        } catch {
          resolve({});
        }
      });
    });
    r.on('timeout', () => r.destroy(new Error(`POST ${p} timed out`)));
    r.on('error', reject);
    r.end('{}');
  });
};

// ── 1. checks ──
if (o.only.includes('checks')) {
  console.log('== checks (scripts/lib/signin-checks.mjs)');
  fs.mkdirSync(tmpRoot, { recursive: true });
  const data = fs.mkdtempSync(path.join(tmpRoot, 'crunch-signin-data-'));
  let r;
  const onSigChecks = () => {
    try { activeChild?.kill(); } catch {}
    try { fs.rmSync(data, { recursive: true, force: true }); } catch {}
    process.exit(1);
  };
  process.once('SIGINT', onSigChecks);
  process.once('SIGTERM', onSigChecks);
  try {
    r = await runNode([fileURLToPath(import.meta.url), '--child-checks', o.repo], { CRUNCH_DATA_DIR: data });
  } finally {
    process.removeListener('SIGINT', onSigChecks);
    process.removeListener('SIGTERM', onSigChecks);
    try { fs.rmSync(data, { recursive: true, force: true }); } catch {}
  }
  let rows = null;
  try {
    rows = JSON.parse(r.so);
  } catch {
    row(false, 'signin-checks ran', `exit ${r.code}: ${r.se.split('\n').filter(Boolean).slice(-3).join(' / ')}`);
  }
  for (const x of rows || []) row(x.ok, x.msg.slice(0, 160), x.ok ? '' : x.msg.slice(160));
}

// ── 2-3. the LAN test server, shots, qr ──
if (needServer && !ip) console.log('== shots / qr skipped: this PC has no LAN address (IPv4, not Tailscale)');
if (needServer && ip) {
  const tsUrl = pathToFileURL(path.join(o.repo, 'scripts', 'lib', 'testserver.mjs')).href;
  const { keeper, startServer } = await import(tsUrl);
  const keep = keeper({ log: null });
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-lan-world-'));
  keep.dirs.add(world);
  let srv = null;
  let browser = null;
  const stopAll = async () => {
    if (activeChild) { try { activeChild.kill(); } catch {} activeChild = null; }
    if (browser) {
      const b = browser;
      browser = null;
      await b.close().catch(() => {});
      keep.stop(b.pid);
    }
    if (srv) await keep.stopAndWait(srv.pid);
    srv = null;
    await keep.removeDir(world);
  };
  const onSig = async () => {
    await stopAll();
    process.exit(1);
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);
  try {
    srv = await startServer({ root: o.repo, world, port: o.port, keep, env: { HOST: '0.0.0.0', CRUNCH_ALLOWED_HOSTS: `${ip}:${o.port}` } });
    console.log(`== LAN test server ready: port ${o.port} (pid ${srv.pid})`);

    if (o.only.includes('shots')) {
      console.log('== shots');
      const base = [path.join(o.repo, 'scripts', 'shot.mjs'), '--attach', '--port', String(o.port), '--phone', '--desk', '--lang', o.lang, '--out', out];
      const jobs = [
        { name: 'signin', args: ['--path', '/signin', '--query', 'preview', '--name', 'signin'] },
        { name: 'options-signin', args: ['--query', 'options=data', '--click', '.opt-signin-row .chip', '--click', '.opt-signin div.opt-signin-row:nth-of-type(2) .chip', '--wait', '2000', '--name', 'options-signin'] },
      ];
      for (const j of jobs) {
        const r = await runNode([...base, ...j.args]);
        const pngs = r.so.split('\n').filter((l) => /\.png\s*$/i.test(l));
        const errs = r.so.split('\n').filter((l) => /page error:/.test(l));
        const missed = r.se.split('\n').filter((l) => /no such element/.test(l));
        row(r.code === 0 && pngs.length === 2 && !errs.length && !missed.length, `shot ${j.name}: ${pngs.length} PNG`, [...errs, ...missed, r.code ? `exit ${r.code}` : ''].filter(Boolean).join(' / '));
        for (const p of pngs) console.log(`      ${p.trim()}`);
      }
    }

    if (o.only.includes('qr')) {
      console.log('== qr (from the LAN address, headless browser)');
      const { launchBrowser } = await import(pathToFileURL(path.join(o.repo, 'scripts', 'lib', 'cdp.mjs')).href);
      const b = await launchBrowser();
      if (!b) row(false, 'qr: a browser (Chrome / Edge) was found');
      else {
        browser = b;
        keep.track(b.pid, 'browser');
        const at = `http://${ip}:${o.port}`;
        const inApp = `!document.getElementById('tok') && !!document.querySelector('#input, #btn-send')`;
        try {
          const page = await b.page({ width: 390, height: 844, mobile: true });
          const token = (await post(o.port, '/api/signin/show')).token || '';
          row(!!token, 'qr: /api/signin/show gives a token (from this PC)');
          await page.go(`${at}/signin#wrong-${'z'.repeat(40)}`);
          await sleep(2500);
          row(await page.eval(`!!document.getElementById('tok') && location.pathname === '/signin' && location.hash === ''`), 'qr: a wrong token stays on /signin, the hash is removed', await page.eval(`(document.getElementById('msg')||{}).textContent||''`));
          await page.go(`${at}/signin#${token}`);
          await sleep(4000);
          row((await page.eval('location.pathname')) === '/', 'qr: the QR token opens the app at /');
          row(await page.eval(inApp), 'qr: the app is loaded (no sign-in field)');
          row(!(await page.eval(`location.hash.includes(${JSON.stringify(token)})`)), 'qr: the token is not left in the address');
          row(await page.eval(`!document.cookie.includes('crunch_signin')`), 'qr: the sign-in cookie is hidden from the page (HttpOnly)');
          await page.go(`${at}/`);
          await sleep(2500);
          row(await page.eval(inApp), 'qr: a reload stays signed in');
          await post(o.port, '/api/signin/rotate');
          await page.go(`${at}/`);
          await sleep(2500);
          row(await page.eval(`!!document.getElementById('tok')`), 'qr: after a new token the page goes back to /signin');
          const fresh = (await post(o.port, '/api/signin/show')).token || '';
          await page.go('about:blank');
          await page.go(`${at}/signin#${fresh}`);
          await sleep(4000);
          row((await page.eval('location.pathname')) === '/' && (await page.eval(inApp)), "qr: the new token's QR code signs in again");
          row(!(await page.eval(`location.hash.includes(${JSON.stringify(fresh)})`)), 'qr: the new token is not left in the address');
        } catch (err) {
          row(false, 'qr: the browser steps ran', err.message);
        } finally {
          browser = null;
          await b.close();
          keep.stop(b.pid);
        }
      }
    }
  } catch (err) {
    row(false, 'LAN test server steps ran', err.message);
  } finally {
    process.removeListener('SIGINT', onSig);
    process.removeListener('SIGTERM', onSig);
    await stopAll();
    console.log('== LAN test server stopped');
  }
}

console.log(`summary: ${pass} passed, ${fail} failed${out && o.only.includes('shots') ? `, shots in ${out}` : ''}`);
process.exit(fail ? 1 : 0);
