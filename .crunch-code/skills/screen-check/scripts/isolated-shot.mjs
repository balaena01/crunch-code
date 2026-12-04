import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

const usage = 'Usage: node scripts/isolated-shot.mjs [--dry-run] <scratch-dir> -- [shot options]';
const args = process.argv.slice(2);

function main() {
  if (args[0] === '--help') {
    console.log(usage);
    return 0;
  }
  const dryRun = args[0] === '--dry-run';
  const [scratchArg, separator, ...shotArgs] = args.slice(dryRun ? 1 : 0);
  if (!scratchArg || separator !== '--') throw new Error(usage);
  if (shotArgs.includes('--out') || shotArgs.includes('--attach')) {
    throw new Error('Use the scratch directory for output and let shot start its own test server.');
  }
  const shot = path.resolve('scripts/shot.mjs');
  if (!existsSync(shot)) throw new Error('Run from the Crunch Code repository.');
  const scratch = realpathSync(scratchArg);
  if (!statSync(scratch).isDirectory()) throw new Error('Pass an existing scratch directory.');
  const relative = path.relative(realpathSync('.'), scratch);
  if (relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))) {
    throw new Error('Use a scratch directory outside the repository.');
  }
  const profiles = path.join(scratch, 'shot-profiles');
  const temp = path.join(scratch, 'shot-temp');
  const out = path.join(scratch, 'shot-png');
  const overrides = {
    CRUNCH_BROWSER_PROFILES: profiles,
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    CRUNCH_KERNEL_FETCH: 'off',
    CRUNCH_USAGE_AUTO: 'off',
    CRUNCH_UPDATE_CHECK: 'off',
  };
  const command = [shot, ...shotArgs, '--out', out];
  if (dryRun) {
    for (const [key, value] of Object.entries(overrides)) console.log(`${key}=${value}`);
    console.log(JSON.stringify(['node', ...command]));
    return 0;
  }
  for (const dir of [profiles, temp, out]) mkdirSync(dir, { recursive: true });
  // Run the npm shot entry point directly, with the same arguments on Windows and Unix.
  const result = spawnSync(process.execPath, command, {
    env: { ...process.env, ...overrides },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`isolated-shot: ${error.message}`);
  process.exitCode = 1;
}
