// The crew of the LOG's newest turn: a RAID's workers or a Swarm's agents (transcript.js AssistantView.crew).
//   crewLine(crew)   the line above the input, in the place and look of GameMaster's line of its sessions:
//                    "RAID 3: 作業中 2 · 完了 1"
//   CrewMenu         the list that line opens: each worker (a RAID's task) or agent (a Swarm's) with its model, its
//                    state and its time. Picking one opens its log (party-ui.js: the worker log, as a task in the RAID
//                    card does). A menu next to the line, not a new tab.
import { t } from './i18n.js';
import { showPopover, hidePopover, closeOnOutside } from './popover.js';

const ORDER = ['running', 'waiting', 'done', 'failed'];

// what a member's state counts as in the line: running · waiting · done · failed
export function crewBucket(status) {
  if (status === 'running' || status === 'working') return 'running';
  if (status === 'done') return 'done';
  if (['failed', 'error', 'stalled', 'cancelled', 'blocked'].includes(status)) return 'failed';
  return 'waiting';
}

// '' while the crew has no member yet (a RAID still planning)
export function crewLine(crew) {
  if (!crew || !crew.members.size) return '';
  const n = {};
  for (const m of crew.members.values()) {
    const b = crewBucket(m.status);
    n[b] = (n[b] || 0) + 1;
  }
  const parts = ORDER.filter((b) => n[b]).map((b) => t(`main.crew.${b}`, { n: n[b] }));
  return t('main.crew.line', { kind: crew.kind === 'swarm' ? 'SWARM' : 'RAID', n: crew.members.size, parts: parts.join(' · ') });
}

// a member's own state in words: a RAID task's (waiting … cancelled), a Swarm agent's (new … stalled)
const STATES = ['waiting', 'running', 'done', 'failed', 'blocked', 'cancelled', 'new', 'idle', 'held', 'working', 'stalled', 'error'];
const stateText = (status) => t(`main.crew.st.${STATES.includes(status) ? status : 'waiting'}`);

// 42s · 3m05s · 1h02m
export function crewTime(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

// a member's time: how long its worker took, or has been at it so far; '' before it started
function timeOf(m, now = Date.now()) {
  if (m.ms != null) return crewTime(m.ms);
  return m.at && crewBucket(m.status) === 'running' ? crewTime(now - m.at) : '';
}

// a RAID task without a worker yet has no log to open; every Swarm agent has one
const canOpen = (crew, m) => crew.kind === 'swarm' || !!m.did;

export class CrewMenu {
  // onOpen(member, crew): open that member's log (party-ui.js openCrewMember, given by main.js)
  constructor({ onOpen }) {
    const root = document.createElement('div');
    root.className = 'model-menu crew-menu';
    root.hidden = true;
    root.setAttribute('role', 'menu');
    root.setAttribute('aria-label', 'CREW');
    document.body.appendChild(root);
    this.root = root;
    this.onOpen = onOpen;
    this.view = null; // the turn's view whose crew is listed
    this.timer = 0;
    closeOnOutside(this);
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open(view, anchor) {
    this.view = view;
    this.anchor = anchor;
    this.draw();
    showPopover(this, anchor);
    const first = this.root.querySelector('.crew-row:not([disabled])');
    if (first) first.focus();
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (this.isOpen) this.times();
      else clearInterval(this.timer);
    }, 1000);
  }

  close(refocus = false) {
    clearInterval(this.timer);
    hidePopover(this, refocus);
  }

  toggle(view, anchor) {
    if (this.isOpen) this.close();
    else this.open(view, anchor);
  }

  // the crew changed while the list is open: drawn again, the focus kept on the same row
  refresh(view) {
    if (!this.isOpen) return;
    this.view = view;
    const keep = document.activeElement && this.root.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    this.draw();
    const again = keep ? this.root.querySelector(`.crew-row[data-id="${CSS.escape(keep)}"]`) : null;
    if (again && !again.disabled) again.focus();
  }

  draw() {
    const crew = this.view && this.view.crew;
    const root = this.root;
    root.replaceChildren();
    if (!crew) return;
    const swarm = crew.kind === 'swarm';
    const head = document.createElement('div');
    head.className = 'mm-head';
    head.innerHTML = '<b></b><small></small>';
    head.querySelector('b').textContent = crewLine(crew) || (swarm ? 'SWARM' : 'RAID');
    head.querySelector('small').textContent = t(swarm ? 'main.crew.subSwarm' : 'main.crew.sub');
    root.append(head);
    for (const m of crew.members.values()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'crew-row';
      b.dataset.id = m.id;
      b.dataset.s = crewBucket(m.status);
      b.setAttribute('role', 'menuitem');
      b.innerHTML = '<i class="crew-dot" aria-hidden="true"></i><span class="crew-main"><b></b><small></small></span><span class="crew-st"></span><span class="crew-time"></span>';
      // a RAID's task: its type mark and id, then its title; a Swarm's agent: its letter
      const name = swarm ? m.id : `${String(m.label || m.id).split(' · ')[0]}${m.title ? ` ${m.title}` : ''}`;
      b.querySelector('b').textContent = name;
      b.querySelector('small').textContent = m.model || '';
      b.querySelector('.crew-st').textContent = stateText(m.status);
      if (canOpen(crew, m)) {
        b.title = t('main.crew.open');
        b.addEventListener('click', () => {
          this.close();
          this.onOpen(m, crew);
        });
      } else {
        b.disabled = true;
        b.title = t('main.crew.noLog');
      }
      root.append(b);
    }
    this.times();
  }

  times() {
    const crew = this.view && this.view.crew;
    if (!crew) return;
    const now = Date.now();
    for (const b of this.root.querySelectorAll('.crew-row')) {
      const m = crew.members.get(b.dataset.id);
      const v = m ? timeOf(m, now) : '';
      const el = b.querySelector('.crew-time');
      if (el.textContent !== v) el.textContent = v;
    }
  }
}
