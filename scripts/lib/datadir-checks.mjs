// The test's data folder (docs/testing.md "テストのデータフォルダ"; scripts/lib/test-env.mjs, test-paths.mjs).
// 2026-12-06: a test process once read ~/.crunch-code (a server module loaded before CRUNCH_DATA_DIR was set) and a
// GameMaster check removed the user's instructions.md. These checks use child processes whose home is a throwaway
// folder (HOME and USERPROFILE point at it, CRUNCH_DATA_DIR unset), so the real data folder is never in reach:
//   - settings.js loaded before test-env.mjs, then GameMaster's unit checks started: the run stops (exit 3) with
//     that home's .crunch-code untouched
//   - test-env.mjs first: a new folder in the temp folder, also over an inherited CRUNCH_DATA_DIR that is not a test
//     folder
// and, in this process: the user's real instructions.md path is refused by testPath (the file is never opened), and a
// test server whose world is outside the temp folder does not start (nothing is made).
//   await dataDirChecks({ check, tmp })   (tmp: a temp folder for the probe scripts)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { testPath } from './test-paths.mjs';
import { startServer, keeper } from './testserver.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const J = (v) => JSON.stringify(v);

export async function dataDirChecks({ check, tmp }) {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-fake-home-'));
  const fakeData = path.join(fakeHome, '.crunch-code');
  const fakeRules = path.join(fakeData, 'gamemaster', 'instructions.md');
  fs.mkdirSync(path.dirname(fakeRules), { recursive: true });
  fs.writeFileSync(fakeRules, '- the user rule that must stay\n');
  const url = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
  const probe = (name, lines) => {
    const f = path.join(tmp, `datadir-${name}.mjs`);
    fs.writeFileSync(f, lines.join('\n'));
    const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome };
    delete env.CRUNCH_DATA_DIR;
    if (name === 'inherited') env.CRUNCH_DATA_DIR = fakeData;
    try {
      return { status: 0, out: execFileSync(process.execPath, [f], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }), err: '' };
    } catch (e) {
      return { status: e.status, out: String(e.stdout || ''), err: String(e.stderr || '') };
    }
  };
  // every file and folder under dir, with its size (readdirSync's recursive needs Node 20: walked here)
  const filesIn = (dir) => {
    const out = [];
    const walk = (d, rel) => {
      for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          out.push(`${r}/`);
          walk(path.join(d, e.name), r);
        } else out.push(`${r} ${fs.statSync(path.join(d, e.name)).size}`);
      }
    };
    walk(dir, '');
    return out.sort();
  };
  try {
    const before = filesIn(fakeData);
    const late = probe('late', [
      `import { DATA_DIR } from ${J(url('server/settings.js'))}; // loaded first: the (fake) home's .crunch-code`,
      `import ${J(url('scripts/lib/test-env.mjs'))}; // too late for settings.js`,
      `const { gmUnitChecks } = await import(${J(url('scripts/lib/gm-checks.mjs'))});`,
      `console.log('loaded ' + DATA_DIR);`,
      'await gmUnitChecks({ check: () => {} });',
      "console.log('CHECKS RAN');",
    ]);
    const after = filesIn(fakeData);
    const kept = fs.readFileSync(fakeRules, 'utf8') === '- the user rule that must stay\n';
    check(late.status === 3 && /STOP: server\/settings\.js DATA_DIR/.test(late.err) && /your own data folder/.test(late.err) && !late.out.includes('CHECKS RAN') && kept && J(after) === J(before), `a server module loaded before the test's data folder: the run stops before a check writes, that home's data folder untouched (exit ${late.status}; ${late.err.trim().slice(0, 160)}; files ${J(after)})`);
    const last = (r) => {
      try {
        return JSON.parse(r.out.trim().split('\n').pop());
      } catch {
        return null;
      }
    };
    const lines = [`import ${J(url('scripts/lib/test-env.mjs'))};`, `import { DATA_DIR } from ${J(url('server/settings.js'))};`, `import { checkDataDir } from ${J(url('scripts/lib/test-paths.mjs'))};`, 'await checkDataDir();', 'console.log(JSON.stringify({ DATA_DIR }));'];
    const first = last(probe('first', lines));
    const inherited = last(probe('inherited', lines));
    const low = (p) => path.resolve(p).toLowerCase();
    const inTemp = (d) => !!d && low(d.DATA_DIR).startsWith(low(os.tmpdir())) && !low(d.DATA_DIR).startsWith(low(fakeHome));
    check(inTemp(first) && inTemp(inherited) && J(filesIn(fakeData)) === J(before), `test-env.mjs first: a new folder in the temp folder, also over an inherited CRUNCH_DATA_DIR of the home's data folder (${J({ first, inherited })})`);
    let refused = '';
    try {
      testPath(path.join(os.homedir(), '.crunch-code', 'gamemaster', 'instructions.md'));
    } catch (e) {
      refused = e.message;
    }
    const outside = path.join(path.dirname(ROOT), `crunch-not-temp-${process.pid}`);
    let notStarted = '';
    try {
      await startServer({ root: ROOT, world: outside, port: 3998, keep: keeper({ log: null }) });
    } catch (e) {
      notStarted = e.message;
    }
    check(/your own data folder/.test(refused) && /must be a test folder/.test(notStarted) && !fs.existsSync(outside), `testPath refuses the user's instructions.md (never opened); a test server whose world is outside the temp folder does not start and makes nothing (${refused.slice(0, 90)} | ${notStarted.slice(0, 90)})`);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
}
