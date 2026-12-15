// Preload in the real parity parent and its command-test child.
const fs = require('node:fs');
const path = require('node:path');
const script = path.basename(process.argv[1] || '');
if (require.main === module && process.argv.includes('--help')) {
  console.log('Usage: node --require ./scripts/ci.cjs scripts/guard-rust-test.mjs (resolve ci.cjs from the skill folder)');
} else if (script === 'guard-rust-test.mjs') {
  process.env.PARITY_PARENT_NODE = process.version;
  process.env.NODE_OPTIONS = ((process.env.NODE_OPTIONS || '') + ' --require "' + __filename.replaceAll('\\','/') + '"').trim();
} else if (script === 'guard-command-test.mjs' && process.env.PARITY_PARENT_NODE) {
  const dir = process.env.CRUNCH_SCRATCH;
  let short = 'n/a';
  if (process.platform === 'win32') {
    short = 'unknown';
    if (dir && path.basename(dir).toUpperCase() === 'RUNNER~1' &&
        path.basename(fs.realpathSync.native(dir)).toLowerCase() === 'runneradmin') {
      short = fs.lstatSync(dir).isSymbolicLink() ? 'no (junction)' : 'yes';
    }
  }
  console.log('guard-command CI=' + !!process.env.CI + ' parentNode=' + process.env.PARITY_PARENT_NODE + ' 8.3=' + short);
}
