// The session store's checks alone (scripts/lib/session-store-checks.mjs). server-test.js runs the unit ones with the
// others.
//   node scripts/session-store-test.mjs            server/session-files.js and server/session-disk.js in temp folders
//   node scripts/session-store-test.mjs --server   also the real server: test servers on port 3946 with data folders of
//                                                  their own (the mock model, the fake CLIs)
//   … --server --old-root <dir>   also back to an older version and forward again: <dir> is a copy of an older commit
//                                 (e.g. git archive HEAD, unpacked in a scratch folder)
// FIRST: a data folder of this test's own (scripts/lib/test-env.mjs), before a server module (GameMaster's carryFor)
// is loaded
import './lib/test-env.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sessionStoreUnitChecks, sessionStoreServerChecks, sessionStoreRollbackChecks, sessionStoreStats } from './lib/session-store-checks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const check = (ok, msg) => !ok && failures.push(msg);
await sessionStoreUnitChecks({ check });
if (process.argv.includes('--server')) await sessionStoreServerChecks({ check, root: ROOT });
const oldAt = process.argv.indexOf('--old-root');
if (oldAt > 0 && process.argv[oldAt + 1]) await sessionStoreRollbackChecks({ check, root: ROOT, oldRoot: path.resolve(process.argv[oldAt + 1]) });
if (failures.length) {
  console.error(`✗ ${failures.length} of ${sessionStoreStats.checks} session store check(s) failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`✓ session store checks passed (${sessionStoreStats.checks} checks)`);
