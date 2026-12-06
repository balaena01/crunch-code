// Small helpers of the orchestrator (Issue #8: moved from index.js as they were): a short one-line text, a deep copy,
// the end states of a task, the error that aborts a RAID, and the readers of a session's conversation the RAID uses.
// index.js re-exports textHistory and lastAnswer, so their importers do not change.
import { contentText } from '../tokens.js';

export const short = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};
export const clone = (v) => JSON.parse(JSON.stringify(v));
export const TERMINAL = new Set(['completed', 'failed', 'blocked', 'cancelled']);
export class Abort extends Error {}

// our own loop's conversation (OpenAI-shaped messages: tool calls, tool results, pictures) as plain text messages a
// model can read with no tools defined: the newest first kept, up to max characters. Used when the session's own
// agent plans a RAID (the harnesses continue their own conversation instead)
export function textHistory(messages, max = 60000) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || !m.role) continue;
    if (m.role === 'tool') {
      const prev = out[out.length - 1];
      const line = `[tool result${m.name ? ` of ${m.name}` : ''}] ${String(contentText(m.content) || '').slice(0, 1500)}`;
      if (prev && prev.role === 'assistant') prev.content += `\n${line}`;
      else out.push({ role: 'assistant', content: line });
      continue;
    }
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    let text = String(contentText(m.content) || '');
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) for (const c of m.tool_calls) text += `\n[tool call] ${(c.function && c.function.name) || '?'} ${String((c.function && c.function.arguments) || '').slice(0, 400)}`;
    if (text.trim()) out.push({ role: m.role, content: text });
  }
  let left = max;
  const kept = [];
  for (let i = out.length - 1; i >= 0 && left > 0; i--) {
    const c = out[i].content.length > left ? `…${out[i].content.slice(-left)}` : out[i].content;
    kept.unshift({ role: out[i].role, content: c });
    left -= c.length;
  }
  return kept;
}

// a worker's last steps as short lines (the desk's status): tool calls and results, errors, the end of its text
export function lastLines(events, n = 5) {
  const out = [];
  let text = '';
  for (const e of events || []) {
    if (e.type === 'text.delta') text += e.text || '';
    else if (e.type === 'tool.call') out.push(`→ ${e.name} ${short(e.args || '', 100)}`);
    else if (e.type === 'tool.result') out.push(`  ${e.ok === false ? '✗' : '✓'} ${short(e.summary || '', 100)}`);
    else if (e.type === 'error') out.push(`✗ ${short(e.message || '', 160)}`);
    else if (e.type === 'turn.start') text = '';
  }
  const said = text.trim().split(/\r?\n/).filter((l) => l.trim()).slice(-1)[0];
  if (said) out.push(`“${short(said, 160)}”`);
  return out.slice(-n);
}

// the last answer of the session's agent (the mock planner shows it reached the plan)
export function lastAnswer(messages) {
  for (let i = (messages || []).length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && m.role === 'assistant') {
      const text = String(contentText(m.content) || '').trim();
      if (text) return text.slice(0, 2000);
    }
  }
  return '';
}
