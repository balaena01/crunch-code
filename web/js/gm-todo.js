// GameMaster's shared TODO (docs/guide/gamemaster.md "TODO"). The right column opens on TODO for GameMaster
// and LOG for other sessions. The TODO has four groups:
//   waiting for you  read from the sessions (the same source as its tool boss_list): what the sessions it made or
//                    watches wait for (a BOSS, a prohibition's warning, a choice card, PARTY SELECT, "install?"), their
//                    LOOT, its skill candidates, its own BOSS or choice card; the questions it wrote down (ask); and,
//                    while waking it is held, that line with "Read now" (gm.js heldLine)
//   running          its sessions whose turn runs: number, title, what it does, how long
//   scheduled        its timers (server/gm/timers.js): its own, the times the user put on items, the morning summary
//   later            what it wrote down for later (server/gm/todo.js); the user ticks or removes them, or puts a time
//                    on one (the timer button: a timer that wakes GameMaster then about that item)
// Pressing an item of the first two groups goes to its card in the chat (made full or opened) or to its session. Pressing
// the words of an item GameMaster wrote (later, ask) puts it on the current input as a tag (main.js
// pickTodo); its session opens with the ↗ beside it. The TODO tab's count is what waits for the user. The items
// GameMaster writes come with its session (meta.gm.todo).
import { api } from './api.js';
import { t } from './i18n.js';
import { ic } from './icons.js';
import { fmtBig } from './theme.js';
import { heldLine, noticeStatus } from './gm.js';
// the times on its rows: clockOf (a moment: "14:05", "12/04 14:05"), clock (how long: "4:05"); '' for what is not a
// time
import { clock, clockOf } from './gm-clock.js';

const pendingsOf = (s) => (Array.isArray(s.pendings) ? s.pendings : s.pending ? [s.pending] : []);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
// a schedule's rule (server/gm/timers.js every) in the page's words: "毎日 08:00", "平日 09:00", "毎週月曜 09:00"
const everyText = (every) => {
  const s = String(every || '');
  let m = /^(daily|weekdays) (\d{1,2}:\d{2})$/.exec(s);
  if (m) return t(`gmaster.todo.every.${m[1]}`, { time: m[2] });
  m = /^weekly (mon|tue|wed|thu|fri|sat|sun)\w* (\d{1,2}:\d{2})$/.exec(s);
  if (m) return t('gmaster.todo.every.weekly', { day: t(`gmaster.todo.day.${m[1]}`), time: m[2] });
  if (s === 'hourly') return t('gmaster.todo.every.hourly');
  m = /^every (\d+) ?(h|hours?)$/.exec(s);
  return m ? t('gmaster.todo.every.hours', { n: m[1] }) : s;
};

// how many things wait for the user, for GameMaster's tab and the phone's GM button (web/js/sessions.js renderGm,
// main.js paintGmButton): what its sessions wait for and their LOOT, its own BOSS or choice card, its questions (ask),
// the line of held notices. The same items as the TODO's "waiting for you", less the skill candidates (those are read
// with its chat)
export function waitCount(hub) {
  const g = hub && typeof hub.gm === 'function' ? hub.gm() : null;
  if (!g) return 0;
  let n = pendingsOf(g).length + (g.gm && Array.isArray(g.gm.todo) ? g.gm.todo.filter((x) => x.kind === 'ask' && !x.done).length : 0) + (heldLine(g) ? 1 : 0);
  for (const s of hub.all()) {
    if (s.kind === 'gm' || !s.gmWatched || s.archived) continue;
    n += pendingsOf(s).length;
    if (s.lootDue && s.lootDue.amount > 0) n++;
  }
  return n;
}

// a running RAID's or SWARM's progress in one line, from its session's meta.party (server/gm/party.js partyProgress:
// the same counts as GameMaster's party_read). It changes when a task ends or an AI rests, not every second.
//   "RAID: 3/6 タスク終わり · 失敗 1 · MERGE 待ち" · "SWARM: 4/7 タスク終わり · AI 3 体（1 体休み）· 残り 32 分"
export function partyLine(p) {
  if (!p || typeof p !== 'object') return '';
  if (p.kind === 'lab') {
    const parts = [
      t('gmaster.todo.party.lab', {
        track: p.track === 'optimize' ? 'optimize' : 'audit',
        gen: p.gen || 0,
        maxGen: p.maxGen || 0,
        verified: p.verified || 0,
      }),
    ];
    if (p.running) parts.push(t('gmaster.todo.party.labBranches', { n: p.running }));
    if (p.bestScore != null && p.track === 'optimize') parts.push(`best ${p.bestScore}`);
    parts.push(p.leftMin != null ? t('gmaster.todo.party.left', { n: p.leftMin }) : t('gmaster.todo.party.elapsed', { n: p.elapsedMin || 0 }));
    return parts.join(' · ');
  }
  const parts = [t(p.kind === 'swarm' ? 'gmaster.todo.party.swarm' : 'gmaster.todo.party.raid', { done: p.done || 0, total: p.total || 0 })];
  if (p.failed) parts.push(t('gmaster.todo.party.failed', { n: p.failed }));
  if (p.kind === 'swarm') {
    parts.push(`${t('gmaster.todo.party.agents', { n: p.agents || 0 })}${p.resting ? t('gmaster.todo.party.resting', { n: p.resting }) : ''}`);
    if (p.stalled) parts.push(t('gmaster.todo.party.stalled', { n: p.stalled }));
    parts.push(p.leftMin != null ? t('gmaster.todo.party.left', { n: p.leftMin }) : t('gmaster.todo.party.elapsed', { n: p.elapsedMin || 0 }));
  } else if (p.waits === 'select' || p.waits === 'merge') parts.push(t(`gmaster.todo.party.wait.${p.waits}`));
  else if (p.stage === 'planning' || p.stage === 'reviewing') parts.push(t(`gmaster.todo.party.${p.stage}`));
  return parts.join(' · ');
}

export class GmTodo {
  // hub: SessionHub; focused(): the session on screen; open(id): go to that session; cards: GmCards (its chat's cards:
  // reveal, the candidates); bossOf / toolShown: main.js; toLog(): a phone goes to its LOG page; toast(text);
  // pickTodo({ id, kind, text }): put an item on the input as a tag, or take it off when it is on; picked(): the ids of
  // the items on it now; canPick(): the focused session accepts input
  constructor(deps) {
    Object.assign(this, deps);
    this.panel = document.querySelector('.quest-panel');
    this.questEl = document.getElementById('quest');
    this.titleEl = document.getElementById('quest-title');
    this.tabsEl = document.getElementById('qtabs');
    this.todoEl = document.getElementById('todo');
    this.onGm = false;
    this.tab = 'log';
    this.timer = 0;
    this.queued = 0;
    for (const b of this.tabsEl.querySelectorAll('.qtab')) b.addEventListener('click', () => this.pick(b.dataset.tab));
  }

  pick(tab) {
    this.tab = tab === 'log' ? 'log' : 'todo';
    this.sync();
  }

  // the sessions changed, or another session is on screen
  sync({ draftChanged = false } = {}) {
    const current = this.hub.get(this.focused());
    const gm = current?.kind === 'gm';
    // Keep the selected tab across ordinary sessions and live session updates.
    if (gm !== this.onGm) this.tab = gm ? 'todo' : 'log';
    this.onGm = gm;
    this.titleEl.hidden = !!current;
    this.tabsEl.hidden = !current;
    const todo = !!current && this.tab === 'todo';
    const refreshNow = todo && (draftChanged || this.todoEl.hidden || current.id !== this.sessionId);
    this.sessionId = current?.id;
    this.panel.classList.toggle('with-todo', gm || todo);
    this.questEl.hidden = todo;
    this.todoEl.hidden = !todo;
    for (const b of this.tabsEl.querySelectorAll('.qtab')) {
      const on = b.dataset.tab === (todo ? 'todo' : 'log');
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    }
    if (!current) {
      this.stopClock();
      return;
    }
    // A switch or another tap can happen before the next frame. Keep selection in sync with the input.
    if (refreshNow) {
      if (this.queued) cancelAnimationFrame(this.queued);
      this.queued = 0;
      this.render(this.hub.gm());
      return;
    }
    // (once a frame: the sessions change many times a second while turns stream)
    if (this.queued) return;
    const draw = () => {
      // A live update between press and release would replace the button and lose the click.
      if (!this.todoEl.hidden && this.todoEl.matches(':active')) {
        this.queued = requestAnimationFrame(draw);
        return;
      }
      this.queued = 0;
      this.render(this.hub.gm());
    };
    this.queued = requestAnimationFrame(draw);
  }

  kids() {
    return this.hub.all().filter((s) => s.kind !== 'gm' && s.gmWatched && !s.archived);
  }

  // ── what waits for the user ──
  waits(g, kids) {
    const out = [];
    const ses = (s) => `#${s.seq} ${s.title}`;
    // waking it is held while notices wait: the same line as above its input, with "Read now" (first: the others
    // are read once it is awake)
    const held = heldLine(g);
    if (held) out.push({ key: 'held', held });
    for (const s of kids) {
      for (const p of pendingsOf(s)) {
        if (!p || !p.id) continue;
        let what;
        if (p.kind === 'question') what = t('gmaster.todo.w.ask');
        else if (p.kind === 'party') what = t('gmaster.todo.w.party', { n: parseInt(p.target, 10) || 0 });
        else if (p.kind === 'rules') what = t('gmaster.todo.w.rules');
        else if (p.kind === 'skill') what = t('gmaster.card.review');
        else if (p.prohibited) what = `${t('main.xb.warn')} · ${this.toolShown(p.call || p.tool)}`;
        else what = `${this.bossOf({ tool: p.call || p.tool, equip: p.equip }).name} · ${this.toolShown(p.call || p.tool)}`;
        const target = ['party', 'rules'].includes(p.kind) ? '' : p.targetLong || p.target || '';
        out.push({ key: `p:${p.id}`, icon: p.kind === 'question' ? 'question' : p.prohibited ? 'hazard' : 'skull', high: p.risk === 'high' || !!p.prohibited, what, who: ses(s), text: target, go: () => this.goCard('item', p.id, s.id) });
      }
      const l = s.lootDue;
      if (l && l.turnId && l.amount > 0) out.push({ key: `l:${l.turnId}`, icon: 'chest', what: t('gmaster.todo.w.loot', { amount: fmtBig(l.amount) }), who: ses(s), text: '', go: () => this.goCard('loot', l.turnId, s.id) });
    }
    // its skill candidates (the chat's cards read them: GET /api/skills/gm)
    for (const c of this.cards && this.cards.cands ? this.cards.cands.values() : []) {
      if (c.state !== 'wait') continue;
      const k = c.x.candidate;
      out.push({ key: `c:${c.id}`, icon: 'card', what: t('gmaster.card.cand'), who: ses(c.x.session), text: k.name || k.title || '', go: () => this.goCard('cand', c.id, c.x.session.id) });
    }
    // its own BOSS or choice card (on its own screen), and its deferred approvals (a card in its chat: pressing goes to
    // it). A SWARM's or an AUTO RAID's start waits on its question: named so
    for (const p of pendingsOf(g)) {
      if (!p || !p.id) continue;
      const q = p.kind === 'question';
      const target = p.targetLong || p.target || '';
      const start = /session_(send|create)$/.test(p.call || p.tool || '') ? (/· LAB\b/.test(target) ? 'lab' : /· SWARM/.test(target) ? 'swarm' : /· PARTY AUTO/.test(target) ? 'auto' : '') : '';
      const what = q ? t('gmaster.todo.w.ownAsk') : start ? t(`gmaster.todo.w.${start}`) : `${this.bossOf({ tool: p.call || p.tool }).name} · ${this.toolShown(p.call || p.tool)}`;
      out.push({ key: `g:${p.id}`, icon: q ? 'question' : start === 'lab' ? 'lab' : start === 'swarm' ? 'bee' : 'skull', high: !q, what, who: p.deferred ? t('gmaster.todo.w.deferred') : 'GameMaster', text: target, go: () => (p.deferred ? this.goCard('item', p.id, g.id) : this.goOwn(p, g.id)) });
    }
    return out;
  }

  // (a turn that waits for the user is under "waiting for you" only)
  running(kids) {
    return kids
      .filter((s) => s.running && s.state !== 'blocked')
      .sort((a, b) => (a.running.startedAt || 0) - (b.running.startedAt || 0))
      .map((s) => ({ key: `r:${s.id}`, s, start: s.running.startedAt || s.startedAt || Date.now() }));
  }

  render(g) {
    const status = this.onGm && noticeStatus(g);
    const badge = this.tabsEl.querySelector('.qtab-n');
    if (!g) {
      this.stopClock();
      badge.hidden = true;
      if (!this.todoEl.hidden) this.todoEl.replaceChildren(el('p', 'todo-none', t('gmaster.todo.noGm')));
      return;
    }
    const todo = Array.isArray(g.gm && g.gm.todo) ? g.gm.todo : [];
    const asks = todo.filter((x) => x.kind === 'ask' && !x.done);
    const later = todo.filter((x) => x.kind === 'later');
    const kids = this.kids();
    const waits = this.waits(g, kids);
    // the tab's count: what waits for the user (the auto ones and its questions); else how many are put off
    const n = waits.length + asks.length;
    const openLater = later.filter((x) => !x.done).length;
    badge.hidden = !n && !openLater;
    badge.textContent = String(n || openLater);
    badge.classList.toggle('need', n > 0);
    badge.title = n ? t('gmaster.todo.badge', { n }) : t('gmaster.todo.badgeLater', { n: openLater });
    if (this.todoEl.hidden) {
      this.stopClock();
      return;
    }
    const run = this.running(kids);
    const ci = g.gm && g.gm.ci && Array.isArray(g.gm.ci.watches) ? g.gm.ci.watches : [];
    // Scheduled timers and the time shown beside each TODO item.
    const timers = g.gm && Array.isArray(g.gm.timers) ? g.gm.timers : [];
    this.timersNow = timers;
    const root = this.todoEl;
    // the list is made again on every change: the item at the top of the view (each child has a key) stays where it
    // was, even when a row above it changed height or came or went. At the top of the list nothing is held (what comes
    // above shows)
    const keepTop = root.scrollTop;
    const anchor = keepTop > 0 ? this.topItem(root) : null;
    root.textContent = '';
    const none = (key, text) => {
      const p = el('p', 'todo-none', text);
      p.dataset.key = key;
      return p;
    };
    const canPick = this.canPick();
    const picked = this.picked();
    const memo = (x) => this.memo(x, picked.has(x.id), canPick);
    if (!this.onGm) root.appendChild(none('hint', t(canPick ? 'gmaster.todo.shared' : 'gmaster.todo.locked')));
    // 1. waiting for you
    root.appendChild(this.head(t('gmaster.todo.waits'), n, n > 0, 'h:waits'));
    if (status) {
      const hint = none('notice:status', status);
      hint.classList.add('gm-notice-status');
      root.appendChild(hint);
    }
    if (!n) root.appendChild(none('n:waits', t('gmaster.todo.none.waits')));
    for (const w of waits) root.appendChild(w.held ? this.heldRow(w.held) : this.row(w));
    for (const x of asks) root.appendChild(memo(x));
    if (this.onGm && g.gm?.shown !== false && g.gm?.observation) root.appendChild(this.observation(g.gm.observation, kids));
    // 2. running
    if (this.onGm || run.length || ci.length) root.appendChild(this.head(t('gmaster.todo.running'), run.length + ci.length, false, 'h:running'));
    if (this.onGm && !run.length && !ci.length) root.appendChild(none('n:running', t('gmaster.todo.none.running')));
    for (const w of ci) {
      const s = w.sessionId ? this.hub.get(w.sessionId) : null;
      const who = w.seq ? `#${w.seq}` : w.sha;
      const names = (w.runs || []).filter((x) => x.status !== 'completed').map((x) => x.name);
      const what = w.state === 'running' ? t('gmaster.todo.ci.running', { names: (names.length ? names : (w.runs || []).map((x) => x.name)).slice(0, 3).join(', ') || 'CI', who }) : t('gmaster.todo.ci.waiting', { who });
      const row = this.row({ key: `ci:${w.id}`, icon: 'flow', what, who: '', text: `${w.repo}${w.branch ? ` ${w.branch}` : ''} @${w.sha}`, go: () => (s ? this.goSession(s.id) : null) });
      row.dataset.ci = w.state;
      row.classList.add('live'); // (its second line changes while it runs: one line, gmaster.css)
      const time = el('span', 'todo-time', clock(Date.now() - w.startedAt));
      time.dataset.start = String(w.startedAt);
      row.appendChild(time);
      root.appendChild(row);
    }
    for (const r of run) {
      // (a RAID or SWARM: its progress in a line instead of what it does now)
      const party = r.s.party ? partyLine(r.s.party) : '';
      // (its QUEST LOG line: the mark in front, "✎ WRITING 1.2K tok", in a box of its own size)
      const act = /^([^\p{L}\p{N}\s]+)\s+(.*)$/u.exec(r.s.activity || '');
      const row = this.row({ key: r.key, icon: r.s.party ? (r.s.party.kind === 'lab' ? 'lab' : r.s.party.kind === 'swarm' ? 'bee' : 'sword') : 'play', what: `#${r.s.seq} ${r.s.title}`, who: '', mark: party || !act ? '' : act[1], text: party || (act ? act[2] : r.s.activity || ''), go: () => this.goSession(r.s.id) });
      if (r.s.party) row.dataset.party = r.s.party.kind;
      row.classList.add('live'); // (its QUEST LOG line changes every few seconds: one line, gmaster.css)
      const time = el('span', 'todo-time', clock(Date.now() - r.start));
      time.dataset.start = String(r.start);
      row.appendChild(time);
      root.appendChild(row);
    }
    // 3. scheduled: its timers, the soonest first (server/gm/timers.js): its own, the times you put on items, the morning
    // summary; × takes one off
    if (this.onGm || timers.length) root.appendChild(this.head(t('gmaster.todo.timers'), timers.length, false, 'h:timers'));
    if (this.onGm && !timers.length) root.appendChild(none('n:timers', t('gmaster.todo.none.timers')));
    for (const tm of timers) root.appendChild(this.timerRow(tm));
    // 4. later (the open ones, then the ticked ones)
    root.appendChild(this.head(t('gmaster.todo.later'), openLater, false, 'h:later'));
    if (!later.length) root.appendChild(none('n:later', t('gmaster.todo.none.later')));
    for (const x of later) root.appendChild(memo(x));
    // the ticked asks, dim, at the end
    for (const x of todo.filter((y) => y.kind === 'ask' && y.done)) root.appendChild(memo(x));
    root.scrollTop = keepTop;
    const same = anchor && [...root.children].find((c) => c.dataset.key === anchor.key);
    if (same) root.scrollTop += same.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.at;
    if (run.length || ci.length) this.startClock();
    else this.stopClock();
  }

  // One explicitly selected running turn. Never follow a session onto its next turn.
  observation(o, kids) {
    const box = el('section', 'gm-observe');
    box.dataset.key = 'observation';
    const header = el('div', 'gm-observe-top');
    header.appendChild(el('strong', '', t('gmaster.obs.title')));
    box.appendChild(header);
    const button = (cls, label, fn) => {
      const b = el('button', cls, label);
      b.type = 'button';
      b.addEventListener('click', fn);
      return b;
    };
    const ordinary = kids.filter((s) => s.kind === 'chat');
    const chosen = ordinary.find((s) => s.id === o.sessionId);
    const choices = ordinary.filter((s) => s.runKind === 'turn' && s.running?.turnId &&
      (s.id !== o.sessionId || s.running.turnId !== o.turnId));
    if (choices.length || !chosen) {
      const scope = el('p', 'gm-observe-note gm-observe-scope', t('gmaster.obs.scope'));
      scope.id = 'gm-observe-scope';
      box.appendChild(scope);
    }
    const title = (s) => {
      const name = el('span', 'gm-observe-name', `#${s.seq} ${s.title}`);
      name.title = name.textContent;
      return name;
    };
    if (o.sessionId) header.appendChild(button('gm-observe-clear', t('gmaster.obs.clear'), () => this.selectTurn(o, { clear: true })));
    if (chosen) {
      const line = el('div', 'gm-observe-line');
      const awaitingEnd = o.state === 'watching' && chosen.running?.turnId !== o.turnId;
      const state = awaitingEnd ? 'unconfirmed' : o.outcome === 'error' ? 'error' : o.state;
      line.append(title(chosen), el('span', 'gm-observe-state', t(`gmaster.obs.${state}`, { n: o.number })));
      if (o.state === 'end_seen') {
        line.appendChild(button('gm-observe-log', 'LOG', () => this.openCheck(o)));
        for (const check of o.noMatch ? [] : o.checks) {
          const text = t(`gmaster.obs.check.${check.id}`) + ' · ' + t(`gmaster.obs.result.${check.state}`);
          const tag = check.linked ? button('gm-observe-link', text, () => this.openCheck(o, check.id)) : el('span', 'gm-observe-value', text);
          tag.dataset.result = check.state;
          if (check.linked) tag.title = t('gmaster.obs.open');
          line.appendChild(tag);
        }
        const gap = o.checks.some((x) => x.state !== 'success');
        const note = o.noMatch ? 'gmaster.obs.noMatch' : gap ? 'gmaster.obs.incomplete' : 'gmaster.obs.record';
        line.appendChild(el('span', 'gm-observe-note', t(note)));
      }
      box.appendChild(line);
    } else if (!choices.length) {
      box.appendChild(el('p', 'gm-observe-note', t('gmaster.obs.empty')));
    }
    for (const s of choices) {
      const b = button('gm-observe-pick', '', () => this.selectTurn(o, { sessionId: s.id, turnId: s.running.turnId }));
      b.setAttribute('aria-describedby', 'gm-observe-scope');
      b.append(title(s), el('span', '', t(chosen ? 'gmaster.obs.change' : 'gmaster.obs.pick')));
      box.appendChild(b);
    }
    return box;
  }

  async selectTurn(o, selection) {
    try {
      const result = await api('POST', '/api/gm/observe', { generation: o.generation, ...selection });
      if (result.session && this.hub.gm()?.gm?.observation?.generation === o.generation) this.hub.upsert(result.session);
    } catch {
      this.toast(t('gmaster.obs.changed'));
      const latest = await api('GET', '/api/gm').catch(() => null);
      if (latest?.session) this.hub.upsert(latest.session);
    }
  }

  async openCheck(o, check) {
    const current = () => {
      const g = this.hub.gm()?.gm;
      const s = this.hub.get(o.sessionId);
      return g?.shown !== false && g?.observation?.generation === o.generation && g.observation.state === 'end_seen' &&
        s?.gmWatched && !s.archived && s.kind === 'chat';
    };
    try {
      const query = new URLSearchParams({ generation: o.generation });
      if (check) query.set('check', check);
      const ref = await api('GET', `/api/gm/observe?${query}`);
      if (current() && this.onGm && ref.sessionId === o.sessionId && ref.turnId === o.turnId &&
          (!check || ref.toolId) && await this.cards.openObservation(ref, current)) return;
    } catch {
      // An unavailable LOG must never fall through to a different turn.
    }
    this.toast(t('gmaster.obs.unavailable'));
  }

  // The first item seen at the top of the list and its offset in pixels.
  topItem(root) {
    const top = root.getBoundingClientRect().top;
    for (const c of root.children) {
      const r = c.getBoundingClientRect();
      if (r.bottom > top + 1 && c.dataset.key) return { key: c.dataset.key, at: r.top - top };
    }
    return null;
  }

  head(text, n, need = false, key = '') {
    const h = el('h4', `todo-h${need ? ' need' : ''}`);
    if (key) h.dataset.key = key;
    h.append(el('span', '', text), el('b', 'todo-hn', String(n)));
    return h;
  }

  // an item read from the sessions: its mark, what it is, whose, the target; pressing it goes there. mark: a running
  // session's QUEST LOG mark, in a box of a fixed size before the text
  row({ key, icon, high, what, who, text, mark, go }) {
    const b = el('button', `todo-row${high ? ' high' : ''}`);
    b.type = 'button';
    if (key) b.dataset.key = key;
    const i = el('i', 'todo-ic');
    i.innerHTML = ic(icon);
    const body = el('span', 'todo-body');
    const top = el('span', 'todo-what', what);
    body.appendChild(top);
    if (who || text || mark) {
      const sub = el('span', 'todo-sub');
      if (mark) sub.appendChild(el('span', 'todo-mark', mark));
      sub.appendChild(document.createTextNode([who, text].filter(Boolean).join(' · ')));
      body.appendChild(sub);
    }
    b.append(i, body);
    b.addEventListener('click', go);
    return b;
  }

  // the line of held notices (gm.js heldLine) and its "Read now" (main.js gmUi.wakeNow)
  heldRow(text) {
    const row = el('div', 'todo-row todo-held');
    row.dataset.key = 'held';
    const i = el('i', 'todo-ic');
    i.innerHTML = ic('pause');
    const body = el('span', 'todo-body');
    body.appendChild(el('span', 'todo-text', text));
    const go = el('button', 'gmaster-held-now', t('gmaster.held.now'));
    go.type = 'button';
    go.title = t('gmaster.held.nowTitle');
    go.addEventListener('click', async () => {
      go.disabled = true;
      if (this.wakeNow) await this.wakeNow();
      go.disabled = false;
    });
    row.append(i, body, go);
    return row;
  }

  // The words toggle a tag on the current draft. Only the arrow or working badge opens the linked session.
  memo(x, on, canPick) {
    const isAsk = x.kind === 'ask';
    const working = !!x.working && !x.done;
    const row = el('div', `todo-memo${x.done ? ' done' : ''}${isAsk ? ' ask' : ''}${on ? ' picked' : ''}${working ? ' working' : ''}`);
    row.dataset.key = `m:${x.id}`;
    const box = el('input', 'todo-tick');
    box.type = 'checkbox';
    box.checked = !!x.done;
    box.title = t(x.done ? 'gmaster.todo.untick' : 'gmaster.todo.tick');
    box.setAttribute('aria-label', box.title);
    box.addEventListener('change', () => this.tick(x, box.checked));
    const s = x.sessionId ? this.hub.get(x.sessionId) : null;
    const words = el('button', 'todo-text');
    words.type = 'button';
    words.disabled = !canPick;
    words.title = t(words.disabled ? 'gmaster.todo.locked' : on ? 'gmaster.todo.tag.on' : 'gmaster.todo.tag.add');
    words.setAttribute('aria-pressed', String(on));
    words.addEventListener('click', () => this.pickTodo && this.pickTodo({ id: x.id, kind: x.kind, text: x.text }));
    words.append(isAsk ? el('b', 'todo-q', '?') : '', x.text);
    if (on) words.appendChild(el('small', 'todo-on', t('gmaster.todo.tag.onMark')));
    if (s && !working) words.appendChild(el('small', 'todo-ses', ` #${s.seq} ${s.title}`));
    const parts = [box, words];
    // A working item's badge opens its session.
    if (working) {
      const badge = el(s ? 'button' : 'span', 'todo-working', `▶ ${t('gmaster.todo.working')}${s ? ` · #${s.seq}` : ''}`);
      badge.title = `${t('gmaster.todo.workingSince', { time: clockOf(x.workingAt) })}${s ? `\n${t('gmaster.todo.openSession', { n: s.seq, title: s.title })}` : ''}`;
      if (s) {
        badge.type = 'button';
        badge.addEventListener('click', () => this.goSession(s.id));
      }
      parts.push(badge);
    } else if (s) {
      const go = el('button', 'todo-go', '↗');
      go.type = 'button';
      go.title = t('gmaster.todo.openSession', { n: s.seq, title: s.title });
      go.setAttribute('aria-label', go.title);
      go.addEventListener('click', () => this.goSession(s.id));
      parts.push(go);
    }
    // an open "later" item: its time (a timer that wakes GameMaster then about it), set or changed here
    const tm = !isAsk && !x.done ? (this.timersNow || []).find((y) => y.todoId === x.id) : null;
    if (!isAsk && !x.done && !working) {
      const at = el('button', `todo-at${tm ? ' set' : ''}`);
      at.type = 'button';
      const i = el('i', 'todo-at-ic');
      i.innerHTML = ic('timer');
      at.appendChild(i);
      if (tm) at.appendChild(el('span', '', clockOf(tm.at)));
      at.title = tm ? t('gmaster.todo.at.set', { time: clockOf(tm.at) }) : t('gmaster.todo.at.button');
      at.setAttribute('aria-label', at.title);
      at.setAttribute('aria-expanded', String(this.atOpen === x.id));
      at.addEventListener('click', () => {
        this.atOpen = this.atOpen === x.id ? null : x.id;
        this.sync();
      });
      parts.push(at);
    }
    if (!working) {
      const del = el('button', 'todo-del', '×');
      del.type = 'button';
      del.title = t('gmaster.todo.remove');
      del.setAttribute('aria-label', del.title);
      del.addEventListener('click', () => this.confirmRemove(x));
      parts.push(del);
    }
    row.append(...parts);
    if (this.atOpen === x.id && !isAsk && !x.done && !working) {
      row.classList.add('with-pick');
      row.appendChild(this.atPick(x, tm));
    }
    return row;
  }

  // the choices for an item's time: today 18:00 (while it is ahead), tomorrow 9:00, a date and time, none
  atPick(x, tm) {
    const box = el('div', 'todo-at-pick');
    const day = (plus, h) => {
      const d = new Date();
      d.setDate(d.getDate() + plus);
      d.setHours(h, 0, 0, 0);
      return d.getTime();
    };
    const chip = (text, fn, cls = '') => {
      const b = el('button', `chip${cls ? ` ${cls}` : ''}`, text);
      b.type = 'button';
      b.addEventListener('click', fn);
      box.appendChild(b);
      return b;
    };
    const today = day(0, 18);
    if (today - Date.now() > 120000) chip(t('gmaster.todo.at.today', { time: '18:00' }), () => this.setAt(x, today));
    chip(t('gmaster.todo.at.tomorrow', { time: '9:00' }), () => this.setAt(x, day(1, 9)));
    const pick = el('input', 'todo-at-input');
    pick.type = 'datetime-local';
    pick.setAttribute('aria-label', t('gmaster.todo.at.pick'));
    pick.title = t('gmaster.todo.at.pick');
    const local = (ms) => {
      const d = new Date(ms);
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    };
    pick.min = local(Date.now() + 120000);
    pick.value = local(tm ? tm.at : day(1, 9));
    box.appendChild(pick);
    chip(t('gmaster.todo.at.ok'), () => {
      const ms = new Date(pick.value).getTime();
      if (Number.isFinite(ms)) this.setAt(x, ms);
    });
    if (tm) chip(t('gmaster.todo.at.clear'), () => this.setAt(x, null), 'todo-at-clear');
    chip(t('gmaster.todo.at.close'), () => {
      this.atOpen = null;
      this.sync();
    });
    return box;
  }

  // PATCH /api/gm/todo/:id { at }: its time (ms), or none (null)
  async setAt(x, at) {
    try {
      await api('PATCH', `/api/gm/todo/${x.id}`, { at });
      this.atOpen = null;
      this.sync();
    } catch (err) {
      if (this.toast) this.toast(t('gmaster.todo.failed', { error: err.message }));
    }
  }

  // one of its timers in "Scheduled": when, what, who set it (and how it repeats); × takes it off (the morning
  // summary's turns that setting off)
  timerRow(tm) {
    const row = el('div', 'todo-row todo-timer');
    row.dataset.key = `tm:${tm.id}`;
    const i = el('i', 'todo-ic');
    i.innerHTML = ic('timer');
    const body = el('span', 'todo-body');
    // (the user's settings: the morning summary, the nightly tidy of its notes)
    const morning = tm.builtin === 'morning';
    const dream = tm.builtin === 'dream';
    body.appendChild(el('span', 'todo-what', morning ? t('gmaster.todo.timer.morning') : dream ? t('gmaster.todo.timer.dream') : tm.text));
    const s = tm.sessionId ? this.hub.get(tm.sessionId) : null;
    const sub = [t(morning || dream || tm.by === 'user' ? 'gmaster.todo.timer.user' : 'gmaster.todo.timer.gm'), tm.every ? t('gmaster.todo.timer.every', { every: everyText(tm.every) }) : '', s ? `#${s.seq} ${s.title}` : ''].filter(Boolean).join(' · ');
    body.appendChild(el('span', 'todo-sub', sub));
    const time = el('span', 'todo-time', clockOf(tm.at));
    const del = el('button', 'todo-del', '×');
    del.type = 'button';
    del.title = t(morning ? 'gmaster.todo.timer.removeMorning' : dream ? 'gmaster.todo.timer.removeDream' : 'gmaster.todo.timer.remove');
    del.setAttribute('aria-label', del.title);
    del.addEventListener('click', () => this.confirmTimerRemove(tm));
    row.append(i, body, time, del);
    return row;
  }

  // one confirmation before a timer is taken off (the same dialog as confirmRemove; shared this.removeDialog)
  confirmTimerRemove(tm) {
    if (this.removeDialog) return;
    const kind = tm.builtin === 'morning' ? 'Morning' : tm.builtin === 'dream' ? 'Dream' : '';
    const dialog = el('dialog', 'modal-card todo-remove-dialog');
    dialog.setAttribute('aria-labelledby', 'todo-remove-title');
    dialog.setAttribute('aria-describedby', 'todo-remove-preview');
    const form = el('form');
    form.method = 'dialog';
    const head = el('div', 'modal-head');
    const title = el('b', '', t(`gmaster.todo.timer.removeTitle${kind}`));
    title.id = 'todo-remove-title';
    head.appendChild(title);
    const chars = Array.from(tm.text || '');
    const what = kind ? t(kind === 'Morning' ? 'gmaster.todo.timer.morning' : 'gmaster.todo.timer.dream') : chars.length > 120 ? chars.slice(0, 119).join('') + '…' : tm.text || '';
    const when = [clockOf(tm.at), tm.every ? t('gmaster.todo.timer.every', { every: everyText(tm.every) }) : ''].filter(Boolean).join(' · ');
    const preview = el('p', 'todo-remove-preview', [what, when].filter(Boolean).join(' · '));
    preview.id = 'todo-remove-preview';
    const actions = el('div', 'todo-remove-actions');
    const cancel = el('button', 'chip', t('gmaster.todo.removeCancel'));
    cancel.value = 'cancel';
    cancel.autofocus = true;
    const remove = el('button', 'chip danger', t(`gmaster.todo.timer.removeConfirm${kind}`));
    remove.value = 'remove';
    actions.append(cancel, remove);
    form.append(head, preview, actions);
    dialog.appendChild(form);
    dialog.addEventListener('close', async () => {
      try {
        if (dialog.returnValue === 'remove') await this.removeTimer(tm);
      } finally {
        dialog.remove();
        this.removeDialog = null;
      }
    }, { once: true });
    this.removeDialog = dialog;
    document.body.appendChild(dialog);
    dialog.showModal();
  }

  // DELETE /api/gm/timers/:id; 404 = it already fired or was removed while the dialog was open: nothing to do
  async removeTimer(tm) {
    try {
      await api('DELETE', `/api/gm/timers/${tm.id}`);
    } catch (err) {
      if (err.status === 404) {
        this.sync();
        return;
      }
      if (this.toast) this.toast(t('gmaster.todo.failed', { error: err.message }));
    }
  }

  async tick(x, done) {
    try {
      await api('PATCH', `/api/gm/todo/${x.id}`, { done });
    } catch (err) {
      if (this.toast) this.toast(t('gmaster.todo.failed', { error: err.message }));
      this.sync();
    }
  }

  confirmRemove(x) {
    if (this.removeDialog) return;
    const dialog = el('dialog', 'modal-card todo-remove-dialog');
    dialog.setAttribute('aria-labelledby', 'todo-remove-title');
    dialog.setAttribute('aria-describedby', 'todo-remove-preview');
    const form = el('form');
    form.method = 'dialog';
    const head = el('div', 'modal-head');
    const title = el('b', '', t('gmaster.todo.removeTitle'));
    title.id = 'todo-remove-title';
    head.appendChild(title);
    const chars = Array.from(x.text);
    const preview = el('p', 'todo-remove-preview', chars.length > 120 ? chars.slice(0, 119).join('') + '…' : x.text);
    preview.id = 'todo-remove-preview';
    const actions = el('div', 'todo-remove-actions');
    const cancel = el('button', 'chip', t('gmaster.todo.removeCancel'));
    cancel.value = 'cancel';
    cancel.autofocus = true;
    const remove = el('button', 'chip danger', t('gmaster.todo.remove'));
    remove.value = 'remove';
    actions.append(cancel, remove);
    form.append(head, preview, actions);
    dialog.appendChild(form);
    dialog.addEventListener('close', async () => {
      try {
        if (dialog.returnValue === 'remove') await this.remove(x);
      } finally {
        dialog.remove();
        this.removeDialog = null;
      }
    }, { once: true });
    this.removeDialog = dialog;
    document.body.appendChild(dialog);
    dialog.showModal();
  }

  async remove(x) {
    try {
      // GameMaster may edit the item or start work while the dialog is open.
      const { todo } = await api('GET', '/api/gm/todo');
      const current = todo.find((item) => item.id === x.id);
      if (!current || current.text !== x.text || (current.working && !current.done)) {
        this.toast?.(t('gmaster.todo.removeChanged'));
        return;
      }
      await api('DELETE', `/api/gm/todo/${x.id}`);
    } catch (err) {
      if (this.toast) this.toast(t('gmaster.todo.failed', { error: err.message }));
    }
  }

  // to its card in the chat (made full, or opened if folded); a card not in the chat: its session
  goCard(type, id, sessionId) {
    if (this.cards && typeof this.cards.reveal === 'function' && this.cards.reveal(type, id)) {
      if (this.toLog) this.toLog();
      return;
    }
    this.goSession(sessionId);
  }

  goSession(id) {
    if (id) this.open(id);
  }

  // its own BOSS shows on its own screen (a phone: the STATUS page, where this list is); its own choice card is in
  // its LOG
  goOwn(p, id) {
    if (!this.onGm) return this.goSession(id);
    if (p.kind !== 'question') return;
    if (this.toLog) this.toLog();
    const card = [...document.querySelectorAll('#transcript .ask-card[data-state="wait"]')].find((el) => el.dataset.id === p.id);
    if (card) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  // the running items' clocks, once a second while the TODO shows
  startClock() {
    if (this.timer) return;
    // (only the running rows' times count up: they carry data-start. A timer's row in "Scheduled" shows its moment and
    // has none — counted up, it read "NaN:NaN")
    this.timer = setInterval(() => {
      if (this.todoEl.hidden) return this.stopClock();
      for (const n of this.todoEl.querySelectorAll('.todo-time[data-start]')) n.textContent = clock(Date.now() - Number(n.dataset.start));
    }, 1000);
  }

  stopClock() {
    clearInterval(this.timer);
    this.timer = 0;
  }
}
