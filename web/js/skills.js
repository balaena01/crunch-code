// GUILD → SKILLS (server/skills/, docs/skills.md): the skills this session's work folder sees, as cards.
//   DECK      the cards (LV from the uses, +N from the AI's changes, the place), a filter by place; a card opens its
//             contents: SKILL.md (edit by hand), its files, its history, how each AI gets it, move, remove
//   HOW EACH AI GETS THEM   one row per harness and our own loop; "Check" asks Claude Code (initialize) or Codex
//             (skills/list) which skills it sees — no model is called
// On a phone the contents open as a sheet over the deck (back closes it). Nothing here sends a prompt to a model.
// Data: GET /api/skills?session=<id> (guild.cache.skills), the rest from /api/skills/* (server/skills/api.js).

import { api } from './api.js';
import { t } from './i18n.js';
import { toVar } from './theme.js';
import { fmtWhen } from './usage.js';

// the rarity of a card from its LV (the same steps as the tool cards: web/js/economy.js CARD_LEVELS)
const RARITY = ['#8f84b8', '#8f84b8', '#7cf27c', '#7cf27c', '#4fd8ff', '#b18cff', '#ffb347', '#ff4fa3'];
export const rarityColor = (level) => RARITY[Math.max(0, Math.min(RARITY.length - 1, level | 0))];
const stars = (level) => (level > 0 ? `★${level}` : '☆0'); // i18n-ok

const sessionId = (guild) => ((guild.getSession && guild.getSession()) || {}).id || '';
export const skillsUrl = (guild) => `/api/skills?session=${encodeURIComponent(sessionId(guild))}`;
const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
const fmtSize = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);

const placeLabel = (s) => (s.place === 'cli' ? t('skills.place.cli', { where: t(`skills.where.${s.where || 'agents'}`) }) : t(`skills.place.${s.place}`));
const outside = (s) => s.place === 'agents' || s.place === 'cli';

// how a harness gets this skill: { ok, key } (key: skills.given.*)
function givenBy(s, how) {
  if (s.standIn) return { ok: false, key: 'no' };
  if (s.place === 'repo') return { ok: true, key: how === 'claude' ? 'reads' : how };
  if (s.place === 'home') return { ok: true, key: how === 'claude' ? 'addDir' : how };
  if (s.place === 'agents') return how === 'roots' ? { ok: true, key: 'reads' } : how === 'claude' ? { ok: false, key: 'no' } : { ok: true, key: how };
  // a CLI's own: only that CLI reads it (~/.agents/skills: Codex)
  const mine = (s.where === 'claude' && how === 'claude') || ((s.where === 'codex' || s.where === 'agents') && how === 'roots');
  return mine ? { ok: true, key: 'reads' } : { ok: false, key: 'no' };
}

// demo data (open(tab, { demo: true }) makes no API calls)
export function skillsDemo() {
  const card = (uses, plus = 0) => ({ uses, level: [1, 3, 8, 20, 50, 120, 300].filter((n) => uses >= n).length, plus, next: [1, 3, 8, 20, 50, 120, 300].find((n) => n > uses) || null, lastAt: uses ? new Date(Date.now() - 3600e3).toISOString() : null, history: plus ? [{ at: new Date().toISOString(), what: 'fixed', by: 'smith' }] : [] });
  const sk = (name, place, description, icon, color, uses, plus, extra = {}) => ({ key: `${place}:demo:${name}`, name, place, where: null, rel: place === 'repo' ? `.claude/skills/${name}` : `home/.claude/skills/${name}`, description, look: { icon, color }, files: [{ path: 'SKILL.md', size: 1200 }, ...(extra.files || [])], problems: [], editable: place === 'repo' || place === 'home', card: card(uses, plus), ...extra });
  return {
    root: '/demo',
    skills: [
      sk('screen-check', 'repo', 'Take screenshots of the screen on a test server with npm run shot.', '📸', '#4fd8ff', 23, 2, { files: [{ path: 'scripts/notes.md', size: 400 }] }),
      sk('run-tests', 'repo', 'Pick and run the tests that match what changed.', '🧪', '#7cf27c', 9, 0),
      sk('release-notes', 'home', 'Write the release notes from the commits since the last tag.', '📜', '#ffe14f', 2, 1),
      { ...sk('treg', 'cli', 'External data and generative models.', '🃏', '#ffe14f', 5, 0), where: 'claude', rel: '~/.claude/skills/treg', editable: false },
    ],
    same: {},
    harnesses: [
      { id: 'claude-code', label: 'Claude Code', ready: true, skills: 'claude' },
      { id: 'codex', label: 'Codex', ready: true, skills: 'roots' },
      { id: 'grok', label: 'Grok Build', ready: false, skills: 'text' },
      { id: 'gemini', label: 'Gemini CLI', ready: false, skills: 'text' },
    ],
    homeDir: '~/.crunch-code/skills/home/.claude/skills',
  };
}

// a card face (also used in the LOG line, small)
function cardFace(h, s, { on = false, onClick = null } = {}) {
  const c = s.card || { uses: 0, level: 0, plus: 0 };
  return h(
    'button.sk-card',
    { type: 'button', class: [on ? 'on' : '', outside(s) ? 'outside' : '', s.problems && s.problems.length ? 'warn' : ''].filter(Boolean).join(' ') || null, style: { '--sk': toVar((s.look && s.look.color) || '#ffe14f'), '--rk': toVar(rarityColor(c.level)) }, title: `${s.name}\n${s.description || ''}`, on: onClick ? { click: onClick } : {} },
    h('span.sk-top', h('i.sk-icon', (s.look && s.look.icon) || '🃏'), h('b.sk-lv', stars(c.level))),
    h('b.sk-name', s.name),
    h('small.sk-place', placeLabel(s)),
    h('span.sk-nums', h('span', t('skills.uses', { n: c.uses })), c.plus ? h('span.sk-plus', `+${c.plus}`) : null),
  );
}

export function renderSkillsTab({ h, guild }) {
  const data = guild.cache.skills || { skills: [], harnesses: [], same: {} };
  const ui = guild.ui.skills || (guild.ui.skills = { view: 'deck', filter: 'all', sel: null, tab: 'md', item: null, file: null, edit: null, probe: {} });
  const body = guild.body;
  const reload = async (keepSel = true) => {
    if (!guild.demo) guild.cache.skills = await api('GET', skillsUrl(guild));
    if (!keepSel || !(guild.cache.skills.skills || []).some((s) => s.key === ui.sel)) ui.sel = null;
    ui.item = null;
    ui.file = null;
    ui.edit = null;
    guild.rerender();
  };
  const fail = (err) => guild.toast((err && err.message) || String(err));
  const seg = (items, cur, pick) => h('div.seg', items.map(([id, label]) => h('button', { type: 'button', class: id === cur ? 'on' : null, on: { click: () => pick(id) } }, label)));

  body.append(
    h(
      'div.sk-bar',
      seg(
        [
          ['deck', t('skills.view.deck')],
          ['harness', t('skills.view.harness')],
        ],
        ui.view,
        (v) => {
          ui.view = v;
          guild.tick();
          guild.rerender();
        },
      ),
      ui.view === 'deck'
        ? seg(
            ['all', 'repo', 'home', 'outside'].map((f) => [f, t(`skills.filter.${f}`)]),
            ui.filter,
            (f) => {
              ui.filter = f;
              guild.rerender();
            },
          )
        : null,
    ),
  );

  if (ui.view === 'harness') {
    renderHarnesses({ h, guild, data, ui, body });
    return;
  }

  const all = data.skills || [];
  // "All": a CLI's own skill only once an AI used it (each CLI may bring many); "Outside" shows every one
  const shown = all.filter((s) => (ui.filter === 'all' ? s.place !== 'cli' || (s.card && s.card.uses > 0) : ui.filter === 'outside' ? outside(s) : s.place === ui.filter));
  if (!all.length) {
    body.append(h('p.sk-empty', t('skills.empty')));
    return;
  }
  if (!shown.length) body.append(h('p.sk-empty', t('skills.emptyFilter')));
  const grid = h('div.sk-grid', { dataset: { keepScroll: 'sk-grid' } });
  for (const s of shown)
    grid.append(
      cardFace(h, s, {
        on: s.key === ui.sel,
        onClick: () => {
          ui.sel = ui.sel === s.key ? null : s.key;
          ui.tab = 'md';
          ui.item = null;
          ui.file = null;
          ui.edit = null;
          guild.tick();
          guild.rerender();
        },
      }),
    );
  body.append(grid);
  const sel = all.find((s) => s.key === ui.sel);
  if (!sel) {
    body.append(h('p.sk-hint', t('skills.pick')));
    if (data.homeDir) body.append(h('small.sk-home', t('skills.homeDir', { dir: data.homeDir })));
    return;
  }
  body.append(renderDetail({ h, guild, data, ui, s: sel, reload, fail }));
}

// one skill's contents
function renderDetail({ h, guild, data, ui, s, reload, fail }) {
  const c = s.card || { uses: 0, level: 0, plus: 0, history: [] };
  const close = () => {
    ui.sel = null;
    ui.edit = null;
    guild.rerender();
  };
  // SKILL.md (and its history) come with GET /item; asked once per selection
  if (!s.standIn && !ui.item && !guild.demo) {
    api('GET', `/api/skills/item?${q({ session: sessionId(guild), key: s.key })}`).then(
      (r) => {
        if (ui.sel !== s.key) return;
        ui.item = r;
        guild.rerender();
      },
      (err) => {
        ui.item = { error: err.message };
        guild.rerender();
      },
    );
  }
  if (guild.demo && !ui.item) ui.item = { text: `---\nname: ${s.name}\ndescription: ${s.description}\n---\n\n# ${s.name}\n\n1. …\n`, skill: s };
  const nums = h(
    'div.sk-nums-row',
    h('b.sk-lv-big', { style: { '--rk': toVar(rarityColor(c.level)) } }, `LV ${c.level}`),
    h('span', t('skills.usesLong', { n: c.uses })),
    h('span', c.next ? t('skills.next', { n: c.next - c.uses }) : c.uses ? t('skills.max') : ''),
    c.plus ? h('span.sk-plus', { title: t('skills.plusHelp') }, t('skills.plus', { n: c.plus })) : null,
    h('small', c.lastAt ? t('skills.last', { when: fmtWhen(new Date(c.lastAt).getTime()) }) : t('skills.never')),
  );
  const problems = (s.problems || []).length ? h('ul.sk-problems', s.problems.map((p) => h('li', `⚠ ${t(`skills.problem.${p}`)}`))) : null;
  const given = h(
    'div.sk-given',
    h('small', t('skills.given.title')),
    ...(data.harnesses || []).map((hx) => {
      const g = givenBy(s, hx.skills);
      return h('span.sk-given-row', { class: g.ok ? 'ok' : 'no' }, `${g.ok ? '✓' : '·'} ${hx.label}: ${t(`skills.given.${g.key}`)}`);
    }),
    h('span.sk-given-row', { class: s.place === 'cli' || s.standIn ? 'no' : 'ok' }, `${s.place === 'cli' || s.standIn ? '·' : '✓'} ${t('skills.harness.own')}: ${t(`skills.given.${s.place === 'cli' || s.standIn ? 'no' : 'tool'}`)}`),
  );

  const tabs = h(
    'div.seg.sk-tabs',
    [
      ['md', t('skills.tab.md')],
      ['files', t('skills.tab.files', { n: (s.files || []).length })],
      ['history', t('skills.tab.history')],
    ].map(([id, label]) =>
      h(
        'button',
        {
          type: 'button',
          class: ui.tab === id ? 'on' : null,
          on: {
            click: () => {
              ui.tab = id;
              guild.rerender();
            },
          },
        },
        label,
      ),
    ),
  );
  let pane;
  if (s.standIn) pane = h('p.sk-note', t('skills.standIn'));
  else if (ui.tab === 'md') pane = mdPane({ h, guild, ui, s, reload, fail });
  else if (ui.tab === 'files') pane = filesPane({ h, guild, ui, s });
  else
    pane = (c.history || []).length
      ? h(
          'ul.sk-history',
          [...c.history].reverse().map((x) => h('li', h('span', fmtWhen(new Date(x.at).getTime())), ' ', t(`skills.history.${x.what}`))),
        )
      : h('p.sk-note', t('skills.noHistory'));

  const acts = [];
  if (s.editable && !guild.demo) {
    const to = s.place === 'repo' ? 'home' : 'repo';
    acts.push(
      h(
        'button.chip',
        {
          type: 'button',
          on: {
            click: async () => {
              if (!window.confirm(t(`skills.moveConfirm.${to}`, { name: s.name }))) return;
              try {
                const r = await api('POST', '/api/skills/move', { session: sessionId(guild), key: s.key, to });
                ui.sel = r.key;
                guild.toast(t('skills.moved'));
                await reload();
              } catch (err) {
                fail(err);
              }
            },
          },
        },
        t(to === 'home' ? 'skills.moveToHome' : 'skills.moveToRepo'),
      ),
      h(
        'button.chip.danger',
        {
          type: 'button',
          on: {
            click: async () => {
              if (!window.confirm(t(`skills.removeConfirm.${s.place}`, { name: s.name, rel: s.rel }))) return;
              try {
                await api('DELETE', `/api/skills/item?${q({ session: sessionId(guild), key: s.key })}`);
                guild.toast(t('skills.removed'));
                await reload(false);
              } catch (err) {
                fail(err);
              }
            },
          },
        },
        t('skills.remove'),
      ),
    );
  }
  return h(
    'div.sk-detail',
    { style: { '--sk': toVar((s.look && s.look.color) || '#ffe14f'), '--rk': toVar(rarityColor(c.level)) } },
    h(
      'div.sk-dhead',
      h('button.chip.icon.sk-back', { type: 'button', 'aria-label': t('skills.close'), title: t('skills.close'), on: { click: close } }, '←'),
      h('i.sk-icon.big', (s.look && s.look.icon) || '🃏'),
      h('div.sk-dtitle', h('b', s.name), h('small', `${placeLabel(s)}${s.rel ? ` · ${s.rel}` : ''}`)),
    ),
    s.description ? h('p.sk-desc', s.description) : null,
    nums,
    problems,
    given,
    tabs,
    pane,
    acts.length ? h('div.sk-acts', acts) : !s.editable ? h('small.sk-note', t('skills.readOnly')) : null,
  );
}

function mdPane({ h, guild, ui, s, reload, fail }) {
  const item = ui.item;
  if (!item) return h('p.sk-note', t('skills.file.loading'));
  if (item.error) return h('p.eq-error', item.error);
  if (ui.edit != null) {
    const ta = h('textarea.gd-textarea.sk-edit', { rows: 18, spellcheck: false, value: ui.edit });
    ta.addEventListener('input', () => (ui.edit = ta.value));
    const save = h('button.chip.go', { type: 'button' }, t('skills.save'));
    save.addEventListener('click', async () => {
      save.disabled = true;
      try {
        await api('PUT', '/api/skills/item', { session: sessionId(guild), key: s.key, text: ui.edit });
        guild.toast(t('skills.saved'));
        await reload();
      } catch (err) {
        save.disabled = false;
        fail(err);
      }
    });
    return h('div.sk-pane', ta, h('div.sk-acts', save, h('button.chip', { type: 'button', on: { click: () => ((ui.edit = null), guild.rerender()) } }, t('skills.cancel'))));
  }
  return h(
    'div.sk-pane',
    h('pre.sk-code', item.text || ''),
    s.editable && !guild.demo ? h('div.sk-acts', h('button.chip', { type: 'button', on: { click: () => ((ui.edit = item.text || ''), guild.rerender()) } }, t('skills.edit'))) : null,
  );
}

function filesPane({ h, guild, ui, s }) {
  const rows = (s.files || []).map((f) =>
    h(
      'button.sk-file',
      {
        type: 'button',
        class: ui.file && ui.file.path === f.path ? 'on' : null,
        on: {
          click: () => {
            if (guild.demo) return;
            ui.file = { path: f.path, loading: true };
            guild.rerender();
            api('GET', `/api/skills/file?${q({ session: sessionId(guild), key: s.key, path: f.path })}`).then(
              (r) => {
                if (ui.sel !== s.key) return;
                ui.file = r;
                guild.rerender();
              },
              (err) => {
                ui.file = { path: f.path, error: err.message };
                guild.rerender();
              },
            );
          },
        },
      },
      h('code', f.path),
      h('small', fmtSize(f.size)),
    ),
  );
  const f = ui.file;
  const view = !f
    ? h('p.sk-note', t('skills.file.pick'))
    : f.loading
      ? h('p.sk-note', t('skills.file.loading'))
      : f.error
        ? h('p.eq-error', f.error)
        : f.binary
          ? h('p.sk-note', t('skills.file.binary'))
          : f.tooLarge
            ? h('p.sk-note', t('skills.file.tooLarge', { size: fmtSize(f.size) }))
            : h('pre.sk-code', f.text);
  return h('div.sk-pane', h('div.sk-files', rows), view);
}

// HOW EACH AI GETS THEM
function renderHarnesses({ h, guild, data, ui, body }) {
  body.append(h('p.sk-hint', t('skills.harness.help')));
  const ours = (data.skills || []).filter((s) => s.place === 'repo' || s.place === 'home').map((s) => s.name);
  const rows = (data.harnesses || []).map((hx) => {
    const p = ui.probe[hx.id];
    const canAsk = hx.skills === 'claude' || hx.skills === 'roots';
    let result = null;
    if (!hx.ready) result = h('small.sk-note', t('skills.harness.notReady'));
    else if (p && p.busy) result = h('small.sk-note', t('skills.harness.checking'));
    else if (p && p.error) result = h('small.eq-error', t('skills.harness.failed', { error: p.error }));
    else if (p && p.can === false) result = h('small.sk-note', t('skills.harness.cannot'));
    else if (p && p.names) {
      const seen = ours.filter((n) => p.names.includes(n));
      result = h('small', { class: seen.length ? 'sk-ok' : 'sk-note' }, seen.length ? t('skills.harness.seen', { names: seen.join(', ') }) : t('skills.harness.seenNone'));
    }
    const check =
      canAsk && hx.ready && !guild.demo
        ? h(
            'button.chip',
            {
              type: 'button',
              disabled: !!(p && p.busy),
              on: {
                click: async () => {
                  ui.probe[hx.id] = { busy: true };
                  guild.rerender();
                  try {
                    ui.probe[hx.id] = await api('POST', '/api/skills/probe', { session: sessionId(guild), harness: hx.id });
                  } catch (err) {
                    ui.probe[hx.id] = { error: err.message };
                  }
                  guild.rerender();
                },
              },
            },
            t('skills.harness.check'),
          )
        : null;
    return h('div.sk-hx', h('div.sk-hx-head', h('b', hx.label), check), h('small', t(`skills.harness.how.${hx.skills}`)), result);
  });
  rows.push(h('div.sk-hx', h('div.sk-hx-head', h('b', t('skills.harness.own'))), h('small', t('skills.harness.how.tool'))));
  body.append(h('div.sk-hxs', rows));
  if (data.homeDir) body.append(h('small.sk-home', t('skills.homeDir', { dir: data.homeDir })));
}
