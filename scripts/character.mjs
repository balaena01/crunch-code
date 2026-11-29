#!/usr/bin/env node
// The character pipeline from the command line (the same library as the app's character sessions:
// server/characters/pipeline.js). For a character that ships with the app, in art/characters/<id>/:
//   node scripts/character.mjs gen <id> [asset ...] [--jobs 2] [--note "one more instruction"] [--backend codex|grok|gemini]
//        assets: cutin-go cutin-win cutin-peak cutin-oops arena-idle arena-run arena-attack arena-cast
//                arena-wait arena-hit arena-down arena-win portrait   (none given = all of them)
//   node scripts/character.mjs import <id> [--only portrait,cutin,arena]
//   node scripts/character.mjs locate <id> [asset ...]   (find the compare parts in existing cut-ins)
//   node scripts/character.mjs count <id> [asset ...]    (count stripes, rings and toggles against the references)
//   node scripts/character.mjs prompt <id> <asset>
// Pictures go to art/characters/<id>/raw/ (never overwritten); import writes web/assets/characters/<id>/.
// The backend runs in its own sandbox inside the character folder. No approval or sandbox is skipped.
import fs from 'node:fs';
import path from 'node:path';
import { ASSETS, CUTINS, BUILTIN_ART, BUILTIN_OUT, ROOT, loadSheet, promptFor, generate, importCharacter, locate, countCheck } from '../server/characters/pipeline.js';
import { backendOf, BACKENDS } from '../server/characters/backends.js';

const [cmd, id, ...rest] = process.argv.slice(2);
const opt = (name, d) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : d;
};
const named = rest.filter((x, i) => !x.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')));
const dirOf = (cid) => {
  const dir = path.join(BUILTIN_ART, cid);
  if (!fs.existsSync(path.join(dir, 'character.json'))) {
    console.error(`no art/characters/${cid}/character.json (copy art/characters/kujira/character.json and edit it)`);
    process.exit(1);
  }
  return dir;
};
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/');

if (cmd === 'gen' && id) {
  const assets = named.length ? named : ASSETS;
  const bad = assets.filter((a) => !ASSETS.includes(a));
  if (bad.length) {
    console.error(`unknown asset(s): ${bad.join(', ')}\nassets: ${ASSETS.join(' ')}`);
    process.exit(1);
  }
  const backend = backendOf(opt('backend', 'codex'));
  if (!backend) {
    console.error(`unknown backend; one of: ${BACKENDS.map((b) => b.id).join(' ')}`);
    process.exit(1);
  }
  const dir = dirOf(id);
  const { sheet } = loadSheet(dir);
  const res = await generate({
    dir,
    sheet,
    assets,
    backend,
    note: opt('note', ''),
    jobs: Number(opt('jobs', 2)),
    onStart: (a) => console.log(`[${a}] ${backend.label} started`),
    onDone: (r) => {
      if (r.wrong) console.log(`[${r.asset}] self-check: ${r.wrong.length ? r.wrong.join(' | ') : 'all items OK'}`);
      console.log(`[${r.asset}] ${r.ok ? `saved ${rel(r.file)}` : `FAILED: ${r.error}`} · ${r.secs}s`);
    },
  });
  process.exit(res.every((r) => r.ok) ? 0 : 1);
} else if (cmd === 'import' && id) {
  const only = opt('only', '') ? opt('only', '').split(',').map((x) => x.trim()).filter(Boolean) : null;
  const r = importCharacter({ dir: dirOf(id), outDir: path.join(BUILTIN_OUT, id), id, only });
  console.log(r.report.join('\n') || 'nothing to import yet (run gen first)');
  console.log(`→ ${rel(r.out)}`);
} else if (cmd === 'locate' && id) {
  const dir = dirOf(id);
  const { sheet } = loadSheet(dir);
  const found = await locate({ dir, sheet, assets: named.length ? named : Object.keys(CUTINS).map((k) => `cutin-${k}`), backend: backendOf(opt('backend', 'codex')) });
  for (const f of found) console.log(`[${f.asset}] ${f.parts} part${f.parts === 1 ? '' : 's'} found`);
} else if (cmd === 'count' && id) {
  const dir = dirOf(id);
  const { sheet } = loadSheet(dir);
  const backend = backendOf(opt('backend', 'codex'));
  const queue = named.length ? named : Object.keys(CUTINS).map((k) => `cutin-${k}`);
  importCharacter({ dir, outDir: path.join(BUILTIN_OUT, id), id, only: ['cutin'] }); // fresh compare sheets for the latest pictures
  const one = async () => {
    while (queue.length) {
      const asset = queue.shift();
      const r = await countCheck({ dir, sheet, asset, backend });
      if (!r) console.log(`[${asset}] no compare sheet (needs compare boxes and BOX lines: run locate)`);
      else console.log(`[${asset}] ${r.diffs.length ? r.diffs.join('\n  ') : 'same counts as the references'}  (${rel(r.file)})`);
    }
  };
  await Promise.all([one(), one()]);
} else if (cmd === 'prompt' && id && named[0]) {
  console.log(promptFor(named[0], loadSheet(dirOf(id)).sheet, opt('note', '')));
} else {
  console.log(`usage:
  node scripts/character.mjs gen <id> [asset ...] [--jobs 2] [--note "..."] [--backend ${BACKENDS.map((b) => b.id).join('|')}]
  node scripts/character.mjs import <id> [--only portrait,cutin,arena]
  node scripts/character.mjs locate <id> [asset ...]   (find the compare parts in existing cut-ins)
  node scripts/character.mjs count <id> [asset ...]    (count stripes, rings and toggles against the references)
  node scripts/character.mjs prompt <id> <asset>
assets: ${ASSETS.join(' ')}`);
}
