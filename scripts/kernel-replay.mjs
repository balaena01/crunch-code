// Replay recorded runs into a fresh kernel: every move a RAID made (kept in <run>/kernel.jsonl) is sent
// again, in order, and every answer must be the same as the first time. The kernel is a pure function of
// the moves it was given, so a difference means the kernel or its build changed what it decides.
//
//   node scripts/kernel-replay.mjs                 every run in the data folder
//   node scripts/kernel-replay.mjs <file|run dir>  just these
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kernel } from '../server/kernel/index.js';

export async function replayFile(file) {
  const entries = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const k = await Kernel.open();
  if (!k) throw new Error('no kernel for this machine');
  const diffs = [];
  let moves = 0;
  try {
    for (const e of entries) {
      if (!e.res) continue; // never answered the first time (the kernel had died)
      const res = await k.send(e.line);
      moves++;
      if (JSON.stringify(res) !== JSON.stringify(e.res)) diffs.push({ line: e.line.replace(/\t/g, ' '), was: e.res, now: res });
    }
  } finally {
    k.close();
  }
  return { file, moves, diffs };
}

export function recordedRuns(dataDir) {
  const runs = path.join(dataDir, 'orchestrator', 'runs');
  if (!fs.existsSync(runs)) return [];
  return fs
    .readdirSync(runs)
    .map((id) => path.join(runs, id, 'kernel.jsonl'))
    .filter((f) => fs.existsSync(f));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { DATA_DIR } = await import('../server/settings.js');
  const args = process.argv.slice(2);
  const files = args.length ? args.map((a) => (fs.statSync(a).isDirectory() ? path.join(a, 'kernel.jsonl') : a)) : recordedRuns(DATA_DIR);
  let bad = 0;
  let total = 0;
  for (const f of files) {
    const r = await replayFile(f);
    total += r.moves;
    if (r.diffs.length) {
      bad++;
      console.log(`✗ ${f}: ${r.diffs.length} different answer(s), first: ${JSON.stringify(r.diffs[0])}`);
    }
  }
  console.log(`${bad ? '✗' : 'ok  '} replay: ${files.length} run(s), ${total} moves, ${bad} different`);
  process.exit(bad ? 1 : 0);
}
