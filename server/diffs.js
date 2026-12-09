// A file change a tool made, as lines for the page's DIFF panel (web/js/diffview.js; GET /api/sessions/:id/diff).
// Made when the panel opens, from the turn's events as stored (the first load of a session leaves the long text out:
// sessions.js leanEvents), so the page never computes a diff itself.
//   - from the tool call's arguments: Claude Code's Edit (old_string → new_string), MultiEdit (each edit), Write and
//     NotebookEdit (the new text, every line added), our edit_file / write_file, an ACP CLI's edit with the same names
//   - a command's: the files it really changed, from its files.changed events (server/outcome.js), one "── path" each
//   - else from the preview of the approval asked for that call (Codex's apply_patch: a unified diff per file)
//   - Claude Code's ExitPlanMode: not a change, its plan's text (kind 'text': the panel shows it as a file)
// Lines: "  text" (unchanged), "- text", "+ text", "… N lines" (unchanged lines not shown), "@@ …" (a hunk of a unified
// diff), "── path" (the next file). An Edit is a replacement inside a file: its lines are the replaced text and a few
// unchanged lines inside it, not the file's line numbers. A Write's old text is not kept: its new text is all "+".
import { lineDiff } from './prohibitions.js';

const MAX_LINES = 5000; // more are cut (cut: how many)
const MAX_CHARS = 400 * 1024;

const str = (v) => (typeof v === 'string' ? v : null);
// lineDiff's lines, with the removed lines of each changed run before its added ones (as a diff reads)
const diffLines = (a, b) => {
  const out = [];
  let del = [];
  let add = [];
  const flush = () => {
    out.push(...del, ...add);
    del = [];
    add = [];
  };
  for (const l of lineDiff(a, b).split('\n')) {
    if (l.startsWith('- ')) del.push(l);
    else if (l.startsWith('+ ')) add.push(l);
    else {
      flush();
      out.push(l);
    }
  }
  flush();
  return out;
};
const plus = (text) =>
  String(text)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => `+ ${l}`);
// a unified diff (or a preview with "── path" heads) as our lines
const unified = (text) =>
  String(text)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => (/^(── |@@)/.test(l) ? l : /^\+/.test(l) && !/^\+\+\+ /.test(l) ? `+ ${l.slice(1)}` : /^-/.test(l) && !/^--- /.test(l) ? `- ${l.slice(1)}` : /^(\+\+\+|---) /.test(l) ? `── ${l.slice(4)}` : `  ${l.replace(/^ /, '')}`));

// the lines of one tool call's change → { file, kind: 'edit' | 'write' | 'patch', lines } | null (not a file change)
function fromArgs(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const file = str(args.file_path) || str(args.path) || str(args.notebook_path) || '';
  const oldOf = (e) => str(e.old_string) ?? str(e.oldText) ?? str(e.old_str) ?? str(e.old);
  const newOf = (e) => str(e.new_string) ?? str(e.newText) ?? str(e.new_str) ?? str(e.new);
  if (Array.isArray(args.edits) && args.edits.length) {
    const lines = [];
    args.edits.forEach((e, i) => {
      if (!e || typeof e !== 'object') return;
      if (i) lines.push('…'); // the next edit (somewhere else in the file)
      lines.push(...diffLines(oldOf(e) ?? '', newOf(e) ?? ''));
    });
    return { file, kind: 'edit', lines };
  }
  const o = oldOf(args);
  const n = newOf(args);
  if (o != null && n != null) return { file, kind: 'edit', lines: diffLines(o, n) };
  const whole = str(args.content) ?? str(args.new_source) ?? (o == null ? n : null);
  if (whole != null && file) return { file, kind: 'write', lines: plus(whole) };
  return null;
}

// the events of one turn, the tool call's id → the panel's answer, or null when that call changed no file we can show
export function toolDiff(events, toolId) {
  const list = Array.isArray(events) ? events : [];
  const call = list.find((e) => e.type === 'tool.call' && e.id === toolId);
  // the files a command changed (server/outcome.js): files.changed carries each file's lines, kept as the turn stored
  // them; a command that went on in the background may have several (its window, then each later look)
  const changed = list.filter((e) => e.type === 'files.changed' && e.id === toolId);
  if (!call && !changed.length) return null;
  let args = null;
  try {
    args = call && typeof call.args === 'string' ? JSON.parse(call.args) : call ? call.args : null;
  } catch {
    args = null;
  }
  // the plan Claude Code wrote in plan mode (ExitPlanMode's plan): no file change, its text for the panel's file view
  // (web/js/diffview.js, kind 'text'). The page has only the start of it (sessions.js leanArgs); the record has all of it
  if (call && call.name === 'ExitPlanMode' && args && typeof args.plan === 'string') {
    const text = args.plan.length > MAX_CHARS ? args.plan.slice(0, MAX_CHARS) : args.plan;
    return { tool: call.name, file: 'plan.md', kind: 'text', text, lines: [], add: 0, del: 0, cut: 0, cutChars: args.plan.length - text.length };
  }
  let got = call ? fromArgs(call.name, args) : null;
  if (!got && changed.length) {
    const lines = [];
    const names = [];
    for (const ev of changed) {
      for (const f of Array.isArray(ev.files) ? ev.files : []) {
        names.push(f.path);
        lines.push(`── ${f.path}`);
        const own = ev.diff && Array.isArray(ev.diff[f.path]) ? ev.diff[f.path] : null;
        if (own) lines.push(...own);
        else lines.push(f.binary ? '… binary file' : f.big ? '… large file: no diff' : f.status === 'D' ? '… deleted' : '… no diff kept');
      }
    }
    got = { file: names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', '), kind: 'command', lines };
  }
  if (!got) {
    if (!call) return null;
    // Codex's apply_patch (and any tool whose arguments do not carry the text): the approval's preview
    const ask = list.find((e) => (e.type === 'approval.request' || e.type === 'approval.auto') && e.id === toolId && typeof e.preview === 'string' && e.preview);
    if (!ask) return null;
    const files = args && Array.isArray(args.files) ? args.files.join(', ') : '';
    got = { file: files || String(ask.target || ''), kind: 'patch', lines: unified(ask.preview) };
  }
  let lines = got.lines;
  let cut = 0;
  if (lines.length > MAX_LINES) {
    cut = lines.length - MAX_LINES;
    lines = lines.slice(0, MAX_LINES);
  }
  let size = 0;
  const kept = [];
  for (const l of lines) {
    size += l.length + 1;
    if (size > MAX_CHARS) break;
    kept.push(l);
  }
  cut += lines.length - kept.length;
  const add = kept.filter((l) => l.startsWith('+ ')).length;
  const del = kept.filter((l) => l.startsWith('- ')).length;
  return { tool: call ? call.name : String((changed[0] && changed[0].tool) || ''), file: got.file, kind: got.kind, lines: kept, add, del, cut };
}
