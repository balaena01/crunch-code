// One disposable home per standalone suite. Set this up before loading server modules.
import fs from 'node:fs';
import path from 'node:path';
import { keeper } from './testserver.mjs';
import { testPath } from './test-paths.mjs';

export function featureWorld(label, scratch = process.env.CRUNCH_SCRATCH) {
  if (!scratch || !path.isAbsolute(scratch)) throw new Error('Set CRUNCH_SCRATCH to an absolute test folder');
  const keep = keeper({ log: null });
  const dir = fs.mkdtempSync(path.join(scratch, label + '-'));
  keep.dirs.add(dir);
  // The browser helper needs a sibling of the temporary folder, never a child of it.
  const temp = path.join(dir, 'temp');
  const world = path.join(temp, 'world');
  const home = path.join(world, 'home');
  const data = path.join(world, 'data');
  // One new profile folder per run (scripts/search-web-test.mjs --ui creates it itself), outside the folder that must
  // be removed: on Windows the security software can lock a browser profile after the browser ends (scripts/lib/cdp.mjs).
  const profiles = path.join(scratch, '_test-browsers', path.basename(dir));
  fs.mkdirSync(path.dirname(profiles), { recursive: true });
  keep.dirs.add(profiles);
  fs.mkdirSync(home, { recursive: true });
  Object.assign(process.env, {
    TEMP: temp, TMP: temp, TMPDIR: temp, HOME: home, USERPROFILE: home,
    CRUNCH_DATA_DIR: data, CRUNCH_WORKSPACE: path.join(world, 'project'),
    CRUNCH_BROWSER_PROFILES: profiles,
    CRUNCH_PROVIDER: 'mock', CRUNCH_KERNEL_FETCH: 'off', CRUNCH_UPDATE_CHECK: 'off', CRUNCH_TEST_GOALS: 'off',
  });
  testPath(data);
  const cleanup = async () => {
    for (const pid of keep.live.keys()) await keep.stopAndWait(pid);
    await keep.removeDir(profiles); // tried, never required
    await keep.removeDir(dir);
    if (!fs.existsSync(dir)) return;
    // The browser also gets TEMP in this folder, and on Windows a file it made there can stay locked after it ends.
    // That must not fail suites whose checks all passed; anywhere else a folder left behind is still an error.
    if (process.platform === 'win32') console.warn(`warn: could not remove the temporary test folder (${path.basename(dir)}); it stays in the scratch folder`);
    else throw new Error('Could not remove the temporary test folder');
  };
  return { world, home, data, keep, cleanup };
}
