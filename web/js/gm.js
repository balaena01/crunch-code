// GameMaster on the page (server/gm/; docs/internal/manager-v1.md A): its own tab at the left end of the tab strip
// (web/js/sessions.js SessionBar renderGm), Alt+0, its row on top of SESSION SELECT, its menu, and the button on a
// phone's top bar.
//   open()          GameMaster's session; the first time, the NEW SESSION screen in its own mode (the model only: its
//                   folder is fixed; it starts with EDIT), then POST /api/gm/start. A hidden one is shown again (PATCH
//                   /api/gm)
//   menu(anchor)    open · wake on notices ON / OFF · wake even near the usage limit ON / OFF · CI after a push · the
//                   morning summary · how it tells you (quiet / normal / all) · the quiet time · start over (a new
//                   conversation, the LOG stays) · hide
//   wakeNow()       "Read now" on the line of held notices (heldLine): POST /api/gm/wake
import { api } from './api.js';
import { t } from './i18n.js';
import { ic } from './icons.js';
import { showPopover, hidePopover, closeOnOutside } from './popover.js';

// how GameMaster tells you (server/gm/notify.js LEVELS, QUIET_PRESETS): the menu steps through them
const LEVELS = ['quiet', 'normal', 'all'];
const QUIET = [null, { from: '23:00', to: '07:00' }, { from: '00:00', to: '08:00' }, { from: '22:00', to: '06:00' }];

export class GmUi {
  // deps: { hub, newDialog, focusSession, toast, colors: { red, mint }, tick }
  constructor(deps) {
    Object.assign(this, deps);
    this.root = document.createElement('div');
    this.root.className = 'model-menu perm-menu gmaster-menu';
    this.root.hidden = true;
    this.root.setAttribute('role', 'menu');
    this.root.setAttribute('aria-label', 'GameMaster');
    document.body.appendChild(this.root);
    closeOnOutside(this);
  }

  get isOpen() {
    return !this.root.hidden;
  }

  async open() {
    const g = this.hub.gm();
    try {
      if (g) {
        if (g.gm && g.gm.shown === false) this.upsert(await api('PATCH', '/api/gm', { shown: true }));
        await this.focusSession(g.id);
        return;
      }
      const res = await this.newDialog.open({ mode: 'gm' });
      if (!res) return;
      // (its folder is fixed: the server makes it, server/gm/host.js)
      const r = await api('POST', '/api/gm/start', { modelRef: res.modelRef, effort: res.effort, permission: 'edit' });
      this.upsert(r);
      if (r.session) await this.focusSession(r.session.id);
    } catch (err) {
      this.toast(err.message, this.colors.red);
    }
  }

  upsert(r) {
    if (r && r.session) this.hub.upsert(r.session);
  }

  // "CI after a push" ON or OFF (server/gm/ci.js). Turning it on asks gh first: without it, the reason as a toast
  async setCi(on) {
    try {
      this.upsert(await api('PATCH', '/api/gm', { ci: { on: on === true } }));
      if (on) this.toast(t('gmaster.ci.onDone'), this.colors.mint);
    } catch (err) {
      this.toast(err.message, this.colors.red);
      // (its session again: the menu shows the reason next time)
      try {
        this.upsert(await api('GET', '/api/gm'));
      } catch {
        /* the next update brings it */
      }
    }
  }

  // "wake even near the usage limit" ON or OFF (the menu's item; the line of held notices' "Turn on")
  async overUsage(on) {
    try {
      this.upsert(await api('PATCH', '/api/gm', { wake: { overUsage: on === true } }));
    } catch (err) {
      this.toast(err.message, this.colors.red);
    }
  }

  // the user's press on "Read now": GameMaster reads the held notices in a turn now (this once, whatever held it)
  async wakeNow() {
    try {
      this.upsert(await api('POST', '/api/gm/wake', {}));
    } catch (err) {
      this.toast(t('gmaster.held.failed', { error: err.message }), this.colors.red);
    }
  }

  close(refocus = false) {
    hidePopover(this, refocus);
  }

  menu(anchor) {
    if (this.isOpen) return this.close();
    const g = this.hub.gm();
    this.root.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'mm-head';
    head.innerHTML = `<b>${ic('gm')} GameMaster</b><small></small>`;
    head.querySelector('small').textContent = g ? g.modelLabel || '' : t('gmaster.tab.startTitle');
    this.root.appendChild(head);
    const item = (label, fn, { danger = false } = {}) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `pm-row gmaster-mi${danger ? ' danger' : ''}`;
      b.innerHTML = '<span class="mm-check"></span><i class="pm-icon"></i><span class="pm-text"><b></b></span>';
      b.querySelector('b').textContent = label;
      b.addEventListener('click', async () => {
        this.close();
        try {
          await fn();
        } catch (err) {
          this.toast(err.message, this.colors.red);
        }
      });
      this.root.appendChild(b);
      return b;
    };
    item(t('gmaster.menu.open'), () => this.open());
    if (g) {
      const wakeOn = !g.gm || g.gm.wake.on !== false;
      item(t(wakeOn ? 'gmaster.menu.wakeOn' : 'gmaster.menu.wakeOff'), async () => this.upsert(await api('PATCH', '/api/gm', { wake: { on: !wakeOn } })));
      // (the usage hold only: the other holds stay. Off at first)
      const over = !!(g.gm && g.gm.wake.overUsage);
      item(t(over ? 'gmaster.menu.overUsageOn' : 'gmaster.menu.overUsageOff'), () => this.overUsage(!over));
      // CI after a push (server/gm/ci.js): off at first; without gh (or logged out) it says why and stays off
      const ci = (g.gm && g.gm.ci) || { on: false };
      item(`${t(ci.on ? 'gmaster.menu.ciOn' : 'gmaster.menu.ciOff')}${!ci.on && ci.reason ? ` ${t(`gmaster.menu.ciWhy.${ci.reason === 'notLoggedIn' ? 'notLoggedIn' : 'notInstalled'}`)}` : ''}`, () => this.setCi(!ci.on));
      // the morning summary (server/gm/host.js setMorning): a schedule every day at its time; off at first
      const morning = (g.gm && g.gm.morning) || { on: false, at: '08:00' };
      item(t(morning.on ? 'gmaster.menu.morningOn' : 'gmaster.menu.morningOff', { at: morning.at || '08:00' }), async () => {
        this.upsert(await api('PATCH', '/api/gm', { morning: { on: !morning.on } }));
        if (!morning.on) this.toast(t('gmaster.menu.morningOnDone', { at: morning.at || '08:00' }), this.colors.mint);
      });
      // the nightly tidy of its notes (server/gm/host.js setDream): every day at its time; off at first. Its last time
      // is said when it rested (its model's plan was used 70 % or more)
      const dream = (g.gm && g.gm.dream) || { on: false, at: '03:00', last: null };
      const rested = dream.last && dream.last.ran === false && Number.isFinite(dream.last.pct) ? t('gmaster.menu.dreamRested', { pct: dream.last.pct }) : '';
      item(`${t(dream.on ? 'gmaster.menu.dreamOn' : 'gmaster.menu.dreamOff', { at: dream.at || '03:00' })}${rested}`, async () => {
        this.upsert(await api('PATCH', '/api/gm', { dream: { on: !dream.on } }));
        if (!dream.on) this.toast(t('gmaster.menu.dreamOnDone', { at: dream.at || '03:00' }), this.colors.mint);
      });
      // its notes still one notes.md (no notes/index.md): "Split my notes" — the server keeps a copy, then GameMaster
      // splits it in a turn (server/gm/host.js splitNotes)
      const notes = (g.gm && g.gm.notes) || {};
      if (notes.old && !notes.index) {
        item(t('gmaster.menu.splitNotes', { kb: notes.oldKB || 0 }), async () => {
          const r = await api('PATCH', '/api/gm', { splitNotes: true });
          this.upsert(r);
          this.toast(t('gmaster.menu.splitNotesDone', { backup: (r.gm && r.gm.notes && r.gm.notes.backup) || '' }), this.colors.mint);
        });
      }
      // how it tells you (server/gm/notify.js): the level (quiet → normal → all → quiet), and the quiet time (none →
      // 23–7 → 0–8 → 22–6 → none). Each press moves to the next; a toast says what it does now
      const nv = (g.gm && g.gm.notify) || { level: 'normal', quiet: null };
      const level = LEVELS.includes(nv.level) ? nv.level : 'normal';
      item(t('gmaster.menu.level', { level: t(`gmaster.level.${level}`) }), async () => {
        const next = LEVELS[(LEVELS.indexOf(level) + 1) % LEVELS.length];
        this.upsert(await api('PATCH', '/api/gm', { notify: { level: next } }));
        this.toast(t(`gmaster.level.done.${next}`), this.colors.mint);
      });
      const qi = QUIET.findIndex((q) => (q ? !!nv.quiet && nv.quiet.from === q.from && nv.quiet.to === q.to : !nv.quiet));
      const range = (q) => (q ? `${q.from}–${q.to}` : t('gmaster.quiet.none'));
      item(t('gmaster.menu.quiet', { range: range(nv.quiet) }), async () => {
        const next = QUIET[(qi + 1) % QUIET.length];
        this.upsert(await api('PATCH', '/api/gm', { notify: { quiet: next } }));
        this.toast(next ? t('gmaster.quiet.done', { range: range(next) }) : t('gmaster.quiet.doneNone'), this.colors.mint);
      });
      item(t('gmaster.menu.reset'), async () => {
        this.upsert(await api('POST', '/api/gm/reset', {}));
        this.toast(t('gmaster.menu.resetDone'), this.colors.mint);
      }, { danger: true });
      item(t('gmaster.menu.hide'), async () => this.upsert(await api('PATCH', '/api/gm', { shown: false })));
    }
    if (this.tick) this.tick();
    showPopover(this, anchor);
  }
}

// waking GameMaster is held while a notice that wakes it waits (server/gm/host.js view: held, heldPct, wakes, notices):
// the line above its input (main.js paintGmHeld) and in its TODO's "waiting for you" (gm-todo.js), with "Read now".
// "起こすのを止めています（理由: 使用量 91%）。届いた報告 3 件" → its words, or '' (nothing held or waiting; its turn runs)
export function heldLine(g) {
  const v = g && g.kind === 'gm' ? g.gm : null;
  if (!v || !v.held || !v.wakes || g.running) return '';
  const why = v.held === 'usage' ? (Number.isFinite(v.heldPct) ? t('gmaster.held.why.usage', { pct: v.heldPct }) : t('gmaster.held.why.usageNear')) : t(`gmaster.held.why.${v.held}`, { n: v.wake ? v.wake.max : 10 });
  return t('gmaster.held.line', { why, n: v.notices || 0 });
}

// how GameMaster's children are doing, for the line above its input: "子 3: 作業中 1 · 待ち 1 · 完了 1"
export function kidsLine(hub) {
  const kids = hub.all().filter((s) => s.kind !== 'gm' && !s.archived && (s.gmBy || s.gmWatched));
  if (!kids.length) return '';
  const n = (st) => kids.filter((s) => s.state === st).length;
  const parts = [
    ['working', n('working')],
    ['waiting', n('blocked')],
    ['done', n('done')],
    ['error', n('error')],
    ['idle', n('idle')],
  ]
    .filter(([, v]) => v > 0)
    .map(([k, v]) => t(`gmaster.kids.${k}`, { n: v }));
  return t('gmaster.kids', { n: kids.length, parts: parts.join(' · ') });
}

// one notice in the LOG, in the page's language (the items: server/gm/prompts.js noticeView)
//   "#4「スクリーンショット」が BOSS を待っている: run_command npm run shot"
export function noticeLine(x) {
  const v = { n: x.n || '?', title: x.title || '', detail: x.detail || '' };
  let line = '';
  if (x.k === 'end') {
    line = t(x.sub === 'error' ? 'gmaster.n.end.error' : 'gmaster.n.end.ok', v);
    // a character session (the studio): the pictures drawn, not drawn, and the count's differences
    const studio = x.studio ? [x.drawn && x.drawn.length ? t('gmaster.n.drew', { list: x.drawn.join(', ') }) : '', x.failed && x.failed.length ? t('gmaster.n.notDrawn', { list: x.failed.join(', ') }) : '', x.counted ? t('gmaster.n.count', { n: x.diffs || 0 }) : ''] : [];
    // a RAID's or SWARM's turn: its result in numbers ("RAID: 3/4 タスクできた · 失敗 1 · マージ merged")
    const p = x.pt;
    const party = p ? [t('gmaster.n.pt', { kind: p.kind === 'swarm' ? 'SWARM' : 'RAID', done: p.done || 0, total: p.total || 0 }), p.failed ? t('gmaster.n.ptFailed', { n: p.failed }) : '', p.merge && p.merge !== 'none' ? t('gmaster.n.ptMerge', { status: p.merge }) : '', p.boss ? t('gmaster.n.ptBoss', { n: p.boss }) : ''] : [];
    const more = [x.min ? t('gmaster.n.min', { n: x.min }) : '', x.files ? t('gmaster.n.files', { n: x.files }) : '', ...studio, ...party].filter(Boolean);
    if (more.length) line += ` (${more.join(' · ')})`;
  } else if (x.k === 'boss') line = t(`gmaster.n.boss.${['warning', 'card', 'party', 'review'].includes(x.sub) ? x.sub : 'approval'}`, v);
  // a RAID's or SWARM's problem (server/gm/party.js): a failed task or merge, a stalled AI, no AI can work, 80 % of the time
  else if (x.k === 'party') line = t(`gmaster.n.party.${['taskFailed', 'mergeFailed', 'stalled', 'allResting', 'limitNear'].includes(x.sub) ? x.sub : 'taskFailed'}`, { ...v, kind: x.pkind === 'swarm' ? 'SWARM' : 'RAID' });
  // a CI watch's end (server/gm/ci.js): "CI が失敗した: demo main @abc1234（#3）· 落ちたジョブ: test / unit"
  else if (x.k === 'ci') {
    const sub = ['success', 'failure', 'cancelled', 'none', 'timeout', 'error'].includes(x.sub) ? x.sub : 'error';
    line = t(`gmaster.n.ci.${sub}`, { repo: x.repo || '?', branch: x.branch ? ` ${x.branch}` : '', sha: x.sha || '', who: x.n ? t('gmaster.n.ci.by', { n: x.n }) : '' });
    if (sub === 'failure' && Array.isArray(x.jobs) && x.jobs.length) line += t('gmaster.n.ci.jobs', { list: x.jobs.join(', ') });
  } else if (x.k === 'held') line = t('gmaster.n.held', v);
  else if (x.k === 'skill') line = t('gmaster.n.skill', v);
  // a timer that came (server/gm/timers.js): GameMaster's own, a time you set on a TODO item, the morning summary
  else if (x.k === 'timer') line = `${t(`gmaster.n.timer.${['user', 'morning', 'dream'].includes(x.sub) ? x.sub : 'gm'}`, v)}${x.late ? t('gmaster.n.timer.late', { n: x.late }) : ''}`;
  // a deferred approval's answer (server/gm/host.js deferredNotice): run after "allow" (done, or did not go through),
  // refused, expired
  else if (x.k === 'deferred') line = t(`gmaster.n.deferred.${['done', 'failed', 'refused', 'expired'].includes(x.sub) ? x.sub : 'failed'}`, v);
  // a notice kept to be told together (server/gm/notify.js digest): marked so
  return line && x.dg ? t('gmaster.n.digest', { line }) : line;
}
export const noticeLines = (items) => (Array.isArray(items) ? items.map(noticeLine).filter(Boolean) : []);

// a GameMaster tool's LOG line: what it did, in a few words ("指示を送った · #3")
export const GM_TOOLS = new Set(['sessions_list', 'session_read', 'session_create', 'session_send', 'session_tell', 'session_stop', 'session_rename', 'session_archive', 'session_delete', 'session_set', 'session_watch', 'boss_list', 'boss_detail', 'boss_note', 'files_changed', 'commit_plan', 'workflows_list', 'party_read', 'party_cancel_task', 'ci_watch', 'folder_add', 'todo_list', 'todo_add', 'todo_update', 'timer_add', 'timer_list', 'timer_remove', 'deferred_list', 'deferred_cancel', 'notify_user', 'server_restart', 'always_list', 'always_revoke', 'usage_read', 'models_list', 'folder_read', 'characters_list', 'character_read', 'character_image', 'character_create', 'character_set', 'character_run']);
// the tools that can be deferred (they ask every time: server/gm/host.js defer): what they ask, for the LOG row of a
// deferred call ("カードで聞いた: セッションの削除 · #14")
const DEFERRABLE = new Set(['session_delete', 'server_restart', 'folder_add', 'party_cancel_task', 'session_send', 'session_create', 'session_set', 'character_run']);
// deferred: the call answered "Deferred" (its card waits for the user; nothing was done yet)
export function gmToolLabel(name, args, { deferred = false } = {}) {
  if (!GM_TOOLS.has(name)) return null;
  let a = {};
  try {
    a = typeof args === 'string' ? JSON.parse(args) : args || {};
  } catch {
    a = {};
  }
  const verb = deferred && DEFERRABLE.has(name) ? t('gmaster.tool.deferred', { what: t(`gmaster.ask.${name}`) }) : t(`gmaster.tool.${name}`);
  // the studio's tools: the character, and the action or the picture ("動きを始めた · gm-chara · TRIAL")
  if (name.startsWith('character') && name !== 'characters_list') {
    const what = [a.id ? String(a.id).slice(0, 32) : a.name ? String(a.name).slice(0, 32) : '', a.action ? String(a.action).toUpperCase() : '', a.file ? String(a.file).slice(0, 40) : ''].filter(Boolean).join(' · ');
    return `${verb}${what ? ` · ${what}` : ''}`;
  }
  // "#3" or "3" as the number; a session id by its first characters (the row's args say the rest)
  const raw = a.id != null ? String(a.id).trim() : '';
  // (party_cancel_task: the task too, "RAID のタスクを止めた · #5 t2")
  const target = `${/^#?\d+$/.test(raw) ? `#${raw.replace('#', '')}` : raw.slice(0, 6)}${name === 'party_cancel_task' && a.task ? ` ${String(a.task).slice(0, 8)}` : ''}`;
  // folder_read: the file it read ("読んだ · README.md")
  // commit_plan: the folder and how many commits ("コミットの分け方を作った · adhd_herness · 3")
  const plan = name === 'commit_plan' ? [String(a.folder || '').split(/[\\/]/).filter(Boolean).pop() || '', Array.isArray(a.commits) ? String(a.commits.length) : ''].filter(Boolean).join(' · ') : '';
  // folder_add: the folder's name ("フォルダを登録した · my-app"); workflows_list: the folder it listed
  const last = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
  const what = name === 'folder_read' ? String(a.path || a.folder || '').slice(0, 60) : name === 'files_changed' ? String(a.folder || '').slice(0, 60) : name === 'folder_add' ? last(a.path).slice(0, 60) : name === 'workflows_list' ? last(a.folder).slice(0, 60) : name === 'todo_add' ? String(a.text || '').slice(0, 60) : plan;
  return `${verb}${target ? ` · ${target}` : a.title ? ` · ${a.title}` : what ? ` · ${what}` : ''}`;
}
