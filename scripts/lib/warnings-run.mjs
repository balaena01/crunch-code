// The child process of scripts/lib/warnings-checks.mjs runCorpus: judges the recorded warnings in its world.
//   node scripts/lib/warnings-run.mjs <rules|skills|all> <world folder> <corpus file>
// Its data folder (CRUNCH_DATA_DIR) is <world>/.crunch-code, given by the parent: test-env.mjs is imported first, so a
// folder that is not a test folder stops it before any server module loads. Prints one line: [{ id, hit }].
import './test-env.mjs';
import { checkDataDir } from './test-paths.mjs';
import { loadCorpus, placesOf, corpusChecks, judgeEntry, KINDS } from './warnings-checks.mjs';

const [which = 'all', base, file] = process.argv.slice(2);
const { DATA_DIR } = await import('../../server/settings.js');
await checkDataDir();
const places = placesOf(base, DATA_DIR);
const checks = await corpusChecks();
const out = [];
for (const e of loadCorpus(file).filter((x) => KINDS[which].includes(x.check))) {
  let hit;
  try {
    hit = judgeEntry(e, places, checks);
  } catch {
    hit = null;
  }
  out.push({ id: e.id, hit });
}
process.stdout.write(`${JSON.stringify(out)}\n`);
