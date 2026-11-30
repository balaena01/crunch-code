// What the kernel has done so far, for GUILD → KERNEL: how many RAIDs and live Swarms it watched or gated, how
// many operations it checked, and how many it refused, by reason. Kept in DATA_DIR/kernel-stats.json.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../settings.js';

const FILE = path.join(DATA_DIR, 'kernel-stats.json');
const EMPTY = { runs: 0, swarmRuns: 0, enforcedRuns: 0, moves: 0, refusals: {}, lastRunAt: 0 };

export function readKernelStats() {
  try {
    const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { ...EMPTY, ...s, refusals: { ...(s.refusals || {}) } };
  } catch {
    return { ...EMPTY, refusals: {} };
  }
}

// one finished RAID (its kernel summary, server/kernel/witness.js finish()) or live Swarm (kind 'swarm')
export function recordKernelRun(k, kind = 'raid') {
  const s = readKernelStats();
  if (kind === 'swarm') s.swarmRuns += 1;
  else s.runs += 1;
  if (k.mode === 'enforced') s.enforcedRuns += 1;
  s.moves += k.checked || 0;
  for (const [err, n] of Object.entries(k.byError || {})) s.refusals[err] = (s.refusals[err] || 0) + n;
  s.lastRunAt = Date.now();
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(s, null, 2));
  } catch {
    /* only numbers for a screen */
  }
}
