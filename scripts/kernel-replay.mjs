// Replay recorded runs into a fresh kernel: every operation a RAID or a Swarm sent (kept in <run>/kernel.jsonl) is sent
// again, in order, and every answer must match when both kernels have the same version.
//
//   node scripts/kernel-replay.mjs                 every run in the data folder
//   node scripts/kernel-replay.mjs <file|run dir>  just these
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kernel } from '../server/kernel/index.js';

export async function replayFile(file) {
  const entries = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const version = entries[0]?.kernelVersion;
  if (!version) return { file, moves: 0, diffs: [], skipped: 'no recorded kernel version' };
  const k = await Kernel.open();
  if (!k) throw new Error('no kernel for this machine');
  const diffs = [];
  let moves = 0;
  try {
    if (version !== k.info.version) {
      return { file, moves, diffs, skipped: `recorded kernel ${version}, current kernel ${k.info.version}` };
    }
    for (const e of entries.slice(1)) {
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

// RAID runs (orchestrator/runs), Swarm runs (swarm/runs), and LAB runs (lab/runs)
export function recordedRuns(dataDir) {
  const out = [];
  for (const runs of [path.join(dataDir, 'orchestrator', 'runs'), path.join(dataDir, 'swarm', 'runs'), path.join(dataDir, 'lab', 'runs')]) {
    if (!fs.existsSync(runs)) continue;
    for (const id of fs.readdirSync(runs)) {
      const f = path.join(runs, id, 'kernel.jsonl');
      if (fs.existsSync(f)) out.push(f);
    }
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { DATA_DIR } = await import('../server/settings.js');
  const args = process.argv.slice(2);
  const files = args.length ? args.map((a) => (fs.statSync(a).isDirectory() ? path.join(a, 'kernel.jsonl') : a)) : recordedRuns(DATA_DIR);
  let bad = 0;
  let skipped = 0;
  let total = 0;
  for (const f of files) {
    const r = await replayFile(f);
    total += r.moves;
    if (r.skipped) {
      skipped++;
      console.log(`- ${f}: skipped (${r.skipped})`);
    }
    if (r.diffs.length) {
      bad++;
      console.log(`✗ ${f}: ${r.diffs.length} different answer(s), first: ${JSON.stringify(r.diffs[0])}`);
    }
  }
  console.log(`${bad ? '✗' : 'ok  '} replay: ${files.length - skipped} replayed, ${skipped} skipped, ${total} moves, ${bad} different`);
  process.exit(bad ? 1 : 0);
}
