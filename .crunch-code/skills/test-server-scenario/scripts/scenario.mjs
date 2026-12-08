// Build a session state on a throwaway Crunch Code test server (mock model, its own data folder), then take
// screenshots with scripts/shot.mjs and/or run DOM checks in a headless browser. Everything this script starts is
// stopped by its remembered process ids at the end; the data folder is removed. Port 3939 is refused.
// Run it from the repository folder (or give --root).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HELP = `node <skill>/scripts/scenario.mjs [options] [-- <more scripts/shot.mjs options>]

Starts a test server (mock model), builds a session state, then shoots and/or checks.

State:
  --prompt <text>     the first turn's prompt (default "[skill-repeat] first": it stops at an approval = BOSS)
  --until <s>         wait for this before the next step: blocked (default), idle, none
  --queue <text>      add a queued prompt (repeatable, up to 3)
  --queue-files       add one queued prompt with a text file and an image attached (the FILES body)
  --steer <text>      add a steer (TELL NOW) while the turn runs
  --abort             stop the turn after the queue/steer are added, and wait until it has stopped

Checks:
  --shot              run scripts/shot.mjs --attach on this server, opened on the session (#<id>)
  --langs ja,en       languages to shoot (default ja,en)
  --out <dir>         where the PNG files go (needed with --shot; use your scratch folder)
  --name <base>       file names' start (default "scenario")
  -- <args>           more options for shot.mjs, e.g. -- --phone --desk --wait 1800 --click "#input"
  --check <file.mjs>  a module whose default export is async ({ E, page, sid, port, request, sleep, ok }) => {}
                      E(js) runs js in the page (returns its value); ok(cond, what) counts a failure

Other:
  --port <n>          the test server's port (default 3945; 3939 is refused)
  --root <dir>        the repository (default: the current folder)
  --dry-run           print what would happen; start nothing
  --help              this text
`;

export function parseArgs(argv) {
  const o = { prompt: '[skill-repeat] first', until: 'blocked', queue: [], files: false, steer: null, abort: false, shot: false, langs: ['ja', 'en'], out: null, name: 'scenario', shotArgs: [], check: null, port: 3945, root: process.cwd(), dry: false, help: false };
  const take = (i, name) => {
    if (argv[i + 1] == null || /^--/.test(argv[i + 1])) throw new Error(`${name} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      o.shotArgs = argv.slice(i + 1);
      break;
    } else if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--dry-run') o.dry = true;
    else if (a === '--prompt') o.prompt = take(i++, a);
    else if (a === '--until') o.until = take(i++, a);
    else if (a === '--queue') o.queue.push(take(i++, a));
    else if (a === '--queue-files') o.files = true;
    else if (a === '--steer') o.steer = take(i++, a);
    else if (a === '--abort') o.abort = true;
    else if (a === '--shot') o.shot = true;
    else if (a === '--langs') o.langs = take(i++, a).split(',').filter(Boolean);
    else if (a === '--out') o.out = path.resolve(take(i++, a));
    else if (a === '--name') o.name = take(i++, a);
    else if (a === '--check') o.check = path.resolve(take(i++, a));
    else if (a === '--port') o.port = Number(take(i++, a));
    else if (a === '--root') o.root = path.resolve(take(i++, a));
    else throw new Error(`unknown option ${a} (see --help)`);
  }
  if (o.help) return o;
  if (!['blocked', 'idle', 'none'].includes(o.until)) throw new Error('--until wants blocked, idle or none');
  if (o.queue.length + (o.files ? 1 : 0) > 3) throw new Error('the queue holds 3 prompts at most');
  if (o.port === 3939) throw new Error('port 3939 is the server in daily use: use another port (3945)');
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65535) throw new Error('--port wants a port number (1024–65535)');
  if (!o.langs.length || o.langs.some((l) => !['ja', 'en'].includes(l))) throw new Error('--langs wants ja and/or en');
  if (!/^[\w.-]+$/.test(o.name) || o.name.length > 40) throw new Error('--name wants 1-40 chars matching [A-Za-z0-9_.-]');
  if (o.shot && !o.out) throw new Error('--shot needs --out <dir> (your scratch folder)');
  if (o.out && isInsideDir(o.root, o.out)) throw new Error('--out must be outside the repository (use your scratch folder)');
  if (!o.shot && !o.check) throw new Error('give --shot and/or --check (else nothing is looked at)');
  if (o.check && !fs.existsSync(o.check)) throw new Error(`--check: no file ${o.check}`);
  if (!fs.existsSync(path.join(o.root, 'scripts', 'lib', 'testserver.mjs'))) throw new Error(`${o.root} is not the Crunch Code repository (run from it, or give --root)`);
  return o;
}

function realOrParent(p) {
  const abs = path.resolve(p);
  let cur = abs;
  const tail = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  const baseReal = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
  return path.join(baseReal, ...tail);
}
function isInsideDir(base, target) {
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = path.relative(norm(realOrParent(base)), norm(realOrParent(target)));
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

const body = (text) => ({ content: text, display: { text, info: { power: 0, mult: 1, lines: 0 } } });
// a queued prompt with a file and an image: the content the model reads + what the screen shows
const FILES = {
  content: [
    { type: 'text', text: 'with files\n\n<attachment name="notes.md" lines="2">\n# notes\nfix the TODO\n</attachment>' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' }, _name: 'screen.png' },
  ],
  display: { text: 'with files', info: { power: 0, mult: 1, lines: 0 }, attachments: [{ kind: 'file', name: 'notes.md', lines: 2 }, { kind: 'image', name: 'screen.png', w: 1, h: 1 }] },
};

function plan(o) {
  const s = [`start a test server on ${o.port} (mock model, a temp data folder)`, `new session; first turn: ${JSON.stringify(o.prompt)}`];
  if (o.until !== 'none') s.push(`wait until the session is ${o.until}`);
  for (const q of o.queue) s.push(`queue: ${JSON.stringify(q)}`);
  if (o.files) s.push('queue: one prompt with notes.md + screen.png attached');
  if (o.steer) s.push(`steer: ${JSON.stringify(o.steer)}`);
  if (o.abort) s.push('stop the turn; wait until it has stopped');
  if (o.shot) s.push(`shot.mjs --attach --hash <id> --lang ${o.langs.join('|')} --out ${o.out} ${o.shotArgs.join(' ')}`.trim());
  if (o.check) s.push(`DOM checks: ${o.check}`);
  s.push('stop the server and the browser (their own process ids), remove the temp folder');
  return s;
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(2);
  }
  if (o.help) return void process.stdout.write(HELP);
  plan(o).forEach((line, i) => console.log(`${i + 1}. ${line}`));
  if (o.dry) return void console.log('(dry run: nothing started)');

  const lib = (f) => import(pathToFileURL(path.join(o.root, 'scripts', 'lib', f)).href);
  const { keeper, request, startServer } = await lib('testserver.mjs');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const keep = keeper({ log: console.log });
  const scratchBase = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH) ? process.env.CRUNCH_SCRATCH : os.tmpdir();
  const world = fs.mkdtempSync(path.join(scratchBase, 'crunch-scenario-'));
  keep.dirs.add(world);
  const P = o.port;
  let server = null;
  let browser = null;
  let fails = 0;
  const ok = (cond, what) => {
    console.log(`${cond ? '✓' : '✗'} ${what}`);
    if (!cond) fails++;
  };
  const meta = async (id) => {
    const r = await request(P, 'GET', `/api/sessions/${id}`);
    if (!r || r.error || !r.session) throw new Error(`GET session failed: ${JSON.stringify(r).slice(0, 160)}`);
    return r.session;
  };
  const checkedReq = async (method, urlPath, payload) => {
    const r = await request(P, method, urlPath, payload);
    if (!r || r.error) throw new Error(`${method} ${urlPath} failed: ${JSON.stringify(r).slice(0, 160)}`);
    return r;
  };
  try {
    server = await startServer({ root: o.root, world, port: P, keep });
    const s = await checkedReq('POST', '/api/sessions', { workspace: server.ws });
    if (!s.id) throw new Error(`session missing id: ${JSON.stringify(s).slice(0, 160)}`);
    console.log(`session: ${s.id}`);
    await checkedReq('POST', `/api/sessions/${s.id}/turn`, body(o.prompt));
    if (o.until !== 'none') {
      let m = null;
      for (let i = 0; i < 75; i++) {
        m = await meta(s.id);
        if (o.until === 'blocked' ? m.state === 'blocked' : !m.running) break;
        await sleep(400);
      }
      if (o.until === 'blocked' ? m.state !== 'blocked' : m.running) throw new Error(`the session did not become ${o.until} (state ${m.state})`);
    }
    for (const q of o.queue) console.log('queue:', JSON.stringify(await checkedReq('POST', `/api/sessions/${s.id}/queue`, body(q))).slice(0, 160));
    if (o.files) console.log('queue:', JSON.stringify(await checkedReq('POST', `/api/sessions/${s.id}/queue`, FILES)).slice(0, 160));
    if (o.steer) console.log('steer:', JSON.stringify(await checkedReq('POST', `/api/sessions/${s.id}/steer`, body(o.steer))).slice(0, 160));
    if (o.abort) {
      await checkedReq('POST', `/api/sessions/${s.id}/abort`, {});
      for (let i = 0; i < 60 && (await meta(s.id)).running; i++) await sleep(300);
      await sleep(500);
    }
    const m = await meta(s.id);
    console.log('state:', JSON.stringify({ state: m.state, running: m.running, canSteer: m.canSteer, queue: (m.queue || []).map((q) => q.text.slice(0, 20)) }));

    if (o.shot) {
      fs.mkdirSync(o.out, { recursive: true });
      for (const lang of o.langs) {
        const args = [path.join(o.root, 'scripts', 'shot.mjs'), '--attach', '--port', String(P), '--hash', s.id, '--lang', lang, '--name', `${o.name}-${lang}`, '--out', o.out, ...o.shotArgs];
        const r = spawnSync(process.execPath, args, { cwd: o.root, encoding: 'utf8' });
        process.stdout.write(r.stdout || '');
        process.stderr.write(r.stderr || '');
        if (r.status !== 0) ok(false, `shot.mjs (${lang}) ended with ${r.status}`);
      }
    }
    if (o.check) {
      const { launchBrowser } = await lib('cdp.mjs');
      const check = (await import(pathToFileURL(o.check).href)).default;
      if (typeof check !== 'function') throw new Error('--check: the module has no default export function');
      browser = await launchBrowser({ group: process.platform !== 'win32' });
      if (!browser) throw new Error('No Chrome / Edge / Chromium found (set CHROME_PATH)');
      keep.track(browser.pid, 'browser', process.platform !== 'win32');
      const page = await browser.page({ width: 1440, height: 900 });
      try {
        await page.go(`http://127.0.0.1:${P}/#${s.id}`);
        await sleep(3000);
        const E = (js) => page.eval(js);
        await check({ E, page, sid: s.id, port: P, request, sleep, ok });
        for (const e of page.errors) ok(false, `page error: ${e}`);
      } finally {
        await page.send('Page.close').catch(() => {});
        page.close();
      }
    }
  } catch (e) {
    ok(false, e.message);
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
      keep.stop(browser.pid);
    }
    if (server) await keep.stopAndWait(server.pid);
    await keep.removeDir(world);
  }
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exitCode = fails ? 1 : 0;
}

// run only as a script, also when started through a link (the skills' folder of links, DATA_DIR/skill-links, is
// junctions on Windows): import.meta.url is the real path, process.argv[1] the path as given. Both are compared as
// real paths; on Windows letter case does not count
function startedAsScript() {
  if (!process.argv[1]) return false;
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const a = real(process.argv[1]);
  const b = real(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
if (startedAsScript()) await main();
