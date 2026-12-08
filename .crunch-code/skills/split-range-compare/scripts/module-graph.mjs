#!/usr/bin/env node
// Read-only: the page's static module graph from web/js/main.js (import … from './x.js', export … from './x.js',
// import './x.js'): each module's depth (main.js = 1; a module at depth d is found only after the one at d-1 arrived),
// files and KB per depth, and which modules index.html preloads. Nothing is written.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELP = `node <skill>/scripts/module-graph.mjs [--root <copy of the repository>] [--json]

  --root   the copy to read (default: the current folder). It needs web/js/main.js and web/index.html.
  --json   print { modules, kb, maxDepth, depths: { "<d>": files }, preloaded } instead of the table`;

const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
function importsOf(file) {
  const src = strip(fs.readFileSync(file, 'utf8'));
  const out = new Set();
  for (const m of src.matchAll(/^\s*(?:import|export)\s[^;]*?from\s*['"](\.[^'"]+)['"]/gms)) out.add(path.resolve(path.dirname(file), m[1]));
  for (const m of src.matchAll(/^\s*import\s*['"](\.[^'"]+)['"]/gm)) out.add(path.resolve(path.dirname(file), m[1]));
  return [...out].filter((f) => fs.existsSync(f));
}

export function graph(root) {
  const WEB = path.join(root, 'web');
  const main = path.join(WEB, 'js', 'main.js');
  const depth = new Map([[main, 1]]);
  const parent = new Map();
  const queue = [main];
  while (queue.length) {
    const f = queue.shift();
    for (const g of importsOf(f)) if (!depth.has(g)) { depth.set(g, depth.get(f) + 1); parent.set(g, f); queue.push(g); }
  }
  const rel = (f) => path.relative(WEB, f).split(path.sep).join('/');
  const kb = (f) => fs.statSync(f).size / 1024;
  const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  const preloaded = [...html.matchAll(/<link\b[^>]*>/gi)]
    .map((m) => m[0])
    .filter((tag) => /\brel=["']modulepreload["']/i.test(tag))
    .map((tag) => (/\bhref=["']\/?([^"']+)["']/i.exec(tag) || [])[1])
    .filter(Boolean);
  const depths = {};
  for (const [f, d] of depth) (depths[d] ||= []).push({ file: rel(f), kb: Math.round(kb(f)), from: parent.has(f) ? rel(parent.get(f)) : null });
  return { modules: depth.size, kb: Math.round([...depth.keys()].reduce((a, f) => a + kb(f), 0)), maxDepth: Math.max(...depth.values()), depths, preloaded };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  if (a.includes('--help') || a.includes('-h')) { console.log(HELP); process.exit(0); }
  let rootArg = null;
  let json = false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--root') {
      if (i + 1 >= a.length || a[i + 1].startsWith('--')) { console.error('--root needs a value'); process.exit(2); }
      rootArg = a[++i];
    } else if (a[i] === '--json') json = true;
    else { console.error(`unknown option: ${a[i]}`); process.exit(2); }
  }
  const root = path.resolve(rootArg || process.cwd());
  if (!fs.existsSync(path.join(root, 'web', 'js', 'main.js'))) { console.error(`no web/js/main.js in ${root}`); process.exit(2); }
  const g = graph(root);
  if (json) { console.log(JSON.stringify(g, null, 2)); process.exit(0); }
  console.log(`${g.modules} modules from js/main.js, ${g.kb} KB, max depth ${g.maxDepth}; index.html preloads ${g.preloaded.length}`);
  for (const d of Object.keys(g.depths).map(Number).sort((x, y) => x - y)) {
    const fs_ = g.depths[d].sort((x, y) => y.kb - x.kb);
    const list = d >= 3 ? ': ' + fs_.map((f) => `${f.file} ${f.kb}KB <- ${f.from}`).join(', ') : '';
    console.log(`  depth ${d}: ${fs_.length} files, ${fs_.reduce((s, f) => s + f.kb, 0)} KB${list}`);
  }
}
