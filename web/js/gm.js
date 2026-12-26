// GameMaster on the page (server/gm/; docs/internal/manager-v1.md A): its own tab at the left end of the tab strip
// (web/js/sessions.js SessionBar renderGm), Alt+0, its row on top of SESSION SELECT, its menu, and the button on a
// phone's top bar.
//   open()          GameMaster's session; the first time, the NEW SESSION screen in its own mode (the model only: its
//                   folder is fixed; it starts with EDIT), then POST /api/gm/start. A hidden one is shown again (PATCH
//                   /api/gm)
//   menu(anchor)    its tab's right-click / long press: open · settings… (web/js/gm-settings.js: one screen that stays
//                   open) · split my notes (only while its notes are one notes.md) · reset the conversation (asked
//                   again in the menu; the LOG, its notes and its TODO stay) · hide the tab (SESSION SELECT shows it
//                   again)
//   wakeNow()       "Read now" on the line of held notices (heldLine): POST /api/gm/wake
import { api } from './api.js';
import { t } from './i18n.js';
import { ic } from './icons.js';
import { showPopover, hidePopover, closeOnOutside } from './popover.js';
import { GmSettings } from './gm-settings.js';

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
    // its settings screen (web/js/gm-settings.js)
    this.settings = new GmSettings({ hub: this.hub, upsert: (r) => this.upsert(r), toast: this.toast, colors: this.colors, tick: this.tick });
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

  // "wake even near the usage limit" ON or OFF (its settings screen has the same; the line of held notices' "Turn on")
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

  // its tab's right-click / long press: five items at most. The settings are in their own screen (openSettings)
  menu(anchor, pin) {
    if (this.isOpen) return this.close();
    const g = this.hub.gm();
    this.root.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'mm-head';
    head.innerHTML = `<b>${ic('gm')} GameMaster</b><small></small>`;
    head.querySelector('small').textContent = g ? g.modelLabel || '' : t('gmaster.tab.startTitle');
    this.root.appendChild(head);
    // keep: the menu stays open (the row asks again inside it)
    const item = (label, fn, { danger = false, keep = false, title = '' } = {}) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `pm-row gmaster-mi${danger ? ' danger' : ''}`;
      b.innerHTML = '<span class="mm-check"></span><i class="pm-icon"></i><span class="pm-text"><b></b></span>';
      b.querySelector('b').textContent = label;
      if (title) b.title = title;
      b.addEventListener('click', async () => {
        if (!keep) this.close();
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
    if (pin) item(pin.label, pin.toggle);
    if (g) {
      item(t('gmaster.menu.settings'), () => this.openSettings());
      // its notes still one notes.md (no notes/index.md): "Split my notes" — the server keeps a copy, then GameMaster
      // splits it in a turn (server/gm/host.js splitNotes)
      const notes = (g.gm && g.gm.notes) || {};
      if (notes.old && !notes.index) {
        item(t('gmaster.menu.splitNotes', { kb: notes.oldKB || 0 }), async () => {
          const r = await api('PATCH', '/api/gm', { splitNotes: true });
          this.upsert(r);
          this.toast(t('gmaster.menu.splitNotesDone', { backup: (r.gm && r.gm.notes && r.gm.notes.backup) || '' }), this.colors.mint);
        }, { title: t('gmaster.menu.splitNotesTitle') });
      }
      // a new conversation (server/gm/host.js reset): asked again in the menu first
      item(t('gmaster.menu.reset'), () => this.askReset(anchor, pin), { danger: true, keep: true });
      item(t('gmaster.menu.hide'), async () => this.upsert(await api('PATCH', '/api/gm', { shown: false })));
    }
    if (this.tick) this.tick();
    showPopover(this, anchor);
  }

  // "Reset the conversation": the menu asks again (what stays, what changes), with Reset and Cancel
  askReset(anchor, pin) {
    this.root.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'gmaster-ask';
    const p = document.createElement('p');
    p.className = 'gmaster-ask-text';
    p.textContent = t('gmaster.menu.resetAsk');
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'gmaster-ask-yes';
    yes.textContent = t('gmaster.menu.resetYes');
    yes.addEventListener('click', async () => {
      this.close();
      try {
        this.upsert(await api('POST', '/api/gm/reset', {}));
        this.toast(t('gmaster.menu.resetDone'), this.colors.mint);
      } catch (err) {
        this.toast(err.message, this.colors.red);
      }
    });
    const no = document.createElement('button');
    no.type = 'button';
    no.className = 'gmaster-ask-no';
    no.textContent = t('gmaster.menu.resetNo');
    no.addEventListener('click', () => {
      this.close();
      this.menu(anchor, pin);
    });
    const acts = document.createElement('div');
    acts.className = 'gmaster-ask-acts';
    acts.append(yes, no);
    box.append(p, acts);
    this.root.appendChild(box);
    no.focus();
  }

  // its settings screen (web/js/gm-settings.js)
  openSettings() {
    this.settings.open();
  }
}

function heldReason(v) {
  if (v.held === 'usage') {
    return Number.isFinite(v.heldPct) ? t('gmaster.held.why.usage', { pct: v.heldPct }) : t('gmaster.held.why.usageNear');
  }
  return t(`gmaster.held.why.${v.held}`, { n: v.wake?.max ?? 10 });
}

// waking GameMaster is held while a notice that wakes it waits (server/gm/host.js view: held, heldPct, wakes, notices):
// the line above its input (main.js paintGmHeld) and in its TODO's "waiting for you" (gm-todo.js), with "Read now".
// "起こすのを止めています（理由: 使用量 91%）。届いた報告 3 件" → its words, or '' (nothing held or waiting; its turn runs)
export function heldLine(g) {
  const v = g && g.kind === 'gm' ? g.gm : null;
  if (!v || !v.wakes || g.running || v.noticeQueue) return '';
  if (!v.held) return v.noticePaused ? t('gmaster.notice.waiting', { n: v.notices }) : '';
  return t('gmaster.held.line', { why: heldReason(v), n: v.notices || 0 });
}

// A pause has its own lifetime. The ordinary hold and "Read now" keep theirs.
export function noticeStatus(g) {
  const v = g?.gm;
  if (!v) return '';
  const parts = [];
  if (v.noticeUnsaved) parts.push(t('gmaster.notice.unsaved'));
  const queued = v.noticeQueue && v.notices > 0;
  if (v.noticePaused) parts.push(t('gmaster.notice.paused'));
  if (queued) parts.push(t(v.noticeQueue === 'held' ? 'gmaster.notice.queueHeld' : 'gmaster.notice.queued', { n: v.notices }));
  if (v.noticePaused || queued) {
    // A user queue hides "Read now". Keep the reason visible once, without its action.
    const shown = heldLine(g) ? v.held : null;
    if (v.held && v.held !== 'off' && !shown) parts.push(t('gmaster.notice.autoHeld', { why: heldReason(v) }));
    if (v.wake?.on === false && shown !== 'off') parts.push(t('gmaster.held.why.off'));
  }
  if (v.noticeUnknown) parts.push(t('gmaster.notice.unknown', { n: v.noticeUnknown }));
  return parts.join(' · ');
}

// how GameMaster's children are doing, for the line above its input: "子 3: 作業中 1 · 待ち 1 · 完了 1"
export function kidsLine(hub) {
  const status = noticeStatus(hub.gm());
  const kids = hub.all().filter((s) => s.kind !== 'gm' && !s.archived && s.gmWatched);
  if (!kids.length) return status;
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
  return [status, t('gmaster.kids', { n: kids.length, parts: parts.join(' · ') })].filter(Boolean).join(' · ');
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
  // Registration (ok/failed) and the eventual CI outcome are separate notices.
  else if (x.k === 'ci' && (x.sub === 'ok' || x.sub === 'failed')) {
    const target = [x.repo, x.branch, x.sha && `@${x.sha}`].filter(Boolean).join(' ');
    const who = x.n ? t('gmaster.n.ci.by', { n: x.n }) : '';
    const reasons = ['notFolder', 'unknownFolder', 'notGit', 'unknownRemote', 'notGithub', 'unknownRef', 'badSha', 'tooMany'];
    const reason = reasons.includes(x.detail) ? x.detail : 'unexpected';
    line = x.sub === 'ok'
      ? t(x.detail === 'existing' ? 'gmaster.n.ci.existing' : 'gmaster.n.ci.started', { target, who })
      : t('gmaster.n.ci.notStarted', { target: target ? ` · ${target}` : '', who, reason: t(`gmaster.n.ci.reason.${reason}`) });
  } else if (x.k === 'ci') {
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
  // a report of its own that did not match the records (server/gm/host.js checkReport): kept to tell together
  else if (x.k === 'check') line = t(`gmaster.n.check.${['outcome', 'tests', 'commit'].includes(x.sub) ? x.sub : 'outcome'}`, { ...v, sha: x.sha || '' });
  // a drive's free space under your line (server/storage.js): "ドライブ C: の空きが 3.2 GB（知らせる線 20 GB より少ない）"
  else if (x.k === 'disk') {
    const holds = (Array.isArray(x.holds) ? x.holds : []).filter((h) => h === 'data' || h === 'temp').map((h) => t(`gmaster.n.disk.${h}`));
    line = t('gmaster.n.disk', { drive: x.detail || '?', free: Number(x.freeGb || 0).toFixed(1), line: x.lineGb || 0 }) + (holds.length ? t('gmaster.n.disk.holds', { list: holds.join(' · ') }) : '');
  }
  // a notice kept to be told together (server/gm/notify.js digest): marked so
  return line && x.dg ? t('gmaster.n.digest', { line }) : line;
}
export const noticeLines = (items) => (Array.isArray(items) ? items.map(noticeLine).filter(Boolean) : []);

// a GameMaster tool's LOG line: what it did, in a few words ("指示を送った · #3")
export const GM_TOOLS = new Set(['sessions_list', 'session_read', 'session_create', 'session_send', 'session_tell', 'session_stop', 'session_rename', 'session_archive', 'session_delete', 'session_set', 'session_watch', 'boss_list', 'boss_detail', 'boss_note', 'boss_resolve', 'files_changed', 'commit_plan', 'workflows_list', 'workflow_read', 'workflow_save', 'workflow_delete', 'workflow_run', 'workflow_run_status', 'gm_review', 'party_read', 'party_cancel_task', 'ci_watch', 'folder_add', 'todo_list', 'todo_add', 'todo_update', 'timer_add', 'timer_list', 'timer_remove', 'deferred_list', 'deferred_cancel', 'notify_user', 'server_restart', 'always_list', 'always_revoke', 'usage_read', 'models_list', 'folder_read', 'characters_list', 'character_read', 'character_image', 'character_create', 'character_set', 'character_run']);
// the tools that can be deferred (they ask every time: server/gm/host.js defer): what they ask, for the LOG row of a
// deferred call ("カードで聞いた: セッションの削除 · #14")
const DEFERRABLE = new Set(['session_delete', 'server_restart', 'folder_add', 'party_cancel_task', 'session_send', 'session_create', 'session_set', 'character_run', 'workflow_delete', 'gm_review']);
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
  // the workflow tools: the workflow's id in full, not a session's ("ワークフローを保存した · project:release-check")
  if (name === 'workflow_read' || name === 'workflow_save' || name === 'workflow_delete') {
    const wid = a.id != null ? String(a.id).trim().slice(0, 48) : '';
    const scoped = name === 'workflow_save' && wid && !wid.startsWith('project:') && a.scope === 'project' ? `project:${wid}` : wid;
    return `${verb}${scoped ? ` · ${scoped}` : ''}`;
  }
  if (name === 'workflow_run') {
    const wid = a.workflowId != null ? String(a.workflowId).trim().slice(0, 48) : '';
    const extra = [wid, a.dryRun ? 'DRY RUN' : ''].filter(Boolean).join(' · ');
    return `${verb}${extra ? ` · ${extra}` : ''}`;
  }
  if (name === 'workflow_run_status') {
    const rid = a.runId != null ? String(a.runId).trim().slice(0, 32) : '';
    const rawS = a.session != null ? String(a.session).trim() : '';
    const ses = rawS ? (/^#?\d+$/.test(rawS) ? `#${rawS.replace('#', '')}` : rawS.slice(0, 8)) : '';
    const extra = [rid, ses].filter(Boolean).join(' · ');
    return `${verb}${extra ? ` · ${extra}` : ''}`;
  }
  if (name === 'gm_review') {
    const act = a.action ? String(a.action).trim().toUpperCase() : '';
    const rawId = a.id != null ? String(a.id).trim() : '';
    const idStr = rawId ? (/^#?\d+$/.test(rawId) ? `#${rawId.replace('#', '')}` : rawId.slice(0, 8)) : '';
    const titleStr = !idStr && a.title ? String(a.title).trim().slice(0, 40) : '';
    const extra = [act, idStr || titleStr].filter(Boolean).join(' · ');
    return `${verb}${extra ? ` · ${extra}` : ''}`;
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
