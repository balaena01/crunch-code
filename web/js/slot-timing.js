// SHIP IT's normal playback, in seconds. Shared with scripts/slot-sim.mjs. Never used by the game rules.
export const TIMING = {
  reels: 0.62, stopGap: 0.09, reach: 0.32, settle: 0.15,
  luck: 0.21, fix: 0.21, payEach: 0.29, payMax: 1.8, tail: 0.16, roundEnd: 0.5,
};

// Only stretch the final reel for an actual paying pattern that connects to another column.
export const reachOf = (last) => last.pays.some((p) => p.pt > 0 && p.cells.some((i) => i % 5 === 4) && p.cells.some((i) => i % 5 < 4));

export function spinSeconds(last) {
  const T = TIMING;
  return T.reels + 4 * T.stopGap + T.settle + (reachOf(last) ? T.reach : 0)
    + last.luck.length * T.luck + last.fixed.length * T.fix + Math.min(T.payMax, last.pays.length * T.payEach) + T.tail;
}
