// GUILD → HEROES. Activity is a view of the session feed, independent of RAID scores.
import { h } from './guild-common.js';
import { t } from './i18n.js';
import { icEl } from './icons.js';
import { modelActivity } from './hero-activity.js';

const put = (node, text) => {
  if (node.textContent !== text) node.textContent = text;
};
const pad = (n) => String(n).padStart(2, '0');

// Absolute local times stay correct without a clock ticking while the dialog is open.
function stamp(item) {
  if (!item.at) return '—';
  const d = new Date(item.at);
  const year = d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + '/';
  const time = year + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  return item.state === 'working' || item.state === 'waiting' ? t('guild.work.started', { time }) : time;
}

function counts() {
  const working = h('b'), waiting = h('b');
  return {
    node: h('span.gd-work-counts',
      h('span', t('guild.work.working'), working),
      h('span', t('guild.work.waiting'), waiting)),
    update(a, b) {
      put(working, String(a));
      put(waiting, String(b));
      working.parentElement.classList.toggle('busy', a > 0);
      waiting.parentElement.classList.toggle('wait', b > 0);
    },
  };
}

function workRow(hero, open) {
  const totals = hero && counts();
  const source = h('span.gd-work-source'), status = h('span.gd-work-status'), when = h('span.gd-work-time');
  const node = hero ? h('button.gd-work-row', {
    type: 'button', title: hero.name + ' · ' + hero.provider, dataset: { model: hero.key }, on: { click: () => open(hero) },
  }, h('span.gd-work-name', h('b', hero.name), h('small', hero.provider)), totals.node) : h('div.gd-work-row');
  node.append(source, status, when);
  return {
    node,
    update(item, group, online) {
      if (totals) totals.update(online ? group.working : '—', online ? group.waiting : '—');
      const kind = item.agent ? t('guild.work.swarm', { agent: item.agent }) : t(`guild.work.${item.kind}`);
      const action = item.groupEnd ? t(`guild.work.group.${item.state}`) : t(`guild.work.${item.phase || item.state}`);
      put(source, item.seq == null ? kind : kind + ' · #' + item.seq);
      put(status, item.turns ? t('guild.work.turns', { action, n: item.turns })
        : item.tools ? t('guild.work.tools', { action, n: item.tools }) : action);
      put(when, stamp(item));
      if (node.dataset.state !== item.state) node.dataset.state = item.state;
    },
  };
}

export function mountActivity({ getHub, models, detail, open }) {
  const roster = new Map((detail ? [detail] : models).map((m) => [m.key, m]));
  const inView = (work) => roster.has(work.ref);
  const totals = counts();
  const title = detail ? detail.name : t('guild.work.title');
  const list = h('div.gd-work-list', {
    dataset: { keepScroll: detail ? 'hero-detail' : 'hero-activity' },
    ...(detail ? { tabIndex: 0, 'aria-label': title } : {}),
  });
  const scope = h('small');
  const empty = h('div.gd-work-empty', t('guild.work.empty'));
  const root = h('section.gd-work', { class: detail ? 'single' : null, 'aria-label': title },
    h('div.gd-work-head', h('b', icEl('chart'), title), totals.node, scope),
    list, empty);
  const rows = new Map();
  let frame = 0;

  function paint() {
    frame = 0;
    if (document.hidden) return;
    const { online, map } = getHub();
    // Keep the last snapshot in place on disconnect, without claiming its counts are current.
    put(scope, t(!online ? 'guild.work.offline' : detail ? 'guild.work.detail' : 'guild.work.scope'));
    root.classList.toggle('offline', !online);
    const work = modelActivity(map.values(), roster);
    let working = 0, waiting = 0;
    const visible = new Set();
    function show(key, hero, item, group) {
      visible.add(key);
      let row = rows.get(key);
      if (!row) {
        row = workRow(hero, open);
        rows.set(key, row);
        list.append(row.node);
      }
      row.update(item, group, online);
    }
    if (detail) {
      const group = work.get(detail.key);
      if (group) {
        working = group.working;
        waiting = group.waiting;
        [...group.active, ...group.recent].forEach((item, i) => show(i, null, item));
      }
    } else {
      // Put busy models first on entry. Keep the buttons in place as their counts change.
      const used = [...work.keys()].map((key) => roster.get(key));
      const top = (group) => group.active[0] || group.recent[0];
      if (!rows.size) used.sort((a, b) => {
        const x = work.get(a.key), y = work.get(b.key);
        return y.waiting - x.waiting || y.working - x.working || top(y).at - top(x).at;
      });
      for (const hero of used) {
        const group = work.get(hero.key);
        working += group.working;
        waiting += group.waiting;
        show(hero.key, hero, top(group), group);
      }
    }
    for (const [key, row] of rows) {
      if (visible.has(key)) continue;
      if (row.node === document.activeElement) root.closest('.gd-card')?.focus({ preventScroll: true });
      row.node.remove();
      rows.delete(key);
    }
    totals.update(online ? working : '—', online ? waiting : '—');
    if (!rows.size && document.activeElement === list) root.closest('.gd-card')?.focus({ preventScroll: true });
    empty.toggleAttribute('hidden', !!rows.size || !online);
    list.toggleAttribute('hidden', !rows.size);
  }

  const refresh = (meta, prev) => {
    if (frame || document.hidden) return;
    if (meta && !meta.heroWork?.some(inView) && !prev?.heroWork?.some(inView)) return;
    if (meta && prev && meta.phase === prev.phase && meta.kind === prev.kind && meta.archived === prev.archived &&
        JSON.stringify(meta.heroWork) === JSON.stringify(prev.heroWork)) return;
    frame = requestAnimationFrame(paint);
  };
  const visibility = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!document.hidden) paint();
  };
  document.addEventListener('visibilitychange', visibility);
  paint();
  return {
    root, refresh,
    stop() {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', visibility);
    },
  };
}
