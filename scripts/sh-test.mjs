// Focused test runner for crunch-sh Phase 1B + Phase 2 + Phase 3.
// Usage: node scripts/sh-test.mjs [--require-bin]
// Skips with a warning (exit 0) when no crunch-sh binary is present, unless CRUNCH_SH_REQUIRE=1 or --require-bin is set.
import { resolveShBinary } from '../server/sh/release.js';
import { shChecks } from './lib/sh-checks.mjs';
import { shPhase2Checks } from './lib/sh-phase2-checks.mjs';
import { shPhase3Checks } from './lib/sh-phase3-checks.mjs';

const requireBin = /^(1|true|yes|on)$/i.test(String(process.env.CRUNCH_SH_REQUIRE || '')) || process.argv.includes('--require-bin');
const shBin = resolveShBinary();
if (!shBin.path) {
  if (requireBin) {
    console.error(`✗ sh-test: crunch-sh binary required but missing (${shBin.why || shBin.source})`);
    process.exit(1);
  }
  console.log(`::warning::skip sh-test: no crunch-sh binary for this platform (${shBin.why || shBin.source})`);
  process.exit(0);
}

let passed = 0;
let failed = 0;

function check(ok, msg) {
  if (ok) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  ✗ ${msg}`);
  }
}

const t0 = Date.now();
console.log('Running crunch-sh Phase 1B + Phase 2 + Phase 3 checks...');
try {
  await shChecks({ check });
  await shPhase2Checks({ check });
  await shPhase3Checks({ check });
} catch (err) {
  failed++;
  console.error(`  ✗ unhandled error: ${(err && err.stack) || err}`);
}
const ms = Date.now() - t0;
console.log(`\n${passed} passed, ${failed} failed (${ms} ms)`);
process.exit(failed ? 1 : 0);
