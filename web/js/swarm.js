// The Swarm board on the arena, drawn from the tasks agents post as they work.
//   top     the shared goal as the boss; its HP is the work still open (it grows when an agent posts work
//           nobody planned, and drops as tasks finish)
//   middle  the agents: who holds what, what they say, the resource they write in, a check for every move
//           the kernel accepted and a cross for a refusal (the arena's shield names the rule); an orb flies
//           when one agent's artifact feeds another
//   bottom  the constellation: every task as it is posted, its dependencies as lines, coloured by status
// The demo (server/swarm/index.js) and session turns (server/swarm/run.js) emit swarm.* events.
import { C, FONT_DISPLAY, FONT_MONO } from './theme.js';
import { drawIcon } from './icons.js';
import { api } from './api.js';
import { t } from './i18n.js';

export function swarmRecoveryCard(sessionId, turnId) {
  const card = document.createElement('div');
  card.className = 'swarm-card sw-resume';
  const title = document.createElement('b');
  title.textContent = t('orch.sw.interrupted');
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  status.textContent = t('orch.sw.resumeCheck');
  card.append(title, status);
  const route = `/api/sessions/${sessionId}/swarm/resume`;
  api('GET', `${route}?turn=${encodeURIComponent(turnId)}`).then(({ recovery }) => {
    if (!recovery?.resumable) {
      status.textContent = recovery?.message || t('orch.sw.resumeUnavailable');
      return;
    }
    status.textContent = '';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    button.textContent = t('orch.sw.continue');
    card.append(button);
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await api('POST', route, { turn: turnId });
        button.remove();
        status.textContent = t('orch.sw.continued');
      } catch (err) {
        status.textContent = err.message;
        const checked = await api('GET', `${route}?turn=${encodeURIComponent(turnId)}`).catch(() => null);
        if (checked?.recovery?.resumable) button.disabled = false;
        else button.remove();
      }
    });
  }).catch(() => { status.textContent = t('orch.sw.resumeUnavailable'); });
  return card;
}

const ROLE_ICON = { scout: 'search', db: 'disk', fixer: 'hammer', tester: 'flask', free: 'star' };
const STATUS_COLOR = { todo: C.dim, claimed: C.lemon, running: C.cyan, blocked: C.orange, done: C.mint, failed: C.red, cancelled: C.dim };

const clip = (g, text, max) => {
  let s = String(text || '');
  if (g.measureText(s).width <= max) return s;
  while (s.length > 1 && g.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
};

export class SwarmBoard {
  constructor(arena) {
    this.a = arena;
    this.goal = '';
    this.agents = new Map();
    this.tasks = new Map();
    this.says = [];
    this.flows = [];
    this.marks = [];
    this.moves = 0;
    this.refused = 0;
    this.kernel = null;
    this.ended = null;
  }

  onEvent(ev) {
    const now = this.a.t;
    switch (ev.type) {
      case 'swarm.start':
        this.goal = ev.goal;
        this.kernel = ev.kernel;
        ev.agents.forEach((a, i) => this.agents.set(a.id, { ...a, i, state: 'idle', task: null, lock: null }));
        break;
      case 'swarm.post':
        this.tasks.set(ev.task, { id: ev.task, title: ev.title, by: ev.agent, deps: ev.deps || [], status: 'todo', born: now, owner: null, merged: false });
        break;
      case 'swarm.status': {
        const t = this.tasks.get(ev.task);
        if (t && ev.status === 'done' && t.status !== 'done') this.hitBoss(t);
        if (t) Object.assign(t, { status: ev.status, owner: ev.agent, changed: now });
        const a = this.agents.get(ev.agent);
        if (a) Object.assign(a, ev.status === 'done' ? { state: 'idle', task: null } : { state: ev.status, task: ev.task });
        break;
      }
      case 'swarm.say':
        this.says.push({ agent: ev.agent, text: ev.text, at: now });
        break;
      // the session-turn Swarm (server/swarm/run.js): a message on its board, said by the agent that wrote it (the
      // user's words have no agent on the stage); the agent's turn starting and ending
      case 'swarm.msg':
        if (ev.from !== 'you') this.says.push({ agent: ev.from, text: `${ev.to !== 'all' ? `→ ${ev.to === 'you' ? 'YOU' : ev.to}: ` : ''}${ev.text}`, at: now });
        break;
      case 'swarm.agent': {
        const a = this.agents.get(ev.agent);
        if (a && !a.task) a.state = ev.state === 'working' ? 'claimed' : 'idle';
        break;
      }
      case 'swarm.move':
        this.moves++;
        this.marks.push({ agent: ev.agent, at: now, ok: true });
        break;
      case 'swarm.refused':
        this.refused++;
        this.marks.push({ agent: ev.agent, at: now, ok: false });
        break;
      case 'swarm.publish':
        this.says.push({ agent: ev.agent, text: `+ ${ev.artifact}`, at: now });
        break;
      case 'swarm.flow':
        this.flows.push({ from: ev.from, to: ev.to, label: ev.artifact, at: now });
        break;
      case 'swarm.lock': {
        const a = this.agents.get(ev.agent);
        if (a) a.lock = ev.on ? ev.key : null;
        break;
      }
      case 'swarm.merge': {
        const t = this.tasks.get(ev.task);
        if (t) t.merged = true;
        this.mergeHit(t);
        break;
      }
      case 'swarm.end':
        this.ended = { status: ev.status, at: now };
        if (ev.status === 'met' || (ev.status === 'done' && !('verification' in ev))) this.bossDown();
        break;
      default:
        break;
    }
  }

  // where the HP bar is (the hits land there)
  hpPos() {
    return { x: this.a.w / 2, y: this.a.h * 0.06 + 34 };
  }

  // a task finished: the HP bar loses its share, with a hit that lands on the bar
  hitBoss(t) {
    if (this.quiet) return; // catching up with a Swarm already under way: no effects for what is past
    const a = this.a;
    const { x, y } = this.hpPos();
    a.shake = Math.max(a.shake, 6);
    a.ring(x, y, 26, C.red, 0.3, 3);
    a.spawn(x, y, 22, { colors: [C.red, '#ffffff', C.lemon], speed: 260, g: 600, life: 0.6 });
    a.pop(x, y + 18, `-1 · t${t.id}`, C.red, 16);
    if (a.sfx) {
      a.sfx.heroHit(t.id % 4);
      a.sfx.impact({ power: 0.35 });
    }
  }

  // a merge landed: a bigger hit, with a flash over the whole stage
  mergeHit(t) {
    if (this.quiet) return;
    const a = this.a;
    const { x, y } = this.hpPos();
    a.shake = Math.max(a.shake, 12);
    a.flashAll = Math.max(a.flashAll, 0.35);
    a.hitstopReq(0.07);
    a.ring(x, y, 60, C.lemon, 0.45, 6);
    a.ring(x, y, 34, '#ffffff', 0.35, 4);
    a.spawn(x, y, 48, { colors: [C.lemon, '#ffffff', C.mint], speed: 420, g: 500, life: 0.9 });
    a.pop(x, y + 22, t ? `MERGE · t${t.id}` : 'MERGE', C.lemon, 22);
    if (a.sfx) {
      a.sfx.impact({ power: 0.8 });
      a.sfx.monsterDown(1);
    }
  }

  // the goal is reached: the boss goes down
  bossDown() {
    if (this.quiet) return;
    const a = this.a;
    const { x, y } = this.hpPos();
    a.shake = Math.max(a.shake, 16);
    a.flashAll = Math.max(a.flashAll, 0.5);
    a.ring(x, y, 120, C.mint, 0.7, 8);
    a.spawn(x, y, 90, { colors: [C.mint, C.lemon, '#ffffff', C.pink], speed: 520, g: 380, life: 1.3 });
    if (a.sfx) a.sfx.bossDown();
  }

  agentPos(a) {
    const { w, h } = this.a;
    const n = Math.max(1, this.agents.size);
    const ang = -Math.PI / 2 + ((a.i + 0.5) / n) * Math.PI * 2;
    return { x: w / 2 + Math.cos(ang) * w * 0.34, y: h * 0.43 + Math.sin(ang) * h * 0.14 };
  }

  // how deep each task sits in the waits (dependencies always point to earlier tasks, so this ends)
  depths() {
    const memo = new Map();
    const d = (id) => {
      if (memo.has(id)) return memo.get(id);
      memo.set(id, 0);
      const x = this.tasks.get(id);
      const v = x && x.deps.length ? 1 + Math.max(...x.deps.map((dp) => d(dp.on))) : 0;
      memo.set(id, v);
      return v;
    };
    for (const id of this.tasks.keys()) d(id);
    return memo;
  }

  // the constellation: a task's column is how deep it sits in the waits, its row the order it came
  taskPos(t, depth = this.depths()) {
    const { w, h } = this.a;
    const col = depth.get(t.id) || 0;
    const same = [...this.tasks.values()].filter((x) => (depth.get(x.id) || 0) === col);
    const row = same.indexOf(t);
    const cols = Math.max(1, ...[...depth.values()].map((v) => v + 1));
    const top = h * 0.7;
    const bottom = h * 0.95;
    return {
      x: w * 0.1 + (cols === 1 ? w * 0.4 : (col / (cols - 1)) * w * 0.8),
      y: same.length === 1 ? (top + bottom) / 2 : top + (row / (same.length - 1)) * (bottom - top),
    };
  }

  draw(g) {
    const { w, h, t: now } = this.a;
    g.save();
    // ── the goal (boss) and its HP: the work still open ──
    const total = this.tasks.size;
    const open = [...this.tasks.values()].filter((x) => x.status !== 'done' && x.status !== 'cancelled').length;
    const clear = this.ended && this.ended.status === 'done';
    g.textAlign = 'center';
    g.font = `11px ${FONT_DISPLAY}`;
    g.fillStyle = C.dim;
    g.fillText(clear ? 'GOAL CLEAR' : 'SHARED GOAL', w / 2, h * 0.06);
    g.font = `15px ${FONT_DISPLAY}`;
    g.fillStyle = clear ? C.mint : C.ink;
    g.fillText(clip(g, this.goal, w * 0.86), w / 2, h * 0.06 + 20);
    const bw = Math.min(w * 0.7, 360);
    const bx = w / 2 - bw / 2;
    const by = h * 0.06 + 30;
    g.strokeStyle = C.dim;
    g.lineWidth = 1;
    g.strokeRect(bx, by, bw, 8);
    g.fillStyle = clear ? C.mint : C.red;
    g.fillRect(bx + 1, by + 1, Math.max(0, (bw - 2) * (total ? open / total : 1)), 6);
    g.font = `10px ${FONT_MONO}`;
    g.fillStyle = C.dim;
    g.fillText(`HP ${open}/${total}`, w / 2, by + 22);
    // the kernel's count, top right
    g.textAlign = 'right';
    g.fillStyle = C.mint;
    g.fillText(`KERNEL ✓ ${this.moves}${this.refused ? ` · ✗ ${this.refused}` : ''}`, w - 10, 16);

    // ── artifacts flowing from one agent to another ──
    for (const f of this.flows) {
      const age = now - f.at;
      if (age > 2.2) continue;
      const A = this.agents.get(f.from);
      const B = this.agents.get(f.to);
      if (!A || !B) continue;
      const p = this.agentPos(A);
      const q = this.agentPos(B);
      g.strokeStyle = C.lemon;
      g.globalAlpha = Math.max(0, 1 - age / 2.2) * 0.6;
      g.setLineDash([4, 4]);
      g.beginPath();
      g.moveTo(p.x, p.y);
      g.lineTo(q.x, q.y);
      g.stroke();
      g.setLineDash([]);
      const k = Math.min(1, age / 0.9);
      g.globalAlpha = 1;
      g.fillStyle = C.lemon;
      g.beginPath();
      g.arc(p.x + (q.x - p.x) * k, p.y + (q.y - p.y) * k, 5, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;

    // ── the agents ──
    for (const a of this.agents.values()) {
      const { x, y } = this.agentPos(a);
      const color = a.state === 'running' ? C.cyan : a.state === 'blocked' ? C.orange : a.state === 'claimed' ? C.lemon : C.dim;
      const pulse = a.state === 'running' ? 1 + Math.sin(now * 6) * 0.06 : 1;
      const s = Math.round(26 * pulse);
      g.fillStyle = color;
      drawIcon(g, ROLE_ICON[a.role] || 'star', Math.round(x - s / 2), Math.round(y - s / 2), s);
      g.textAlign = 'center';
      g.font = `12px ${FONT_DISPLAY}`;
      g.fillStyle = C.ink;
      g.fillText(a.id, x, y + s / 2 + 13);
      const task = a.task != null ? this.tasks.get(a.task) : null;
      g.font = `10px ${FONT_MONO}`;
      g.fillStyle = color;
      g.fillText(clip(g, task ? `t${task.id} ${task.title}` : a.state, w * 0.3), x, y + s / 2 + 26);
      if (a.lock) {
        g.fillStyle = C.pink;
        g.fillText(clip(g, `✎ ${a.lock}`, w * 0.3), x, y + s / 2 + 38);
      }
      // the kernel's answer to this agent's last move
      const m = [...this.marks].reverse().find((mk) => mk.agent === a.id);
      if (m && now - m.at < 0.7) {
        const k = (now - m.at) / 0.7;
        g.globalAlpha = 1 - k;
        g.font = `14px ${FONT_DISPLAY}`;
        g.fillStyle = m.ok ? C.mint : C.red;
        g.fillText(m.ok ? '✓' : '✗', x + s / 2 + 6, y - s / 2 - 4 - k * 12);
        g.globalAlpha = 1;
      }
      // what it says
      const say = [...this.says].reverse().find((sy) => sy.agent === a.id);
      if (say && now - say.at < 3) {
        g.font = `11px ${FONT_DISPLAY}`;
        const text = clip(g, say.text, Math.min(w * 0.42, 220));
        const tw = g.measureText(text).width + 12;
        const alpha = now - say.at > 2.4 ? 1 - (now - say.at - 2.4) / 0.6 : 1;
        g.globalAlpha = alpha;
        g.fillStyle = 'rgba(0,0,0,0.85)';
        const bxx = Math.max(4, Math.min(w - tw - 4, x - tw / 2));
        g.fillRect(bxx, y - s / 2 - 30, tw, 18);
        g.strokeStyle = color;
        g.strokeRect(bxx + 0.5, y - s / 2 - 29.5, tw - 1, 17);
        g.fillStyle = C.ink;
        g.textAlign = 'left';
        g.fillText(text, bxx + 6, y - s / 2 - 17);
        g.globalAlpha = 1;
      }
    }

    // ── the constellation: tasks as they appear, waits as lines ──
    const depth = this.depths();
    for (const t of this.tasks.values()) {
      const p = this.taskPos(t, depth);
      for (const d of t.deps) {
        const dt = this.tasks.get(d.on);
        if (!dt) continue;
        const q = this.taskPos(dt, depth);
        g.strokeStyle = d.kind === 'art' ? C.lemon : C.dim;
        g.setLineDash(d.kind === 'art' ? [3, 3] : []);
        g.globalAlpha = 0.7;
        g.beginPath();
        g.moveTo(q.x, q.y);
        g.lineTo(p.x, p.y);
        g.stroke();
        g.setLineDash([]);
        g.globalAlpha = 1;
      }
    }
    for (const t of this.tasks.values()) {
      const p = this.taskPos(t, depth);
      const grow = Math.min(1, (now - t.born) / 0.3);
      const r = 7 * grow * (t.status === 'running' ? 1 + Math.sin(now * 6) * 0.15 : 1);
      g.fillStyle = STATUS_COLOR[t.status] || C.dim;
      g.beginPath();
      g.arc(p.x, p.y, Math.max(0.5, r), 0, Math.PI * 2);
      if (t.status === 'todo') {
        g.strokeStyle = g.fillStyle;
        g.lineWidth = 1.5;
        g.stroke();
      } else g.fill();
      if (t.merged) {
        g.strokeStyle = C.lemon;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(p.x, p.y, r + 4, 0, Math.PI * 2);
        g.stroke();
      }
      g.textAlign = 'center';
      g.font = `9px ${FONT_MONO}`;
      g.fillStyle = C.ink;
      g.fillText(`t${t.id}`, p.x, p.y - 11);
    }
    g.restore();
  }
}
