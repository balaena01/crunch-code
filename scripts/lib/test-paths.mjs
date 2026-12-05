// Where a test may write (docs/testing.md "テストのデータフォルダ"): a folder in the system temp folder that is not,
// does not hold and is not inside the person's own data folder (~/.crunch-code), except that data folder's scratch
// folders (a screen check sets TEMP there). No side effect on import: scripts/lib/test-env.mjs picks the folder.
//   notTestDir(dir)          → '' when a test may use it, else why not
//   testPath(p)              → p, or throws: a check calls it before it removes or writes a path from the data folder
//   mustBeTestDir(dir, what) → dir, or stops the process (exit 3) with the reason, before anything is written
//   checkDataDir()           → the data folder server/settings.js decided (DATA_DIR), or stops the process: called
//                              once the server modules are loaded (a module loaded before scripts/lib/test-env.mjs
//                              would have read ~/.crunch-code, and every later import keeps that value)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WIN = process.platform === 'win32';
const norm = (p) => {
  const s = path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, '');
  return WIN ? s.toLowerCase() : s;
};
// the path as written and, when it (or the nearest folder above it) exists, where it really is (a link, 8.3 names)
function forms(p) {
  const out = new Set([norm(p)]);
  let at = path.resolve(String(p));
  const rest = [];
  for (let i = 0; i < 64; i++) {
    try {
      out.add(norm(path.join(fs.realpathSync.native(at), ...rest)));
      break;
    } catch {
      const up = path.dirname(at);
      if (up === at) break;
      rest.unshift(path.basename(at));
      at = up;
    }
  }
  return [...out];
}
const within = (a, b) => a === b || a.startsWith(`${b}/`);
const anyWithin = (p, dir) => forms(p).some((a) => forms(dir).some((b) => within(a, b)));

// the person's own data folder: where server/settings.js goes with no CRUNCH_DATA_DIR (os.homedir() is read each
// time: a check that points HOME / USERPROFILE elsewhere gets that home's folder)
export const userDataDir = () => path.join(os.homedir(), '.crunch-code');

export function notTestDir(dir) {
  if (!dir || typeof dir !== 'string') return 'no folder given';
  const user = userDataDir();
  if (anyWithin(user, dir)) return `it is, or holds, your own data folder ${user}`;
  if (anyWithin(dir, user) && !anyWithin(dir, path.join(user, 'scratch'))) return `it is inside your own data folder ${user}`;
  if (!anyWithin(dir, os.tmpdir())) return `it is not in the system temp folder ${os.tmpdir()}`;
  return '';
}

export function testPath(p) {
  const why = notTestDir(p);
  if (why) throw new Error(`a test refused to remove or write ${p}: ${why}`);
  return p;
}

export function mustBeTestDir(dir, what = 'the data folder') {
  const why = notTestDir(dir);
  if (!why) return dir;
  process.stderr.write(`STOP: ${what} is ${dir}, not a test data folder: ${why}. Nothing was written. A test process imports scripts/lib/test-env.mjs first (docs/testing.md).\n`);
  process.exit(3);
}

export async function checkDataDir(settingsUrl = new URL('../../server/settings.js', import.meta.url).href) {
  const { DATA_DIR } = await import(settingsUrl);
  mustBeTestDir(DATA_DIR, 'server/settings.js DATA_DIR');
  const env = process.env.CRUNCH_DATA_DIR;
  if (!env || norm(env) !== norm(DATA_DIR)) {
    process.stderr.write(`STOP: server/settings.js DATA_DIR (${DATA_DIR}) is not CRUNCH_DATA_DIR (${env || 'unset'}): a server module was loaded before the test's data folder was set. Nothing was written.\n`);
    process.exit(3);
  }
  return DATA_DIR;
}
