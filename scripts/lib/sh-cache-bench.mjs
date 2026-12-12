// One fresh Sh process per pair. Only Sh's caches are cold, the OS file cache is shared.
const median = (samples) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];

export async function measureShCache({ createClient, cmd, cwd, policy, treeOnly = false, now = () => performance.now() }) {
  if (!policy?.off_limits?.length || !policy.off_limits_except?.length || !policy.key_files?.length || policy.allow_keys) {
    throw new Error('Sh cache timings require the normal protected search policy');
  }
  const payload = { cmd, cwd, policy };
  const pairs = [];
  let reference;
  let equal = true;
  let hit = true;
  // A single slow or fast cold read must not decide the speedup. Keep all pairs,
  // including those with invalidations. fd is a correctness check without a time gate.
  for (let i = 0; i < (treeOnly ? 1 : 5); i++) {
    const client = createClient();
    try {
      const start = now();
      await client.ensureReady();
      const startup = now() - start;
      const times = [];
      for (let n = 0; n <= 5; n++) {
        const t = now();
        const result = await client.run(payload);
        times.push(now() - t);
        reference ??= result;
        equal &&= result.exit_code === 0 && !result.timed_out
          && result.stdout === reference.stdout && result.stderr === reference.stderr;
      }
      const stats = await client.cacheStats();
      hit &&= stats.tree_hits > 0 && (treeOnly || stats.file_hits > 0);
      const cold = times[0];
      const warm = median(times.slice(1));
      pairs.push({ startup, cold, warm, speedup: cold / Math.max(0.05, warm), stats });
    } finally {
      client.close();
    }
  }
  const middle = (field) => median(pairs.map((pair) => pair[field]));
  const speedup = middle('speedup');
  const ratios = pairs.map(({ speedup }) => speedup.toFixed(2)).join(', ');
  const report = `medians: startup=${middle('startup').toFixed(1)}ms cold=${middle('cold').toFixed(1)}ms warm=${middle('warm').toFixed(1)}ms`
    + ` speedup=${speedup.toFixed(3)}x pairs=[${ratios}]`
    + ` hits(files/trees)=${pairs.map(({ stats }) => stats.file_hits + '/' + stats.tree_hits).join(',')}`
    + (treeOnly ? '' : ` parent_reuses=[${pairs.map(({ stats }) => stats.parent_reuses ?? 0).join(', ')}]`)
    + ` invalidations=[${pairs.map(({ stats }) => stats.invalidations).join(', ')}]`;
  const reused = pairs.every(({ stats }) => stats.parent_reuses > 0);
  return { equal, hit, reused, speedup, report };
}
