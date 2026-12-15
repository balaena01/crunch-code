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
  fs.mkdirSync(home, { recursive: true });
  Object.assign(process.env, {
    TEMP: temp, TMP: temp, TMPDIR: temp, HOME: home, USERPROFILE: home,
    CRUNCH_DATA_DIR: data, CRUNCH_WORKSPACE: path.join(world, 'project'),
    CRUNCH_BROWSER_PROFILES: path.join(dir, 'profiles'),
    CRUNCH_PROVIDER: 'mock', CRUNCH_KERNEL_FETCH: 'off', CRUNCH_UPDATE_CHECK: 'off', CRUNCH_TEST_GOALS: 'off',
  });
  testPath(data);
  const cleanup = async () => {
    for (const pid of keep.live.keys()) await keep.stopAndWait(pid);
    await keep.removeDir(dir);
    if (fs.existsSync(dir)) throw new Error('Could not remove the temporary test folder');
  };
  return { world, home, data, keep, cleanup };
}
