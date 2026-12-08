// Screenshots of the character studio (GUILD → CHARACTERS and a character's own session) on a throwaway test
// server. It starts the server (fake AIs, a temp data folder) with the repository's scripts/lib/testserver.mjs,
// makes characters of your own over the API (POST /api/characters, optionally a reference PNG), then runs the
// repository's scripts/shot.mjs --attach twice per language: the CHARACTERS tab and the studio (#<session id>).
// Everything it started is stopped by its remembered process ids; the temp folder is removed. 3939 is refused.
// Run it from the repository folder (or give --root).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HELP = `node studio-shot.mjs --out <dir> [options] [-- <more scripts/shot.mjs options>]

Shoots GUILD → CHARACTERS and the studio of a character of your own, on a test server of its own.

  --out <dir>        where the PNG files go (required; use your scratch folder, not the repository)
  --char <name>      a character to make (repeatable; default one: "テストキャラ"). The first one's studio is shot
  --ref <file.png>   add this PNG as the first character's reference image
  --only list|studio shoot only the CHARACTERS tab or only the studio (default both)
  --langs ja,en      languages (default ja,en)
  --name <base>      file names' start (default "chara"): chara-list-ja-desk.png, chara-studio-ja-desk.png …
  --port <n>         the test server's port (default 3946; 3939 is refused)
  --root <dir>       the repository (default: the current folder)
  --dry-run          print the steps; start nothing
  --help             this text
  -- <args>          more shot.mjs options, e.g. -- --phone --desk --wait 2000

Output: one PNG path per line (from shot.mjs), then "done" or "N failed" (exit code 1).
`;

export function parseArgs(argv) {
  const o = { out: null, chars: [], ref: null, only: 'both', langs: ['ja', 'en'], name: 'chara', port: 3946, root: process.cwd(), dry: false, help: false, shotArgs: [] };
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
    else if (a === '--out') o.out = path.resolve(take(i++, a));
    else if (a === '--char') o.chars.push(take(i++, a));
    else if (a === '--ref') o.ref = path.resolve(take(i++, a));
    else if (a === '--only') o.only = take(i++, a);
    else if (a === '--langs') o.langs = take(i++, a).split(',').filter(Boolean);
    else if (a === '--name') o.name = take(i++, a);
    else if (a === '--port') o.port = Number(take(i++, a));
    else if (a === '--root') o.root = path.resolve(take(i++, a));
    else throw new Error(`unknown option ${a} (see --help)`);
  }
  if (o.help) return o;
  if (!o.chars.length) o.chars.push('テストキャラ');
  if (!o.out) throw new Error('--out <dir> is needed (your scratch folder)');
  if (!['both', 'list', 'studio'].includes(o.only)) throw new Error('--only wants list or studio');
  if (o.port === 3939) throw new Error('port 3939 is the server in daily use: use another port (3946)');
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65535) throw new Error('--port wants a port number (1024–65535)');
  if (!o.langs.length || o.langs.some((l) => !['ja', 'en'].includes(l))) throw new Error('--langs wants ja and/or en');
  if (o.ref && !/\.png$/i.test(o.ref)) throw new Error('--ref wants a .png file');
  if (o.ref && !fs.existsSync(o.ref)) throw new Error(`--ref: no file ${o.ref}`);
  if (!fs.existsSync(path.join(o.root, 'scripts', 'shot.mjs'))) throw new Error(`${o.root} is not the Crunch Code repository (run from it, or give --root)`);
  const real = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = path.relative(cmp(real(o.root)), cmp(real(o.out)));
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) {
    throw new Error('--out must be outside the repository (use your scratch folder)');
  }
  return o;
}

function shots(o, sid) {
  const list = [];
  for (const lang of o.langs) {
    if (o.only !== 'studio') list.push({ lang, what: 'list', args: ['--query', 'guild=characters', '--wait', '.gd-char', '--name', `${o.name}-list-${lang}`] });
    if (o.only !== 'list') list.push({ lang, what: 'studio', args: ['--hash', sid, '--wait', '.st-head', '--name', `${o.name}-studio-${lang}`] });
  }
  return list;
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
  const steps = [
    `start a test server on ${o.port} (fake AIs, a temp data folder)`,
    ...o.chars.map((c) => `make a character: ${JSON.stringify(c)}`),
    ...(o.ref ? [`add the reference image ${path.basename(o.ref)} to the first character`] : []),
    ...shots(o, '<session id>').map((s) => `shot.mjs --attach --lang ${s.lang} ${s.args.join(' ')} --out ${o.out} ${o.shotArgs.join(' ')}`.trim()),
    'stop the server (its own process id), remove the temp folder',
  ];
  steps.forEach((s, i) => console.error(`${i + 1}. ${s}`));
  if (o.dry) return void console.log('(dry run: nothing started)');

  const { keeper, request, startServer } = await import(pathToFileURL(path.join(o.root, 'scripts', 'lib', 'testserver.mjs')).href);
  const keep = keeper({ log: console.error });
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-studio-shot-'));
  keep.dirs.add(world);
  let server = null;
  let fails = 0;
  try {
    server = await startServer({ root: o.root, world, port: o.port, keep });
    let first = null;
    for (const name of o.chars) {
      const r = await request(o.port, 'POST', '/api/characters', { name });
      if (!r || !r.session) throw new Error(`could not make ${name}: ${JSON.stringify(r).slice(0, 200)}`);
      console.error(`character: ${r.character.id} (session ${r.session.id})`);
      first = first || r;
    }
    if (o.ref) {
      const dataUrl = `data:image/png;base64,${fs.readFileSync(o.ref).toString('base64')}`;
      const d = await request(o.port, 'POST', `/api/characters/${first.character.id}/refs`, { name: path.basename(o.ref), dataUrl });
      if (!d || !(Number(d.refs) >= 1)) throw new Error(`the reference image was not stored: ${JSON.stringify(d).slice(0, 200)}`);
    }
    fs.mkdirSync(o.out, { recursive: true });
    for (const s of shots(o, first.session.id)) {
      const args = [path.join(o.root, 'scripts', 'shot.mjs'), '--attach', '--port', String(o.port), '--lang', s.lang, '--out', o.out, ...s.args, ...o.shotArgs];
      const r = spawnSync(process.execPath, args, { cwd: o.root, encoding: 'utf8' });
      process.stdout.write(r.stdout || '');
      process.stderr.write(r.stderr || '');
      if (r.status !== 0) {
        console.log(`✗ shot.mjs (${s.what}, ${s.lang}) ended with ${r.status}`);
        fails++;
      }
    }
  } catch (e) {
    console.log(`✗ ${e.message}`);
    fails++;
  } finally {
    if (server) await keep.stopAndWait(server.pid);
    await keep.removeDir(world);
  }
  console.log(fails ? `${fails} failed` : 'done');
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
