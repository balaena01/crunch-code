// USAGE: how much of each agent's plan or balance is used, read only from official sources:
//   - Claude Code: its own command "claude -p /usage" (no model turn)
//   - Codex: the app-server's account/rateLimits/read (no model turn)
//   - Ollama Cloud: GET https://ollama.com/api/balance and /api/usage
//   - DeepSeek: GET https://api.deepseek.com/user/balance
//   - OpenRouter: GET https://openrouter.ai/api/v1/key
//   - any other OpenAI-compatible provider: the rate-limit headers of the last answer our own loop got
//     (x-ratelimit-*), when the provider sends them
// A provider's key is sent only to that provider's own host (the host of its endpoint must be the official
// one). No e-mail address, organization or account id goes to the page.

import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import * as claude from './harness/claude.js';
import * as codex from './harness/codex.js';
import { lastRateHeaders } from './agent.js';
import { DATA_DIR } from './settings.js';

const TTL = 60 * 1000; // a result is kept this long
const MIN_FORCE = 15 * 1000; // UPDATE does not ask again sooner than this
const cache = new Map(); // item id → { at, value, job }
const USAGE_DIR = path.join(DATA_DIR, 'usage');
const HOLDS_FILE = path.join(USAGE_DIR, 'holds.json');
const HISTORY_DIR = path.join(USAGE_DIR, 'history');
const HISTORY_DAYS = 8; // kept; the page draws the last 7
const HISTORY_GAP = 10 * 60 * 1000; // one point per agent per 10 minutes at most

const readJsonFile = (p, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
};
const writeJsonFile = (p, v) => {
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(`${p}.tmp`, JSON.stringify(v));
    fs.renameSync(`${p}.tmp`, p);
  } catch {
    /* the next write tries again */
  }
};

const isLocal = (u) => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(u || '');
const hostOf = (u) => {
  try {
    return new URL(u).host.toLowerCase();
  } catch {
    return '';
  }
};
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const round2 = (v) => (v == null ? null : Math.round(v * 100) / 100);
const pctUsed = (used, limit) => (limit > 0 ? Math.max(0, Math.min(999, (used / limit) * 100)) : null);

// GET a JSON document with the key as a bearer token → { status, json } (the key never appears in an error)
export function getJson(url, key, { timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') return reject(new Error('https only'));
    const req = https.request(u, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${key}`, 'User-Agent': 'crunch-code' }, timeout }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        body += c;
        if (body.length > 512 * 1024) req.destroy(new Error('answer too big'));
      });
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(body);
        } catch {
          json = null;
        }
        if (res.statusCode !== 200) {
          const why = (json && (typeof json.error === 'string' ? json.error : json.error && json.error.message)) || body.slice(0, 160);
          return reject(new Error(`HTTP ${res.statusCode}${why ? `: ${String(why).split(key).join('…').slice(0, 200)}` : ''}`));
        }
        if (!json) return reject(new Error('not JSON'));
        resolve(json);
      });
    });
    req.on('timeout', () => req.destroy(new Error(`no answer in ${Math.round(timeout / 1000)} s`)));
    req.on('error', (e) => reject(new Error(String(e.message || e).split(key).join('…').slice(0, 200))));
    req.end();
  });
}

// ── the shapes the page draws: bars (a used share of a window) and lines (a number with a key) ──
// bar: { minutes, label, scope, usedPercent, resetsAt, amount? }   line: { key, ...values }

export function shapeOllama(balance = {}, usage = null) {
  const bars = [];
  const lines = [];
  const inc = balance.included && typeof balance.included === 'object' ? balance.included : {};
  if (inc.session || inc.weekly) {
    // older plans: a session limit and a weekly limit, as the share that is left
    for (const [k, w] of [['session', inc.session], ['weekly', inc.weekly]]) {
      if (!w || num(w.remaining_percent) == null) continue;
      bars.push({ minutes: k === 'weekly' ? 10080 : null, label: k === 'session' ? 'session' : '', scope: '', usedPercent: round2(100 - num(w.remaining_percent)), resetsAt: Date.parse(w.resets_at) || null });
    }
  }
  if (num(inc.allowance_usd) != null && num(inc.balance_usd) != null) {
    const left = num(inc.balance_usd);
    const all = num(inc.allowance_usd);
    bars.push({ minutes: null, label: 'period', scope: '', usedPercent: round2(pctUsed(all - left, all)), resetsAt: Date.parse(inc.period && inc.period.until) || null, amount: { unit: 'USD', left: round2(left), of: round2(all) } });
  }
  const bought = balance.purchased && num(balance.purchased.balance_usd);
  if (bought) lines.push({ key: 'purchasedUsd', value: round2(bought) });
  const t = usage && usage.totals;
  if (t && num(t.request_count) != null) lines.push({ key: 'used7d', requests: num(t.request_count), usd: t.usage_usd == null ? null : Math.round(num(t.usage_usd) * 10000) / 10000, input: num(t.input_tokens), output: num(t.output_tokens) });
  return { bars, lines };
}

export function shapeDeepseek(j = {}) {
  const lines = [];
  for (const b of Array.isArray(j.balance_infos) ? j.balance_infos.slice(0, 4) : []) {
    lines.push({ key: 'balance', currency: String(b.currency || '').slice(0, 8), value: num(b.total_balance), granted: num(b.granted_balance), toppedUp: num(b.topped_up_balance) });
  }
  if (j.is_available === false) lines.push({ key: 'unavailable' });
  return { bars: [], lines, blocked: j.is_available === false };
}

const RESET_MIN = { daily: 1440, weekly: 10080, monthly: null };
export function shapeOpenRouter(j = {}) {
  const d = j.data && typeof j.data === 'object' ? j.data : {};
  const bars = [];
  const lines = [];
  const limit = num(d.limit);
  if (limit != null && num(d.limit_remaining) != null) {
    const left = num(d.limit_remaining);
    bars.push({ minutes: RESET_MIN[d.limit_reset] ?? null, label: d.limit_reset === 'monthly' ? 'month' : d.limit_reset ? '' : 'total', scope: '', usedPercent: round2(pctUsed(limit - left, limit)), resetsAt: null, amount: { unit: 'credits', left: round2(left), of: round2(limit) } });
  }
  const free = d.free_model_daily_requests;
  if (free && num(free.limit)) bars.push({ minutes: 1440, label: '', scope: 'free', usedPercent: round2(pctUsed(num(free.used) || 0, num(free.limit))), resetsAt: null, amount: { unit: 'requests', left: Math.max(0, num(free.limit) - (num(free.used) || 0)), of: num(free.limit) } });
  if (num(d.usage_daily) != null) lines.push({ key: 'spent', day: round2(num(d.usage_daily)), week: round2(num(d.usage_weekly)), month: round2(num(d.usage_monthly)), unit: 'credits' });
  if (d.is_free_tier) lines.push({ key: 'freeTier' });
  return { bars, lines };
}

// the x-ratelimit-* headers of the last answer → bars (requests, tokens) relative to the time they came
const DUR = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
function resetMs(v, at) {
  const s = String(v || '').trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return at + Number(s) * 1000;
  let ms = 0;
  let hit = false;
  for (const m of s.matchAll(DUR)) {
    hit = true;
    ms += Number(m[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[m[2]];
  }
  if (hit) return at + ms;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}
export function shapeHeaders(seen) {
  if (!seen) return null;
  const h = seen.headers || {};
  const bars = [];
  for (const kind of ['requests', 'tokens']) {
    const limit = num(h[`x-ratelimit-limit-${kind}`]);
    const left = num(h[`x-ratelimit-remaining-${kind}`]);
    if (limit == null || left == null) continue;
    bars.push({ minutes: null, label: kind, scope: '', usedPercent: round2(pctUsed(limit - left, limit)), resetsAt: resetMs(h[`x-ratelimit-reset-${kind}`], seen.at), amount: { unit: kind, left, of: limit } });
  }
  return bars.length ? { bars, seenAt: seen.at } : null;
}

// ── the items ──────────────────────────────────────────────────────────
async function harnessItem(h) {
  const base = { id: h.id, label: h.label, kind: 'harness', plan: (h.account && h.account.plan) || '' };
  if (!h.loggedIn) return { ...base, state: 'notLoggedIn' };
  if (h.id === 'claude-code') return { ...base, ...(await claude.usage({ version: h.version, cwd: DATA_DIR })) };
  if (h.id === 'codex') {
    const r = await codex.usage({ cwd: DATA_DIR });
    return { ...base, ...r, plan: r.plan || base.plan };
  }
  return { ...base, state: 'none' };
}

async function providerItem(p) {
  const base = { id: p.id, label: p.label, kind: 'api', plan: '' };
  if (isLocal(p.baseURL)) return { ...base, state: 'local' };
  const host = hostOf(p.baseURL);
  const key = p.apiKey;
  try {
    if (host === 'ollama.com' && key) {
      const [bal, use] = await Promise.all([getJson('https://ollama.com/api/balance', key), getJson('https://ollama.com/api/usage?range=7d', key).catch(() => null)]);
      return { ...base, state: 'ok', source: 'GET https://ollama.com/api/balance', ...shapeOllama(bal, use) };
    }
    if (host === 'api.deepseek.com' && key) return { ...base, state: 'ok', source: 'GET https://api.deepseek.com/user/balance', ...shapeDeepseek(await getJson('https://api.deepseek.com/user/balance', key)) };
    if (host === 'openrouter.ai' && key) return { ...base, state: 'ok', source: 'GET https://openrouter.ai/api/v1/key', ...shapeOpenRouter(await getJson('https://openrouter.ai/api/v1/key', key)) };
  } catch (err) {
    return { ...base, state: 'error', error: String(err.message || err).slice(0, 300) };
  }
  const seen = shapeHeaders(lastRateHeaders(p.baseURL));
  return seen ? { ...base, state: 'ok', source: 'x-ratelimit-* headers', ...seen, lines: [] } : { ...base, state: 'none' };
}

function cached(key, force, make) {
  const c = cache.get(key);
  const now = Date.now();
  if (c && c.job) return c.job;
  if (c && c.value && now - c.at < (force ? MIN_FORCE : TTL)) return Promise.resolve(c.value);
  const job = make()
    .catch((err) => ({ state: 'error', error: String(err.message || err).slice(0, 300) }))
    .then((value) => {
      const v = { ...value, key, at: Date.now() };
      cache.set(key, { at: v.at, value: v });
      record(key, v);
      return v;
    });
  cache.set(key, { ...(c || {}), job });
  return job;
}

// ── for the RAID: models whose plan is nearly used up ─────────────────────
// one model against one agent's last values → { pct, minutes, label, scope } of its fullest window at or above
// the threshold, or null. A window without a scope covers every model of that agent; a scoped one ("Fable",
// "Opus") the models whose id or label contains it; OpenRouter's free-model requests are left out.
export function nearLimitFrom(value, model, threshold = 90) {
  if (!value || value.state !== 'ok') return null;
  const name = `${model.id || ''} ${model.label || ''}`.toLowerCase();
  let top = null;
  const now = Date.now();
  for (const b of value.bars || []) {
    if (b.scope === 'free' || (b.scope && !name.includes(String(b.scope).toLowerCase()))) continue;
    if (b.resetsAt && b.resetsAt <= now) continue; // the window has reset since this was read
    const pct = Number(b.usedPercent);
    if (!(pct >= threshold)) continue;
    if (!top || pct > top.pct) top = { pct: Math.round(pct), minutes: b.minutes || null, label: b.label || '', scope: b.scope || '' };
  }
  if (!top && value.blocked) top = { pct: 100, minutes: null, label: '', scope: '' };
  return top;
}

// → (ref) → nearLimitFrom(...) from the values already read (nothing is read here; values older than maxAge
// are not used). The page reads them again every 15 minutes while it is open (USAGE button).
export function nearLimit(models, { threshold = 90, maxAge = 30 * 60 * 1000 } = {}) {
  const byRef = new Map((models || []).map((m) => [m.ref, m]));
  return (ref) => {
    const m = byRef.get(ref);
    if (!m) return null;
    const prov = m.provider || String(ref).split('/')[0];
    const c = cache.get(`h:${prov}`) || cache.get(`p:${prov}`);
    if (!c || !c.value || Date.now() - c.at > maxAge) return null;
    return nearLimitFrom(c.value, m, threshold);
  };
}

// ── a window used up: the models it covers are not picked by themselves until it resets ──
// A 'limit' event with level 'reached' and a reset time (server/harness/claude.js, codex.js) holds the
// agent's models (a scoped window: the models it names) until then. Kept in DATA_DIR/usage/holds.json.
let holds = null;
const loadHolds = () => {
  if (!holds) holds = (readJsonFile(HOLDS_FILE, []) || []).filter((x) => x && x.until > Date.now());
  return holds;
};

export function noteLimit(ev) {
  if (!ev || ev.type !== 'limit') return;
  const key = `h:${ev.source}`;
  const c = cache.get(key);
  if (c && !c.job) cache.delete(key); // the next read is a fresh one
  if (ev.level !== 'reached' || !(ev.resetsAt > Date.now())) return;
  const list = loadHolds().filter((x) => x.until > Date.now() && !(x.source === ev.source && x.scope === (ev.scope || '') && x.minutes === (ev.minutes || null)));
  list.push({ source: ev.source, label: ev.label || ev.source, scope: ev.scope || '', minutes: ev.minutes || null, until: ev.resetsAt, at: Date.now() });
  holds = list;
  writeJsonFile(HOLDS_FILE, holds);
}

// one model → the hold that covers it (the latest reset), or null
export function holdFor(model) {
  const now = Date.now();
  const name = `${model.id || ''} ${model.label || ''}`.toLowerCase();
  const prov = model.provider || String(model.ref || '').split('/')[0];
  let top = null;
  for (const x of loadHolds()) {
    if (x.until <= now || x.source !== prov || (x.scope && !name.includes(x.scope.toLowerCase()))) continue;
    if (!top || x.until > top.until) top = x;
  }
  return top;
}

// → (ref) → holdFor(...) for the RAID (raidBench) and the roster
export function limitHolds(models) {
  const byRef = new Map((models || []).map((m) => [m.ref, m]));
  return (ref) => {
    const m = byRef.get(ref);
    return m ? holdFor(m) : null;
  };
}

// ── history: a point per read (bars only), 8 days, one file per agent ──
const histFile = (key) => path.join(HISTORY_DIR, `${key.replace(/[^a-z0-9-]+/gi, '_')}.json`);
const barId = (b) => `${b.minutes || b.label || 'w'}|${b.scope || ''}`;
function record(key, v) {
  if (!v || v.state !== 'ok' || !(v.bars || []).length) return;
  const file = histFile(key);
  const h = readJsonFile(file, null) || { series: {}, points: [] };
  const last = h.points[h.points.length - 1];
  if (last && v.at - last[0] < HISTORY_GAP) return;
  const vals = {};
  for (const b of v.bars) {
    if (b.scope === 'free' || !Number.isFinite(Number(b.usedPercent))) continue;
    const id = barId(b);
    h.series[id] = { minutes: b.minutes || null, label: b.label || '', scope: b.scope || '' };
    vals[id] = Math.round(Number(b.usedPercent) * 10) / 10;
  }
  if (!Object.keys(vals).length) return;
  h.points.push([v.at, vals]);
  const from = Date.now() - HISTORY_DAYS * 86400000;
  h.points = h.points.filter((p) => p[0] >= from);
  writeJsonFile(file, h);
}

// GET /api/usage/history: every agent's points of the last 7 days → { items: { key: { series, points } } }
export function usageHistory(deps) {
  const from = Date.now() - 7 * 86400000;
  const items = {};
  for (const tg of targets(deps)) {
    const h = readJsonFile(histFile(tg.key), null);
    if (h && Array.isArray(h.points)) items[tg.key] = { series: h.series || {}, points: h.points.filter((p) => p[0] >= from) };
  }
  return { items, from, to: Date.now() };
}

// every agent the user has: installed harnesses, providers with a key (or on this computer)
function targets({ settings, harnesses }) {
  const out = [];
  for (const h of harnesses.snapshot()) if (h.installed) out.push({ key: `h:${h.id}`, id: h.id, label: h.label, kind: 'harness', make: () => harnessItem(h) });
  for (const p of settings.providers()) {
    if (p.kind === 'mock' || !p.models.length || !(p.apiKey || p.noKey)) continue;
    out.push({ key: `p:${p.id}`, id: p.id, label: p.label, kind: 'api', make: () => providerItem(p) });
  }
  return out;
}

// GET /api/usage: the list at once (with what is still fresh), so the page can draw every card before reading
export function usageList(deps) {
  return {
    items: targets(deps).map(({ key, id, label, kind }) => {
      const c = cache.get(key);
      return { key, id, label, kind, value: c && c.value && Date.now() - c.at < TTL ? c.value : null };
    }),
  };
}

// GET /api/usage/item?key=…: one agent, read now (or the result of the last 60 s; UPDATE: the last 15 s)
export function usageItem(deps, key, force = false) {
  const tg = targets(deps).find((x) => x.key === key);
  return tg ? cached(key, force, tg.make).then((v) => ({ ...v, id: tg.id, label: tg.label, kind: tg.kind })) : null;
}

// every agent at once (the tests)
export async function readUsage(deps, force = false) {
  return { items: await Promise.all(targets(deps).map((tg) => usageItem(deps, tg.key, force))), at: Date.now() };
}
