// Image backends for the character pipeline: who draws the pictures.
//   codex   `codex exec` and its built-in image_gen, in the workspace-write sandbox of the character folder
//   grok    Grok Build over ACP (server/harness/acp.js) and its image_gen (needs the login with SuperGrok
//           or X Premium+)
//   gemini  Gemini CLI over ACP with the nanobanana extension (needs a Gemini API key)
// Each backend: draw() (one asset, with its own check against the details checklist), look() (find
// parts in a picture, read-only) and ask() (a text answer about images, read-only: the settings draft).
// An ACP agent may only make pictures and read. Its permission requests are answered here: image tools
// → yes, writing inside the character folder → yes, anything else (commands, the network) → no.
// No backend is ever started with an auto-approve or sandbox-bypass flag.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveBin } from '../harness/bin.js';
import { safeEnv } from '../tools.js';
import * as grok from '../harness/grok.js';
import * as gemini from '../harness/gemini.js';
import { jobPrompt } from './pipeline.js';
import { decodeImage } from './image.js';
import { encodePNG } from './png.js';

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const dataUrl = (f) => `data:${MIME[path.extname(f).toLowerCase()] || 'image/png'};base64,${fs.readFileSync(f).toString('base64')}`;
const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};
const lastLines = (s, n = 3) => String(s || '').trim().split('\n').filter((l) => /error|fail|denied|not/i.test(l)).slice(-n).join(' ').slice(0, 400);

// ── Codex: codex exec ─────────────────────────────────────────────────────
function codexExec({ prompt, images, cwd, out, sandbox, signal }) {
  const bin = resolveBin('codex', 'CODEX_BIN');
  if (!bin) return Promise.resolve({ code: -1, out: 'Codex CLI not found' });
  return new Promise((resolve) => {
    const args = [...bin.prefix, 'exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', sandbox, '-C', cwd, ...(out ? ['-o', out] : []), ...images.map((i) => `--image=${i}`), '-'];
    const p = spawn(bin.command, args, { cwd, windowsHide: true, env: safeEnv(bin.keep) });
    let log = '';
    p.stdout.on('data', (d) => (log = (log + d).slice(-20000)));
    p.stderr.on('data', (d) => (log = (log + d).slice(-20000)));
    const stop = () => {
      try {
        p.kill();
      } catch {
        /* gone */
      }
    };
    if (signal) signal.addEventListener('abort', stop, { once: true });
    p.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', stop);
      resolve({ code, out: log });
    });
    p.on('error', (e) => resolve({ code: -1, out: String(e) }));
    p.stdin.end(prompt);
  });
}

const codex = {
  id: 'codex',
  label: 'Codex',
  harness: 'codex',
  async draw({ asset, sheet, note, extra, images, cwd, file, report, signal }) {
    const rel = path.relative(cwd, file).replace(/\\/g, '/');
    const prompt = jobPrompt({ asset, sheet, note, extra, save: `Then copy only that PNG to ${rel} (relative to the working directory). Do not create or change any other file.` });
    const r = await codexExec({ prompt, images, cwd, out: report, sandbox: 'workspace-write', signal });
    return r.code === 0 ? {} : { error: lastLines(r.out) || `codex exited (${r.code})` };
  },
  async look({ prompt, images, cwd, out, signal }) {
    await codexExec({ prompt, images, cwd, out, sandbox: 'read-only', signal });
  },
  async ask({ prompt, images, cwd, signal }) {
    const out = path.join(os.tmpdir(), `crunch-ask-${process.pid}-${Date.now()}.txt`);
    try {
      const r = await codexExec({ prompt, images, cwd, out, sandbox: 'read-only', signal });
      const text = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
      if (!text) throw new Error(lastLines(r.out) || `codex exited (${r.code})`);
      return text;
    } finally {
      fs.rmSync(out, { force: true });
    }
  },
};

// ── ACP agents: Grok Build, Gemini CLI ─────────────────────────────────────
// the answer to a permission request during a character job
function policy(tool, details, cwd, { pictures }) {
  if (pictures && (/image|imagine/i.test(tool) || /generate_image|image_gen|imagine/i.test(String(details.target || '')))) return 'allow';
  if (tool === 'read_file' || tool === 'search' || tool === 'think') return 'allow';
  if (tool === 'write_file' || tool === 'edit_file') {
    const targets = String(details.target || '').split(',').map((t) => t.trim()).filter(Boolean);
    if (targets.length && targets.every((t) => inside(path.resolve(cwd, t), cwd))) return 'allow';
  }
  return 'deny';
}

function newFiles(dir, before) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f) && !before.has(f)).map((f) => path.join(dir, f));
}

function acpBackend({ id, label, mod, outDirs }) {
  const talk = async ({ prompt, images, cwd, signal, pictures }) => {
    const content = [{ type: 'text', text: prompt }, ...images.map((f) => ({ type: 'image_url', image_url: { url: dataUrl(f) } }))];
    let text = '';
    let failed = '';
    const pics = [];
    const emit = (ev) => {
      if (ev.type === 'tool.result' && Array.isArray(ev.images)) pics.push(...ev.images);
      else if (ev.type === 'turn.end') text = String((ev.messages && ev.messages[0] && ev.messages[0].content) || '');
      else if (ev.type === 'error') failed = ev.message;
    };
    const approve = async ({ tool, details }) => policy(tool, details || {}, cwd, { pictures });
    await mod.runTurn({ messages: [{ role: 'user', content }], emit, signal, approve, workspace: cwd, model: null, effort: null, appendSystemPrompt: '', resume: null, onSession: () => {}, skills: false });
    return { text, failed, pics };
  };
  return {
    id,
    label,
    harness: id,
    async draw({ asset, sheet, note, extra, images, cwd, file, report, signal }) {
      const watch = outDirs(cwd);
      const before = new Map(watch.map((d) => [d, new Set(fs.existsSync(d) ? fs.readdirSync(d) : [])]));
      const prompt = jobPrompt({ asset, sheet, note, extra, save: 'Do not copy, move or convert the picture yourself. End your reply with one line "FINAL: <full path of the generated image to keep>".' });
      const r = await talk({ prompt, images, cwd, signal, pictures: true });
      fs.writeFileSync(report, r.text || r.failed || '');
      const final = (r.text.match(/FINAL:\s*`?([^`\n]+?\.(?:png|jpe?g|webp))`?\s*$/im) || [])[1];
      const found = [final, ...r.pics.slice().reverse(), ...watch.flatMap((d) => newFiles(d, before.get(d)))].filter(Boolean).map((p) => path.resolve(cwd, String(p).trim()));
      const pick = found.find((p) => fs.existsSync(p));
      if (!pick) return { error: r.failed || 'no picture was generated' };
      // the pipeline reads PNG: other formats are converted on the way in
      const img = decodeImage(fs.readFileSync(pick));
      if (!img) return { error: `cannot read the generated picture (${path.extname(pick)})` };

      fs.writeFileSync(file, encodePNG(img));
      return {};
    },
    async look({ prompt, images, cwd, out, signal }) {
      const r = await talk({ prompt, images, cwd, signal, pictures: false });
      fs.writeFileSync(out, r.text || '');
    },
    async ask({ prompt, images, cwd, signal }) {
      const r = await talk({ prompt, images, cwd, signal, pictures: false });
      if (!r.text) throw new Error(r.failed || `${label} gave no answer`);
      return r.text;
    },
  };
}

const grokBackend = acpBackend({ id: 'grok', label: 'Grok Build', mod: grok, outDirs: () => [] });
const geminiBackend = acpBackend({ id: 'gemini', label: 'Gemini CLI', mod: gemini, outDirs: (cwd) => [path.join(cwd, 'nanobanana-output')] });

export const BACKENDS = [codex, grokBackend, geminiBackend];
export const backendOf = (id) => BACKENDS.find((b) => b.id === id) || null;

// nanobanana (Gemini CLI's image extension) is installed, and has a key
function nanobanana() {
  const dir = path.join(os.homedir(), '.gemini', 'extensions', 'nanobanana');
  const key = !!(process.env.NANOBANANA_API_KEY || process.env.NANOBANANA_GEMINI_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
  return { installed: fs.existsSync(dir), key };
}

// which backends can draw now → [{ id, label, ready, reason, note }]
export function listBackends(harnesses) {
  return BACKENDS.map((b) => {
    const s = harnesses.get(b.harness) || {};
    let reason = s.installed === false ? 'notInstalled' : s.installed == null || s.checking ? 'checking' : !s.loggedIn ? 'notLoggedIn' : '';
    let note = '';
    if (b.id === 'grok') note = 'plan';
    if (b.id === 'gemini' && !reason) {
      const nb = nanobanana();
      if (!nb.installed) reason = 'noExtension';
      else if (!nb.key) reason = 'noKey';
    }
    return { id: b.id, label: b.label, ready: !reason, reason, note };
  });
}
