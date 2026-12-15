// The progress panel shares tab selection with GmTodo. Only actual failures from
// the turn stream can post warnings. A glyph can also mean a user's own decision.
import { $ } from './dom.js';
import { focusId } from './app-state.js';
import { t } from './i18n.js';
import { fmt } from './theme.js';
import { refusalText } from './relics.js';
import { mountMonitor } from './monitor.js';
import { MonitorNotices } from './monitor-notices.js';

function warning(ev, members) {
  const task = members?.[ev.taskId] || ev.taskId;
  switch (ev.type) {
    case 'workflow.update':
      // RAID emits an @merge failure even for an explicit refusal. Use its orch.merge result once.
      if (ev.memberId === '@merge' || ev.note === 'cancelled') break;
      if (ev.memberId && ev.status === 'failed') return t('main.monitor.memberFailed', { name: members?.[ev.memberId] || ev.memberId });
      break;
    case 'orch.dispatch.end':
      if (ev.outcome === 'timeout') return t('main.monitor.timeout', { task });
      break;
    case 'orch.verdict':
      if (ev.success === false) return t('main.monitor.verdict', { task });
      break;
    case 'orch.kernel.refused':
      return t('main.kernel.refused', { op: ev.move, why: refusalText(ev.error) });
    case 'orch.kernel':
      if (ev.first?.move) return t('main.kernel.refused', { op: ev.first.move, why: refusalText(ev.first.error) });
      if (ev.broken || ev.rejected || ev.mismatches) return t('main.monitor.kernel');
      break;
    case 'orch.merge':
      if (ev.status === 'failed') return t('party.rr.merge.failed');
      if (ev.status === 'conflict') {
        const tasks = Array.isArray(ev.conflicts) && ev.conflicts.slice(0, 8).map((c) => c.taskId).join(', ');
        return tasks ? t('party.rr.merge.conflict', { tasks }) : t('party.rr.merge.failed');
      }
      if (ev.status === 'blocked-dirty') return t('party.rr.merge.blocked-dirty');
      if (ev.status === 'blocked-kernel') return t('main.monitor.kernel');
      if (ev.status === 'kept') return t('main.monitor.kept');
      break;
    case 'swarm.status':
      if (ev.status === 'failed') return t('main.monitor.taskFailed', { name: ev.agent, task: ev.task });
      break;
    case 'swarm.expired':
      return t('main.swarm.expired', { task: ev.task, from: ev.from, by: ev.by });
    case 'swarm.mergefail':
      return t('main.swarm.mergeFail', { agent: ev.agent, task: ev.task, why: ev.why });
    case 'swarm.refused':
      return t('main.kernel.refusedBy', { agent: ev.agent, op: ev.move, why: refusalText(ev.error) });
    case 'swarm.agent':
      if (ev.state === 'error') return t('main.swarm.error', { agent: ev.agent, message: ev.why || '?' });
      break;
    case 'swarm.end':
      if (ev.status === 'failed' || ev.status === 'kernel-down') return t('main.swarm.failed', { why: t(`orch.sw.status.${ev.status}`) });
      break;
  }
}

export function initProgress({ openGrimoire, isLoading }) {
  const root = $('quest');
  const tab = $('monitor-tab');
  const notices = new MonitorNotices();
  const sync = mountMonitor(root, isLoading);
  const agents = root.querySelector('[data-open="agents"]');
  const context = root.querySelector('.mon-instructions');
  const message = root.querySelector('.mon-message');
  for (const button of root.querySelectorAll('[data-open]')) {
    button.addEventListener('click', () => openGrimoire(button.dataset.open));
  }

  function paintNotices() {
    const { warnings = [], instructions = '' } = notices.current || {};
    const first = warnings[0] || '';
    message.hidden = !first;
    if (message.firstElementChild.textContent !== first) message.firstElementChild.textContent = first;
    if (first) {
      tab.dataset.warning = warnings.length;
      tab.title = t('main.monitor.warning', { n: warnings.length });
      tab.setAttribute('aria-label', t('html.monitor') + ' · ' + tab.title);
    } else {
      tab.removeAttribute('data-warning');
      tab.removeAttribute('title');
      tab.removeAttribute('aria-label');
    }
    agents.title = instructions;
    context.textContent = instructions;
    context.hidden = !instructions;
  }
  message.querySelector('button').addEventListener('click', () => {
    notices.current?.warnings.shift();
    paintNotices();
    if (message.hidden) tab.focus({ preventScroll: true });
  });

  function warn(text) {
    if (notices.warn(text)) paintNotices();
  }

  function event(T, ev) {
    if (typeof ev?.type !== 'string' || !notices.advance(T.sessionId, T.turnId, ev.seq, T.live)) return;
    if (ev.type === 'context' && ev.instructions) {
      const { files, status } = ev.instructions;
      const vars = { n: (files || []).filter((f) => !f.omitted).length, tokens: fmt(ev.tokens) };
      notices.current.instructions = status === 'cleared' ? t('main.quest.insCleared')
        : status === 'updated' ? t('main.quest.insUpdated', vars) : t('main.quest.insEquipped', vars);
      paintNotices();
    } else if (ev.type.startsWith('orch.') || ev.type.startsWith('swarm.') || ev.type === 'workflow.update') {
      warn(warning(ev, T.members));
    }
  }

  // GmTodo owns selection, including the default tab when the phone opens the TODO page.
  $('qtabs').addEventListener('keydown', (event) => {
    if (!event.target.matches('.qtab') || event.altKey || event.ctrlKey || event.metaKey) return;
    const tabs = [...event.currentTarget.querySelectorAll('.qtab')];
    let index = tabs.indexOf(event.target);
    if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = tabs.length - 1;
    else if (event.key === 'ArrowLeft') index = (index + tabs.length - 1) % tabs.length;
    else if (event.key === 'ArrowRight') index = (index + 1) % tabs.length;
    else return;
    event.preventDefault();
    tabs[index].focus({ preventScroll: true });
    tabs[index].click();
  });
  return {
    sync,
    warn,
    event,
    live(T) { notices.advance(T.sessionId, T.turnId, T.lastSeq, true); },
    recover(sessionId, records) {
      const turnId = notices.current?.turnId;
      if (!turnId || notices.current.id !== sessionId) return;
      const record = records.find((r) => r.id === turnId);
      if (!record) return;
      const saved = { sessionId, turnId, live: false };
      for (const ev of record.events || []) event(saved, ev);
      notices.current.turnId = null; // The turn is complete. Never scan this record again.
    },
    session(seq) {
      if (notices.current?.id !== focusId) {
        notices.select(focusId);
        paintNotices();
        root.querySelector('.mon-scroll').scrollTop = 0;
      }
      root.querySelector('.mon-session').textContent = seq ? '#' + seq : '';
      sync();
    },
  };
}

// Compatibility for arena callbacks that still publish decorative log lines.
export function quest() {}
