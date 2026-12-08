#!/usr/bin/env node
// Read-only: per file, the imported names it never uses and the names it re-exports from another file, with the
// tokenizer and scopes of the repository's scripts/split-check.mjs (analyze). Nothing is written.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HELP = `node <skill>/scripts/unused-imports.mjs [--repo <repository>] [--json] <file> [<file> ...]

  --repo   the repository whose scripts/split-check.mjs is used (default: the current folder)
  --json   print [{ file, imported, unused: [...], reexported }] instead of lines
  Files are read as given (relative to the current folder).
Exit code: 0 always for readable files (unused imports are reported, not failed), 2 on bad arguments.`;

export async function unusedImports(repo, files) {
  const { analyze } = await import(pathToFileURL(path.resolve(repo, 'scripts', 'split-check.mjs')).href);
  return files.map((f) => {
    const a = analyze(fs.readFileSync(f, 'utf8'));
    const used = new Set(a.uses.map((u) => u.name));
    const reexported = [...a.exports.values()].filter((e) => e.from).length;
    const unused = [...a.imports.keys()].filter((n) => !used.has(n));
    return { file: f, imported: a.imports.size, unused, reexported };
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  if (a.includes('--help') || a.includes('-h') || !a.length) { console.log(HELP); process.exit(a.length ? 0 : 2); }
  let repo = process.cwd(), json = false;
  const files = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--repo') {
      if (i + 1 >= a.length || a[i + 1].startsWith('--')) { console.error('--repo needs a value'); process.exit(2); }
      repo = a[++i];
    } else if (a[i] === '--json') json = true;
    else if (a[i].startsWith('--')) { console.error(`unknown option: ${a[i]}`); process.exit(2); }
    else files.push(a[i]);
  }
  if (!files.length) { console.error('give at least one file (see --help)'); process.exit(2); }
  const rows = await unusedImports(repo, files);
  if (json) console.log(JSON.stringify(rows, null, 2));
  else for (const r of rows) console.log(`${r.file}: ${r.imported} imported, unused ${r.unused.length}: ${r.unused.join(', ') || '-'} · re-exports ${r.reexported}`);
}
