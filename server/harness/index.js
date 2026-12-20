// External harnesses (Claude Code, Codex, Grok Build, Antigravity, the trial ACP agents of acp-list.js: OpenCode …,
// and Gemini CLI) as model providers.
//   - MODULES is the order of every harness list on screen (OPTIONS, SETUP, the model menus, PARTY SELECT).
//     Gemini CLI is last: since 2026-06 it no longer accepts a personal Google sign-in (API key only), and
//     Antigravity is Google's tool for those users.
//   - status (installed? signed in? plan) and the harness's own model list are cached here and
//     refreshed in the background, so the model menus never wait on a CLI
//   - Settings asks providers() for the "claude-code" / "codex" provider entries
//   - a session whose model is "<harness>/<model id>" runs its turns through that harness
//   - a trial agent (TRIAL) is listed with what does not work with it yet (MISSING), whether Crunch Code may use
//     it for its own jobs (HELPER), and whether it may be the backstage model (BACKSTAGE: Antigravity 'chosen')
import * as claude from './claude.js';
import * as codex from './codex.js';
import * as grok from './grok.js';
import * as gemini from './gemini.js';
import { ACP_HARNESSES } from './acp-agents.js';

const MODULES = [claude, codex, grok, ...ACP_HARNESSES, gemini];
const STALE_MS = 10 * 60 * 1000;

// Opt-in test hook (CRUNCH_TEST_HARNESSES): restrict background CLI probing at boot
// in test servers that only need a subset of harnesses (or "off"/"none"/"0" for none).
// Production leaves this unset so every harness refreshes normally.
function testHarnessFilter() {
  const raw = process.env.CRUNCH_TEST_HARNESSES;
  if (raw == null || !String(raw).trim()) return null;
  const s = String(raw).trim().toLowerCase();
  if (s === 'off' || s === 'none' || s === '0' || s === 'false') return new Set();
  if (s === 'all' || s === '*') return null;
  return new Set(s.split(',').map((x) => x.trim()).filter(Boolean));
}

export const HARNESS_IDS = MODULES.map((m) => m.ID);

function providerSig(s) {
  const ready = !!(s.installed && s.loggedIn);
  const reason = s.installed === false ? 'notInstalled' : s.installed && !s.loggedIn ? 'notLoggedIn' : s.installed == null ? 'checking' : '';
  const models = (s.models || []).map((m) => `${m.id}\0${m.label || ''}\0${m.vision !== false ? 1 : 0}\0${Array.isArray(m.efforts) ? m.efforts.join(',') : ''}`).join('\n');
  return `${ready ? 1 : 0}|${reason}|${models}`;
}

export class HarnessRegistry {
  constructor(modules = MODULES) {
    this._modules = modules;
    this.state = new Map(modules.map((m) => [m.ID, { id: m.ID, label: m.LABEL, installHint: m.INSTALL_HINT, loginMethods: m.LOGIN_METHODS.map((x) => x.id), ...(m.TRIAL ? { trial: true, missing: m.MISSING || [], helper: m.HELPER !== false, checked: m.CHECKED || null, backstage: m.BACKSTAGE || null } : m.BACKSTAGE ? { backstage: m.BACKSTAGE } : {}), checking: false, checkedAt: 0, installed: null, loggedIn: false, version: '', account: null, models: [], error: null }]));
    this.pending = new Map();
    this.listeners = new Set();
  }

  onChange(fn) {
    if (typeof fn !== 'function') return () => {};
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify(info) {
    for (const fn of this.listeners) {
      try {
        fn(info);
      } catch {
        /* listener errors must not break probing */
      }
    }
  }

  mod(id) {
    return this._modules.find((m) => m.ID === id) || null;
  }

  has(id) {
    return this.state.has(id);
  }

  snapshot() {
    return [...this.state.values()].map((s) => ({ ...s, models: s.models.slice() }));
  }

  get(id) {
    return this.state.get(id) || null;
  }

  // Wait briefly for an initial or in-flight probe of one harness to settle,
  // so a send right after boot does not fail with "checking" while the CLI check finishes.
  waitProbe(id, timeoutMs = 5000) {
    const s = this.state.get(id);
    if (!s) return Promise.resolve(null);
    const job = this.pending.get(id) || (s.installed == null ? this.refresh(id) : null);
    if (!job) return Promise.resolve(s);
    if (!(timeoutMs > 0)) return job;
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(this.state.get(id) || null);
      };
      const timer = setTimeout(done, timeoutMs);
      job.then(done, done);
    });
  }

  // re-check one harness: status, then (when signed in) its model list
  refresh(id, { force = false } = {}) {
    const s = this.state.get(id);
    if (!s) return Promise.resolve(null);
    if (this.pending.has(id)) return this.pending.get(id);
    if (!force && s.checkedAt && Date.now() - s.checkedAt < STALE_MS) return Promise.resolve(s);
    const m = this.mod(id);
    s.checking = true;
    const job = (async () => {
      const before = providerSig(s);
      try {
        const st = await m.status();
        Object.assign(s, { installed: !!st.installed, loggedIn: !!st.loggedIn, version: st.version || '', account: st.account || null, error: st.error || null });
        if (s.installed && s.loggedIn) {
          try {
            const models = await m.listModels({});
            if (models.length) s.models = models;
          } catch (err) {
            s.error = `models: ${String(err.message || err).slice(0, 200)}`;
          }
        } else if (!s.installed) {
          s.models = [];
        }
      } catch (err) {
        s.error = String(err.message || err).slice(0, 300);
      } finally {
        s.checking = false;
        s.checkedAt = Date.now();
        this.pending.delete(id);
      }
      if (providerSig(s) !== before) this.notify({ id, state: { ...s, models: s.models.slice() } });
      return s;
    })();
    this.pending.set(id, job);
    return job;
  }

  refreshAll(opts) {
    const ids = [...this.state.keys()];
    const allow = testHarnessFilter();
    if (!allow) return Promise.all(ids.map((id) => this.refresh(id, opts)));
    const now = Date.now();
    return Promise.all(
      ids.map((id) => {
        if (allow.has(id)) return this.refresh(id, opts);
        const s = this.state.get(id);
        if (s && !s.checkedAt) {
          const before = providerSig(s);
          Object.assign(s, { checking: false, checkedAt: now, installed: false, loggedIn: false, version: '', account: null, models: [], error: null });
          if (providerSig(s) !== before) this.notify({ id, state: { ...s, models: s.models.slice() } });
        }
        return Promise.resolve(s);
      }),
    );
  }

  // provider entries for the model registry (server/settings.js)
  providers() {
    return this.snapshot().map((s) => ({
      id: s.id,
      label: s.label,
      kind: 'harness',
      ...(s.trial ? { trial: true } : {}),
      models: s.models,
      ready: !!(s.installed && s.loggedIn),
      reason: s.installed === false ? 'notInstalled' : s.installed && !s.loggedIn ? 'notLoggedIn' : s.installed == null ? 'checking' : '',
    }));
  }

  login(id, method) {
    const m = this.mod(id);
    if (!m) return false;
    const ok = m.login(method);
    // the user signs in inside the terminal; check again a few times while they do
    const s = this.state.get(id);
    if (ok && s) {
      let n = 0;
      const tick = () => {
        if (++n > 40 || s.loggedIn) return;
        this.refresh(id, { force: true }).then(() => !s.loggedIn && setTimeout(tick, 4000));
      };
      setTimeout(tick, 5000);
    }
    return ok;
  }

  async logout(id) {
    const m = this.mod(id);
    if (!m) return { ok: false };
    const r = await m.logout();
    await this.refresh(id, { force: true });
    return r;
  }

  // what a harness can do: for the prohibitions { preToolHook, reasons, instructionsEachTurn } (sessions.js, the
  // GRIMOIRE page), for the backstage model { structured, toolsOff }, for skills { skills: 'claude' | 'roots' |
  // 'text' } (server/skills/; a harness that says nothing gets them as words: 'text'), and for instructions sent
  // while a turn runs { steer }: true = it can add a user message to the running turn, which the model sees from
  // its next step (runTurn reads them from opts.inbox); false = such an instruction waits for the next turn.
  // { ask }: how its own "ask the user with choices" tool becomes a choice card (server/questions.js): 'tool' (Claude
  // Code's AskUserQuestion through can_use_tool), 'request' (Codex's item/tool/requestUserInput), false (none)
  caps(id) {
    const m = this.mod(id);
    const caps = m && m.CAPS ? { ...m.CAPS } : { preToolHook: false, reasons: false, instructionsEachTurn: true };
    if (!caps.skills) caps.skills = 'text';
    if (typeof caps.steer !== 'boolean') caps.steer = false;
    if (!caps.ask) caps.ask = false;
    return caps;
  }

  // the skills a harness sees in a folder, asked without a model call (Claude Code: initialize; Codex: skills/list)
  // → [{ name, … }] or null (it cannot say, or is not installed)
  async seenSkills(id, { cwd } = {}) {
    const m = this.mod(id);
    if (!m || typeof m.seenSkills !== 'function') return null;
    return m.seenSkills({ cwd });
  }

  // non-destructive conversation rewind (Codex thread/fork); null when unsupported
  async forkThread(id, opts) {
    const m = this.mod(id);
    if (!m || typeof m.forkThread !== 'function') return null;
    return m.forkThread(opts);
  }

  runTurn(id, opts) {
    const m = this.mod(id);
    if (!m) throw new Error(`unknown harness: ${id}`);
    return m.runTurn(opts);
  }
}
