#!/usr/bin/env node
// List the places a new agent (harness) has to appear in Crunch Code, and whether it already does.
// Read-only: it only reads files. Run it from the repository root.
//
//   node <skill>/scripts/agent-touchpoints.mjs --agent <id> [--label "<Label>"] [--like grok] [--repo .]

import fs from 'node:fs';
import path from 'node:path';

const HELP = `agent-touchpoints: list the files where a new agent must appear, and say OK / MISSING for each.

Usage:
  node <skill>/scripts/agent-touchpoints.mjs --agent <id> [--label "<Label>"] [--like <id>] [--repo <dir>]

  --agent  the new agent's id, as in server/harness/<id>.js (e.g. gemini)
  --label  its name on screen (e.g. "Gemini CLI"); docs are searched for it too
  --like   an agent that is already done, shown as the example to copy (default: grok)
  --repo   the repository root (default: the current folder)
  --help   this text

Nothing is changed. Exit code is 0 even when items are MISSING.`;

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def;
};
if (args.includes('--help') || args.includes('-h') || !opt('agent')) {
  console.log(HELP);
  process.exit(args.includes('--help') || args.includes('-h') ? 0 : 1);
}

const agent = opt('agent');
const label = opt('label', '');
const like = opt('like', 'grok');
const repo = path.resolve(opt('repo', '.'));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const envOf = (id) => id.toUpperCase().replace(/[^A-Z0-9]/g, '_');

// what: the checklist item. file: repository path. re(id): what must match for that agent.
const ITEMS = [
  { what: 'harness module (status, login, models, runTurn, usage)', file: (id) => `server/harness/${id}.js`, exists: true },
  { what: 'harness list', file: 'server/harness/index.js', re: (id) => new RegExp(`from './${esc(id)}\\.js'`) },
  { what: 'own env vars kept from other agents', file: 'server/harness/bin.js', re: (id) => new RegExp(`(?:\\b|['"])${esc(id)}['"]?\\s*:`) },
  { what: 'USAGE read (plan windows, reset times)', file: 'server/usage.js', re: (id) => new RegExp(`h\\.id === '${esc(id)}'`) },
  { what: 'reserved provider id', file: 'server/settings.js', re: (id) => new RegExp(`'${esc(id)}'`) },
  { what: 'RAID providerLimits', file: 'server/orchestrator/store.js', re: (id) => new RegExp(`(?:\\b|['"])${esc(id)}['"]?:\\s*\\d`) },
  { what: 'GUILD providerLimits default', file: 'web/js/guild.js', re: (id) => new RegExp(`(?:\\b|['"])${esc(id)}['"]?:\\s*\\d`) },
  { what: 'character drawing backend (only if it can make images)', file: 'server/characters/backends.js', re: (id) => new RegExp(`id: '${esc(id)}'`), optional: true },
  { what: 'PARTY icon', file: 'web/js/party.js', re: (id) => new RegExp(`(?:\\b|['"])${esc(id)}['"]?:\\s*'`) },
  { what: 'ARENA look', file: 'web/js/arena-common.js', re: (id) => new RegExp(`(?:\\b|['"])${esc(id)}['"]?:\\s*\\{`) },
  { what: 'skills delivery', file: 'web/js/skills.js', re: (id) => new RegExp(`id: '${esc(id)}'`) },
  { what: 'equipments (MCP) route', file: 'web/js/equipments.js', re: (id) => new RegExp(`'${esc(id)}'`) },
  { what: 'OPTIONS login / install words (ja + en)', file: 'web/js/locales/settings.js', re: (id) => new RegExp(`opt\\.hx\\.(login|install)\\.${esc(id)}\\b`) },
  { what: 'fake CLI env in tests', file: 'scripts/server-test.js', re: (id) => new RegExp(`CRUNCH_${envOf(id)}_BIN`) },
  { what: 'USAGE test (/api/usage/item)', file: 'scripts/server-test.js', re: (id) => new RegExp(`h%3A${esc(id)}\\b`) },
  { what: 'fake CLI answers', file: 'scripts/fixtures', dir: true, re: (id, lb) => new RegExp(`${esc(id)}${lb ? `|${esc(lb)}` : ''}`, 'i') },
  { what: 'privacy guide (Japanese)', file: 'docs/guide/privacy.md', re: (id, lb) => new RegExp(lb ? esc(lb) : `\\b${esc(id)}\\b`, 'i') },
  { what: 'privacy guide (English)', file: 'docs/en/guide/privacy.md', re: (id, lb) => new RegExp(lb ? esc(lb) : `\\b${esc(id)}\\b`, 'i') },
  { what: 'sessions guide (Japanese)', file: 'docs/guide/sessions.md', re: (id, lb) => new RegExp(lb ? esc(lb) : `\\b${esc(id)}\\b`, 'i') },
  { what: 'sessions guide (English)', file: 'docs/en/guide/sessions.md', re: (id, lb) => new RegExp(lb ? esc(lb) : `\\b${esc(id)}\\b`, 'i') },
  { what: 'README "Supported AI" (English)', file: 'README.md', re: (id, lb) => new RegExp(lb ? esc(lb) : `\\b${esc(id)}\\b`, 'i') },
  { what: 'README.ja "使える AI" (Japanese)', file: 'README.ja.md', re: (id, lb) => new RegExp(lb ? esc(lb) : `\\b${esc(id)}\\b`, 'i') },
];

function read(rel) {
  try { return fs.readFileSync(path.join(repo, rel), 'utf8'); } catch { return null; }
}
function readDir(rel) {
  try {
    return fs.readdirSync(path.join(repo, rel)).filter((f) => /\.(m?js|cjs)$/.test(f)).map((f) => [`${rel}/${f}`, read(`${rel}/${f}`) || '']);
  } catch { return []; }
}
// first matching line as "file:line", or null
function find(item, id, lb) {
  const file = typeof item.file === 'function' ? item.file(id) : item.file;
  if (item.exists) return fs.existsSync(path.join(repo, file)) ? `${file}` : null;
  const re = item.re(id, lb);
  const files = item.dir ? readDir(file) : [[file, read(file)]];
  for (const [f, text] of files) {
    if (text == null) continue;
    const lines = text.split('\n');
    const i = lines.findIndex((l) => re.test(l));
    if (i >= 0) return `${f}:${i + 1}`;
  }
  return null;
}

if (!fs.existsSync(path.join(repo, 'server', 'harness'))) {
  console.error(`server/harness not found under ${repo}. Run from the repository root or pass --repo.`);
  process.exit(1);
}

let missing = 0;
console.log(`agent: ${agent}${label ? ` (${label})` : ''}   example: ${like}\n`);
for (const item of ITEMS) {
  const here = find(item, agent, label);
  const ex = find(item, like, '');
  const mark = here ? 'OK     ' : item.optional ? 'SKIP?  ' : 'MISSING';
  if (!here && !item.optional) missing++;
  console.log(`${mark} ${item.what}`);
  console.log(`        ${here ? `found: ${here}` : `copy from: ${ex || '(the example has none either)'}`}`);
}
console.log(`\n${missing ? `${missing} MISSING` : 'all found'}. Also check by hand: turns in the LOG, BOSS approvals, steer/queue (CAPS), diagnostics, a real-machine USAGE read.`);
