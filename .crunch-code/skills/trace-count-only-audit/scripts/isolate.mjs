import fs from 'node:fs';
import path from 'node:path';

export function localDir(dir) {
  if (!path.isAbsolute(dir) || /^[\\/]{2}/.test(dir) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(dir))) throw Error();
  for (let p = path.resolve(dir); ; p = path.dirname(p)) {
    if (!fs.lstatSync(p).isDirectory()) throw Error();
    if (p === path.dirname(p)) break;
  }
  return dir;
}

// Run once in a dedicated CLI process, before importing repository modules.
export async function isolated(run) {
  const base = localDir(process.env.CRUNCH_SCRATCH);
  if (path.basename(path.dirname(base)) !== 'scratch') throw Error();
  const root = fs.mkdtempSync(path.join(base, 'audit-'));
  try {
    for (const name of ['TEMP', 'TMP', 'TMPDIR', 'CRUNCH_SCRATCH', 'CRUNCH_DATA_DIR'])
      process.env[name] = root;
    return await run();
  } finally {
    fs.rmdirSync(root);
  }
}
