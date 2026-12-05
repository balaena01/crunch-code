// A test process's data folder (docs/testing.md "テストのデータフォルダ"). Import this FIRST in every test that loads
// server modules, before any other import: static imports run in the order they are written, so CRUNCH_DATA_DIR is
// set here before server/settings.js reads it (DATA_DIR is read once, when that module loads; every later import,
// static or dynamic, keeps it). CRUNCH_DATA_DIR already set to a test folder (scripts/lib/test-paths.mjs notTestDir)
// is kept; anything else, or nothing, becomes a new folder in the system temp folder. After the server modules load,
// the test calls checkDataDir() (test-paths.mjs): a run whose DATA_DIR is not that folder stops before it writes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { notTestDir, mustBeTestDir } from './test-paths.mjs';

const given = process.env.CRUNCH_DATA_DIR;
let made = '';
if (!given || notTestDir(given)) {
  made = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-code-data-'));
  process.env.CRUNCH_DATA_DIR = made;
}
export const TEST_DATA_DIR = mustBeTestDir(process.env.CRUNCH_DATA_DIR, 'CRUNCH_DATA_DIR');
// a folder made here and left empty (the test kept its own): removed at the end
process.on('exit', () => {
  if (!made) return;
  try {
    fs.rmdirSync(made);
  } catch {
    /* not empty, or gone: the test's own clean-up decides */
  }
});
