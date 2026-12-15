// GUILD → HEROES and CHARACTERS (Issue #8, stage G2: moved from guild.js as it was): the characters and who plays
// whom in a RAID, the hero cards (radar, ranks, Lv, older versions folded), a hero's detail view, the quick bench
// and resetting the stats. guild.js adds these methods to Guild with mixin(Guild, GuildHeroes): `this` is the Guild.
// The helpers come from guild-common.js (this file never imports guild.js).
import { t } from './i18n.js';
import { api } from './api.js';
import { radarSVG, rankOf, RANK_COLORS } from './radar.js';
import { PERMS } from './permission.js';
import { icEl } from './icons.js';
import { faceCanvas, castFor } from './faces.js';
import { windowName as usageWindow, fmtWhen as usageWhen } from './usage.js';
import { mountActivity } from './guild-activity.js';
import { API, DRAWERS, NEEDS, MEDALS, RANK_ORDER, BENCH_COLOR, clone, fmtK, pct, fmtMs, rankCls, provOf, onBench, benchToggle, h, select, sec, rankBadge, typeLabel, bucketOf, levelOf, totalOf, averages, recentOf } from './guild-common.js';

export class GuildHeroes {
  // ════════════════════════════════════════════════════════════════════
  // HEROES
  // ════════════════════════════════════════════════════════════════════
  // ── CHARACTERS ───────────────────────────────────────────────────────
  renderCharacters() {
    const data = this.cache.characters || { characters: [], backends: [] };
    const ready = (data.backends || []).filter((b) => b.ready);
    const drawers = h(
      'div.gd-drawers',
      h('b', t('guild.chr.drawers')),
      (data.backends || []).map((b) =>
        h('span.gd-drawer', { class: b.ready ? 'ok' : 'off', title: b.note === 'plan' ? t('guild.chr.grokPlan') : '' }, icEl('brush'), h('span', b.label), h('small', b.ready ? t('guild.chr.ready') : t(`studio.reason.${b.reason}`))),
      ),
    );
    const mascot = this.getMascot();
    const grid = h('div.gd-chars');
    // the mascot first; the others keep the server's order (built-in ones, then your own)
    const list = [...(data.characters || [])].sort((a, b) => (b.id === mascot) - (a.id === mascot));
    for (const c of list) {
      const host = c.id === this.getHost();
      const face = c.ultimate && !c.builtIn && (!c.portrait || document.documentElement.hasAttribute('data-tavern'))
        ? h('span.gd-host-art', h('img', { src: c.ultimate, alt: c.name, loading: 'lazy' })) : this.charFace(c);
      const open = async () => {
        try {
          const r = await api('POST', `/api/characters/${encodeURIComponent(c.id)}/session`, {});
          this.close();
          this.openSession(r.session.id);
        } catch (err) {
          this.toast(err.message);
        }
      };
      grid.append(
        h(
          'div.gd-char',
          { class: c.id === mascot ? 'mascot' : null, dataset: { character: c.id } },
          face,
          h('div.gd-char-name', h('b', c.name), h('small', c.romaji || c.id)),
          h(
            'div.gd-char-tags',
            h('span.gd-badge', c.builtIn ? t('guild.chr.builtIn') : t('guild.chr.own')),
            c.fromFile && !c.drawn ? h('span.gd-badge', { title: t('guild.chr.fromFile.help') }, `📦 ${t('guild.chr.fromFile')}`) : h('span.gd-badge', t('guild.chr.drawn', { n: c.drawn, total: c.total })),
            c.id === mascot ? h('span.gd-badge.mascot', `★ ${t('guild.chr.mascot')}`) : null,
            c.ultimate || c.hostDrawn ? h('span.gd-badge', host ? t('studio.host.on') : t('studio.host.count', { n: c.ultimate ? 3 : c.hostDrawn })) : null,
          ),
          h(
            'div.gd-char-acts',
            c.builtIn ? null : h('button.chip.mini', { type: 'button', on: { click: open } }, t('guild.chr.open')),
            h('button.chip.mini', { type: 'button', disabled: !c.imported || c.id === mascot, on: { click: () => {
              this.setMascot(c.id);
              this.sound('equip');
              this.rerender();
            } } }, t('guild.chr.makeMascot')),
            c.ultimate ? h('button.chip.mini.gd-use-host', { type: 'button', disabled: host, on: { click: () => {
              this.setHost(c);
              this.sound('equip');
              this.rerender();
            } } }, host ? t('studio.host.on') : t('studio.host.use')) : null,
            h('button.chip.mini', { type: 'button', disabled: !c.share, title: c.share ? t('guild.chr.export.help') : t('guild.chr.export.notYet'), 'aria-expanded': 'false', on: { click: (e) => {
              const box = e.currentTarget.closest('.gd-char').querySelector('.gd-char-export');
              box.hidden = !box.hidden;
              e.currentTarget.setAttribute('aria-expanded', String(!box.hidden));
              this.tick();
            } } }, t('guild.chr.export')),
          ),
          c.share ? this.exportBox(c) : null,
        ),
      );
    }
    const nameIn = h('input.gd-input', { placeholder: t('guild.chr.name.ph'), maxLength: 40 });
    const romajiIn = h('input.gd-input', { placeholder: t('guild.chr.romaji.ph'), maxLength: 60 });
    const create = h('button.chip', { type: 'button', on: { click: async () => {
      if (!nameIn.value.trim()) {
        nameIn.focus();
        return;
      }
      create.disabled = true;
      try {
        const r = await api('POST', '/api/characters', { name: nameIn.value.trim(), romaji: romajiIn.value.trim() });
        delete this.cache.characters;
        this.close();
        this.openSession(r.session.id);
      } catch (err) {
        this.toast(err.message);
        create.disabled = false;
      }
    } } }, t('guild.chr.create'));
    grid.append(h('div.gd-char.new', h('b', `＋ ${t('guild.chr.new')}`), h('small', ready.length ? t('guild.chr.new.help') : t('guild.chr.new.need')), nameIn, romajiIn, create));
    grid.append(this.importCard());
    this.body.append(drawers, grid);
    this.renderCast(data.characters || []);
  }

  // the two kinds of file a character can be saved as (share.js on the server)
  exportBox(c) {
    const mb = (n) => (n >= 1024 * 1024 ? `${(n / 1048576).toFixed(n >= 10 * 1048576 ? 0 : 1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
    const link = (full) =>
      h(
        'a.chip.mini.gd-export',
        { href: `/api/characters/${encodeURIComponent(c.id)}/export${full ? '?full=1' : ''}`, download: `${c.id}${full ? '-full' : ''}.crunch-character.json`, on: { click: () => this.sound('equip') } },
        h('b', t(full ? 'guild.chr.export.full' : 'guild.chr.export.light')),
        h('small', mb(full ? c.share.full : c.share.light)),
      );
    return h('div.gd-char-export', { hidden: true }, h('small', t('guild.chr.export.which')), link(false), link(true));
  }

  // a character someone shared: one .crunch-character.json file (no drawing AI needed)
  importCard() {
    const input = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
    const btn = h('button.chip', { type: 'button', on: { click: () => input.click() } }, t('guild.chr.import.pick'));
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      btn.disabled = true;
      btn.textContent = t('guild.chr.import.busy');
      try {
        const r = await api('POST', '/api/characters/import', await file.text());
        delete this.cache.characters;
        this.cache.characters = await api('GET', '/api/characters');
        this.sound('equip');
        this.onChanged('characters', this.cache.characters);
        this.toast(t('guild.chr.import.done', { name: r.character.name }));
        this.rerender();
      } catch (err) {
        this.toast(err.message);
        btn.disabled = false;
        btn.textContent = t('guild.chr.import.pick');
      }
    });
    return h('div.gd-char.new.import', h('b', `📦 ${t('guild.chr.import')}`), h('small', t('guild.chr.import.help')), btn, input);
  }

  // one face (the first cell of a character's portrait sheet); cls picks the size
  charFace(c, cls = 'gd-char-face') {
    return faceCanvas(c, cls);
  }

  // the character a hero is drawn as: its model's, else its provider's, else the mascot
  castFor(ref) {
    return castFor(this.getCast(), this.getMascot(), ref);
  }

  // ── who plays whom (the arena heroes in a RAID) ──────────────────────
  renderCast(chars) {
    const roster = (this.cache.roster && this.cache.roster.models) || [];
    const playable = chars.filter((c) => c.hasArena);
    const mascot = chars.find((c) => c.id === this.getMascot());
    const byId = new Map(chars.map((c) => [c.id, c]));
    const cast = this.getCast() || {};
    this.body.append(sec(t('guild.cast.title'), t('guild.cast.help')));
    if (!roster.length) {
      this.body.append(h('div.gd-empty', t('guild.cast.noHeroes')));
      return;
    }
    // providers in the roster order, the ones with a ready model first
    const groups = new Map();
    for (const m of roster) {
      const key = String(m.modelRef || '').split('/')[0];
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, { key, label: m.providerLabel || key, models: [], ready: false });
      const g = groups.get(key);
      g.models.push(m);
      if (m.ready !== false) g.ready = true;
    }
    const list = [...groups.values()].sort((a, b) => Number(b.ready) - Number(a.ready));
    const pick = (key, fallbackLabel) =>
      select(
        [{ value: '', label: fallbackLabel }, ...playable.map((c) => ({ value: c.id, label: c.name }))],
        cast[key] && playable.some((c) => c.id === cast[key]) ? cast[key] : '',
        (v) => {
          this.setCast(key, v);
          this.sound('equip');
          this.rerender();
        },
        'gd-select',
        { 'aria-label': t('guild.cast.pick', { who: key }) },
      );
    const row = (key, who, sub, fallbackLabel, off, cls = '') =>
      h(
        `div.gd-cast-row${cls}`,
        { class: off ? 'off' : null },
        this.charFace(byId.get(this.castFor(key.includes('/') ? key : `${key}/`)) || mascot, 'gd-face-sm'),
        h('div.gd-cast-who', h('b', who), h('small', sub)),
        pick(key, fallbackLabel),
      );
    const wrap = h('div.gd-cast');
    const mascotName = mascot ? mascot.name : this.getMascot();
    for (const g of list) wrap.append(row(g.key, g.label, t('guild.cast.models', { n: g.models.length }), t('guild.cast.mascot', { name: mascotName }), !g.ready));
    // one model can differ from its provider
    const more = h('details.gd-cast-more', { open: Object.keys(cast).some((k) => k.includes('/')) || null }, h('summary', t('guild.cast.perModel')));
    for (const g of list) {
      for (const m of g.models) {
        const own = byId.get(cast[g.key]);
        more.append(row(m.modelRef, m.label || m.modelRef, g.label, t('guild.cast.same', { who: g.label, name: own ? own.name : mascotName }), m.ready === false, '.sub'));
      }
    }
    wrap.append(more);
    if (!playable.length) wrap.append(h('div.gd-hint', t('guild.cast.none')));
    this.body.append(wrap);
  }

  heroes() {
    const r = this.cache.roster || {};
    const models = (r.models || []).map((m) => ({ kind: 'model', key: m.modelRef, name: m.label || m.modelRef, sub: m.modelRef, provider: m.providerLabel || String(m.modelRef || '').split('/')[0], ready: m.ready !== false, reason: m.reason, harness: !!m.harness, vision: !!m.vision, efforts: m.efforts, benched: this.heroBenched(m.modelRef, m.benched), newer: m.newer || null, held: m.held || null, autoBench: !!m.autoBench && this.heroBenched(m.modelRef, m.benched), mock: !!m.mock || String(m.modelRef || '').startsWith('mock/'), stats: m.stats || {} }));
    const plist = r.profiles || (this.cache.profiles && this.cache.profiles.profiles) || [];
    const def = r.defaultWorker || (this.cache.profiles && this.cache.profiles.defaultWorker);
    // a profile is benched when the model it runs on is
    const profiles = plist.map((p) => ({ kind: 'profile', key: p.id, modelRef: p.resolvedModelRef || p.modelRef || null, name: p.name || p.id, icon: p.icon || '🗡', sub: `🤖 ${this.modelLabel(p.modelRef)}`, isDefault: p.id === def, permission: p.permission, ready: p.ready !== false, reason: p.reason, benched: this.heroBenched(p.resolvedModelRef || p.modelRef, p.benched), stats: p.stats || {} }));
    return { models, profiles };
  }

  sortHeroes(list) {
    const by = this.ui.sort;
    const tp = this.ui.sortType;
    const rate = (x) => {
      const b = bucketOf(x.stats.byType && x.stats.byType[tp]);
      return b.n ? b.rate : -1;
    };
    const nOf = (x) => ((x.stats.byType && x.stats.byType[tp]) || {}).n || 0;
    const totalRate = (x) => {
      const tt = totalOf(x.stats);
      return tt.n ? rankOf(tt.n, tt.ok).rate : -1;
    };
    return [...list].sort((a, b) => {
      // the mock (canned answers, for trying the app) is always last
      if (!!a.mock !== !!b.mock) return a.mock ? 1 : -1;
      if (a.ready !== b.ready) return a.ready ? -1 : 1;
      if (by === 'name') return a.name.localeCompare(b.name);
      if (by === 'type') return rate(b) - rate(a) || nOf(b) - nOf(a) || levelOf(b.stats) - levelOf(a.stats) || a.name.localeCompare(b.name);
      return levelOf(b.stats) - levelOf(a.stats) || totalRate(b) - totalRate(a) || a.name.localeCompare(b.name);
    });
  }

  stopActivity() {
    this.activity?.stop();
    this.activity = null;
  }

  openHero(hero, fromWork = false) {
    this.ui.detail = {
      kind: hero.kind, key: hero.key, fromWork, top: this.body.scrollTop,
      workTop: this.body.querySelector('.gd-work-list')?.scrollTop || 0,
    };
    this.sound('equip');
    this.rerender();
    this.body.scrollTop = 0;
    this.body.querySelector('.gd-back')?.focus({ preventScroll: true });
  }

  backToHeroes() {
    const prev = this.ui.detail;
    this.ui.detail = null;
    this.rerender();
    const work = this.body.querySelector('.gd-work-list');
    if (work) work.scrollTop = prev.workTop;
    this.body.scrollTop = prev.top;
    const target = prev.fromWork
      ? [...this.body.querySelectorAll('button.gd-work-row')].find((e) => e.dataset.model === prev.key)
      : [...this.body.querySelectorAll('.gd-hero')].find((e) => e.dataset.hk === `${prev.kind}:${prev.key}`);
    target?.focus({ preventScroll: true });
  }

  renderHeroes() {
    const all = this.heroes();
    if (this.ui.detail) {
      const pool = this.ui.detail.kind === 'model' ? all.models : all.profiles;
      const hero = pool.find((x) => x.key === this.ui.detail.key);
      if (hero) return this.renderHeroDetail(hero);
      this.ui.detail = null;
    }
    if (!this.demo && this.getSessionHub) {
      this.activity = mountActivity({ getHub: this.getSessionHub, models: all.models, open: (hero) => this.openHero(hero, true) });
      this.body.append(this.activity.root);
    }
    const types = this.types();
    if (this.ui.sort === 'type' && !types.some((x) => x.id === this.ui.sortType)) this.ui.sortType = types[0] ? types[0].id : null;
    const typeSel = select(
      types.map((x) => ({ value: x.id, label: `${x.icon} ${typeLabel(x)}` })),
      this.ui.sortType || (types[0] && types[0].id),
      (v) => {
        this.ui.sort = 'type';
        this.ui.sortType = v;
        this.tick();
        this.rerender();
      },
      'gd-select',
      { 'aria-label': t('guild.heroes.sortType') },
    );
    typeSel.classList.toggle('on', this.ui.sort === 'type');
    const sortSeg = this.seg(
      [
        { value: 'level', label: t('guild.heroes.sortLevel') },
        { value: 'name', label: t('guild.heroes.sortName') },
        { value: 'type', label: t('guild.heroes.sortType') },
      ],
      this.ui.sort,
      (v) => {
        this.ui.sort = v;
        if (v === 'type' && !this.ui.sortType) this.ui.sortType = types[0] && types[0].id;
        this.rerender();
      },
    );
    this.body.append(h('div.gd-toolbar', h('b.gd-raid-label', t('guild.work.raid')), h('span.gd-tlabel', t('guild.heroes.sort')), sortSeg, typeSel, h('span.gd-spacer'), h('span.gd-count', t('guild.heroes.count', { models: all.models.length, profiles: all.profiles.length }))));

    if (!all.models.length && !all.profiles.length) this.body.append(h('div.gd-empty', t('guild.heroes.empty')));
    this.oldGroups = this.foldGroups(all.models);
    const section = (title, help, list, fold) => {
      if (!list.length) return;
      this.body.append(sec(title, help));
      const grid = h('div.gd-grid');
      const sorted = this.sortHeroes(fold ? list.filter((x) => !this.isFolded(x)) : list);
      let medal = 0;
      sorted.forEach((hero, i) => {
        const b = this.ui.sort === 'type' && hero.ready ? bucketOf(hero.stats.byType && hero.stats.byType[this.ui.sortType]) : null;
        const m = b && b.n && medal < 3 ? MEDALS[medal++] : null;
        grid.append(this.heroCard(hero, types, m, i));
        if (fold && this.ui.openOld.has(hero.key)) (this.oldGroups.get(hero.key) || []).forEach((o, j) => grid.append(this.heroCard(o, types, null, j, { old: hero })));
      });
      this.body.append(grid);
    };
    section(t('guild.heroes.profiles'), t('guild.heroes.profilesHelp'), all.profiles, false);
    section(t('guild.heroes.models'), t('guild.heroes.modelsHelp'), all.models, true);

    // footer: what the letters mean + reset everything
    const legend = h('div.gd-legend', RANK_ORDER.map((r) => h('span', rankBadge(r, 'sm'), h('small', t(`guild.rank.${rankCls(r)}`)))));
    const resetAll = this.armButton(`⟲ ${t('guild.heroes.resetAll')}`, t('guild.heroes.resetAllConfirm'), () => this.resetStats(null), { title: t('guild.heroes.resetAllHelp') });
    this.foot.replaceChildren(legend, h('span.gd-spacer'), h('span.gd-hint', t('guild.heroes.hint')), resetAll);
  }

  // older versions under their newest card: Map(newest ref → [older heroes, in the grid's order])
  foldGroups(models) {
    const present = new Set(models.map((x) => x.key));
    const groups = new Map();
    for (const x of this.sortHeroes(models)) {
      if (!x.newer || !present.has(x.newer.ref)) continue;
      if (!groups.has(x.newer.ref)) groups.set(x.newer.ref, []);
      groups.get(x.newer.ref).push(x);
    }
    return groups;
  }

  isFolded(hero) {
    return !!(hero.kind === 'model' && hero.newer && this.oldGroups && this.oldGroups.has(hero.newer.ref));
  }

  // show / hide one model's older versions, in place: the newest card is rebuilt (its button) and the older
  // cards are put right after it or taken out; nothing else moves
  toggleOld(key) {
    const open = !this.ui.openOld.has(key);
    if (open) this.ui.openOld.add(key);
    else this.ui.openOld.delete(key);
    this.sound(open ? 'equip' : 'tick');
    const all = this.heroes();
    this.oldGroups = this.foldGroups(all.models);
    const card = [...this.body.querySelectorAll('.gd-hero[data-hk]')].find((el) => el.dataset.hk === `model:${key}` && !el.classList.contains('old'));
    const hero = all.models.find((x) => x.key === key);
    if (!card || !hero) return this.rerender();
    for (const el of [...this.body.querySelectorAll('.gd-hero.old')]) if (el.dataset.of === key) el.remove();
    const types = this.types();
    const fresh = this.heroCard(hero, types, card.dataset.medal || null, Number(card.dataset.i) || 0);
    fresh.classList.add('static');
    card.replaceWith(fresh);
    if (open) {
      let at = fresh;
      (this.oldGroups.get(key) || []).forEach((o, j) => {
        const c = this.heroCard(o, types, null, j, { old: hero });
        at.after(c);
        at = c;
      });
    }
    const btn = fresh.querySelector('.gd-oldbtn');
    if (btn) btn.focus({ preventScroll: true });
  }

  heroCard(hero, types, medal, index, { old = null } = {}) {
    const st = hero.stats || {};
    const total = totalOf(st);
    const overall = bucketOf(total);
    const rc = RANK_COLORS[overall.rank];
    const focus = this.ui.sort === 'type' && this.ui.sortType ? this.typeOf(this.ui.sortType) : null;
    const open = () => this.openHero(hero);
    const card = h('div.gd-hero', {
      class: `rk-${rankCls(overall.rank)}${hero.ready ? '' : ' off'}${hero.kind === 'profile' ? ' prof' : ''}${hero.benched ? ' benched' : ''}${old ? ' old' : ''}`,
      role: 'button',
      tabIndex: 0,
      dataset: { hk: `${hero.kind}:${hero.key}`, medal: medal || '', i: String(index), ...(old ? { of: old.key } : {}) },
      style: { '--rc': rc, '--i': index },
      title: t('guild.heroes.open'),
      on: {
        click: open,
        keydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open();
          }
        },
      },
    });
    const badges = h('div.gd-badges', { class: hero.kind === 'model' ? 'has-bench' : null });
    const chars = (this.cache.characters && this.cache.characters.characters) || [];
    const playsAs = chars.find((c) => c.id === this.castFor(hero.kind === 'model' ? hero.key : hero.modelRef));
    if (playsAs) badges.append(h('span.gd-badge.face', { title: t('guild.cast.playsAs', { name: playsAs.name }) }, this.charFace(playsAs, 'gd-face-xs')));
    if (hero.benched) badges.append(h('span.gd-badge.bench', { title: t(hero.kind === 'model' ? 'guild.bench.badgeHelp' : 'guild.bench.badgeProfHelp') }, `🪑 ${t('guild.bench.badge')}`));
    if (hero.kind === 'model') {
      badges.append(h('span.gd-badge', { class: hero.harness ? 'hx' : 'api', title: t(hero.harness ? 'guild.badge.harnessHelp' : 'guild.badge.apiHelp') }, hero.harness ? `⛓ ${hero.provider}` : `⚡ ${hero.provider}`));
      if (hero.vision) badges.append(h('span.gd-badge.ico', { title: t('guild.badge.vision') }, '🖼'));
      if (DRAWERS.has(String(hero.key || '').split('/')[0])) badges.append(h('span.gd-badge.ico.draws', { title: t('guild.badge.draws') }, icEl('brush')));
      if (hero.efforts && hero.efforts.length) badges.append(h('span.gd-badge.ico', { title: t('guild.badge.efforts', { list: hero.efforts.join(' / ') }) }, '◎'));
      badges.append(this.benchButton(hero));
    } else {
      badges.append(h('span.gd-badge.prof', t('guild.badge.profile')));
      if (hero.isDefault) badges.append(h('span.gd-badge.star', { title: t('guild.prof.defaultHelp') }, `★ ${t('guild.badge.default')}`));
      const perm = PERMS.find((p) => p.id === hero.permission);
      if (perm) badges.append(h('span.gd-badge.ico', { title: t('guild.badge.perm', { mode: perm.label }) }, perm.icon));
    }
    if (old) card.append(h('div.gd-oldof', `↳ ${t('guild.old.of', { name: old.name })}`));
    card.append(
      h(
        'div.gd-hero-top',
        rankBadge(overall.rank, 'md', t('guild.heroes.overall', { rank: overall.rank })),
        h('div.gd-hero-name', h('b', hero.icon ? `${hero.icon} ${hero.name}` : hero.name), h('small', hero.sub)),
        h('div.gd-lv', { title: t('guild.heroes.lvHelp') }, h('small', t('guild.lv')), h('b', String(levelOf(st)))),
      ),
      badges,
    );
    const values = {};
    for (const tp of types) {
      const b = bucketOf(st.byType && st.byType[tp.id]);
      values[tp.id] = b.n ? b.rate : null;
    }
    const radar = h('div.gd-radar', radarSVG({ axes: types.map((tp) => ({ id: tp.id, label: typeLabel(tp), icon: tp.icon })), values, size: 112, color: rc }));
    if (focus) {
      const fb = bucketOf(st.byType && st.byType[focus.id]);
      radar.append(h('div.gd-focus', { style: { '--rk': RANK_COLORS[fb.rank] }, title: typeLabel(focus) }, h('i', focus.icon), rankBadge(fb.rank, 'lg'), h('small', fb.n ? pct(fb.rate) : t('guild.untried'))));
    }
    if (medal) radar.append(h('span.gd-medal', medal));
    card.append(radar);
    const trs = h('div.gd-trs');
    for (const tp of types) {
      const b = bucketOf(st.byType && st.byType[tp.id]);
      trs.append(
        h(
          'span.gd-tr',
          { class: focus && focus.id === tp.id ? 'on' : null, style: { '--rk': RANK_COLORS[b.rank] }, title: `${typeLabel(tp)} · ${b.n ? `${b.rank} · ${pct(b.rate)} · ${b.ok}/${b.n}` : t('guild.untried')}` },
          h('i', tp.icon),
          h('b', b.rank),
          h('small', b.n ? String(b.n) : ''),
        ),
      );
    }
    card.append(trs);
    const avg = averages(st);
    card.append(h('div.gd-hero-foot', h('span', { title: t('guild.heroes.winsHelp') }, `✓ ${total.ok}/${total.n}`), h('span', { title: t('guild.heroes.timeHelp') }, `⏱ ${fmtMs(avg.ms)}`), h('span', { title: t('guild.heroes.tokHelp') }, `◈ ${fmtK(avg.tok)}`)));
    if (!hero.ready) card.append(h('div.gd-notready', `⛔ ${hero.reason || t('guild.heroes.notReady')}`));
    if (hero.held) card.append(h('div.gd-held', `⏳ ${t('guild.held', { when: usageWhen(hero.held.until), win: usageWindow({ minutes: hero.held.minutes, scope: hero.held.scope, label: '' }), name: hero.held.label })}`));
    if (hero.autoBench && (hero.newer || hero.mock)) card.append(h('div.gd-autobench', `🪑 ${hero.mock ? t('guild.bench.autoMock') : t('guild.bench.auto', { name: hero.newer.label })}`));
    const olds = !old && hero.kind === 'model' && this.oldGroups ? this.oldGroups.get(hero.key) : null;
    if (olds && olds.length) {
      const open = this.ui.openOld.has(hero.key);
      const outside = olds.filter((o) => !o.benched).length;
      card.append(
        h(
          'button.gd-oldbtn',
          {
            type: 'button',
            class: open ? 'on' : null,
            'aria-expanded': open ? 'true' : 'false',
            title: t('guild.old.help', { names: olds.map((o) => o.name).join(' · ') }),
            on: {
              click: (e) => {
                e.stopPropagation();
                this.toggleOld(hero.key);
              },
              keydown: (e) => e.stopPropagation(),
            },
          },
          open ? `− ${t('guild.old.hide')}` : `＋ ${t('guild.old.show', { n: olds.length })}${outside ? t('guild.old.outside', { n: outside }) : ''}`,
        ),
      );
    }
    return card;
  }

  renderHeroDetail(hero) {
    const types = this.types();
    const st = hero.stats || {};
    const total = totalOf(st);
    const overall = bucketOf(total);
    const rc = RANK_COLORS[overall.rank];
    const avg = averages(st);
    const back = () => {
      this.tick();
      this.backToHeroes();
    };
    const stat = (label, value, cls = '') => h(`div.gd-dstat${cls ? `.${cls}` : ''}`, h('small', label), h('b', value));
    const wrap = h('div.gd-detail', { style: { '--rc': rc } });
    wrap.append(h('div.gd-dbar', h('button.chip.gd-back', { type: 'button', on: { click: back } }, `← ${t('guild.heroes.back')}`), h('span.gd-hint', t('guild.heroes.backHint'))));
    if (hero.kind === 'model' && !this.demo && this.getSessionHub) {
      this.activity = mountActivity({ getHub: this.getSessionHub, detail: hero });
      wrap.append(this.activity.root);
    }
    wrap.append(
      h('b.gd-raid-label', t('guild.work.raid')),
      h(
        'div.gd-dhead',
        rankBadge(overall.rank, 'xl', t('guild.heroes.overall', { rank: overall.rank })),
        h('div.gd-dname', h('b', hero.icon ? `${hero.icon} ${hero.name}` : hero.name), h('small', hero.kind === 'model' ? `${hero.provider} · ${hero.key}` : `${hero.sub} · ${hero.key}`), hero.ready ? null : h('em.gd-dnr', `⛔ ${hero.reason || t('guild.heroes.notReady')}`), hero.benched ? h('em.gd-dbench', `🪑 ${t('guild.bench.badge')} · ${hero.autoBench && hero.mock ? t('guild.bench.autoMock') : hero.autoBench && hero.newer ? t('guild.bench.auto', { name: hero.newer.label }) : t(hero.kind === 'model' ? 'guild.bench.badgeHelp' : 'guild.bench.badgeProfHelp')}`) : null, hero.newer ? h('em.gd-dnewer', t('guild.heroes.newer', { name: hero.newer.label })) : null),
        h('div.gd-dstats', stat(t('guild.lv'), String(levelOf(st)), 'lv'), stat(t('guild.heroes.wins'), `${total.ok}/${total.n}`), stat(t('guild.heroes.rate'), pct(overall.rate)), stat(t('guild.heroes.avgTime'), fmtMs(avg.ms)), stat(t('guild.heroes.avgTok'), fmtK(avg.tok))),
      ),
    );
    const values = {};
    for (const tp of types) {
      const b = bucketOf(st.byType && st.byType[tp.id]);
      values[tp.id] = b.n ? b.rate : null;
    }
    const radar = h('div.gd-dradar', radarSVG({ axes: types.map((tp) => ({ id: tp.id, label: typeLabel(tp), icon: tp.icon })), values, size: 230, color: rc }), h('small', t('guild.heroes.radarHelp')));
    const table = h('table.gd-table', h('thead', h('tr', ['type', 'rank', 'rate', 'wins', 'time', 'tokens'].map((k) => h('th', { class: k === 'wins' || k === 'time' || k === 'tokens' ? 'num' : null }, t(`guild.col.${k}`))))));
    const tb = h('tbody');
    types.forEach((tp, i) => {
      const b = bucketOf(st.byType && st.byType[tp.id]);
      tb.append(
        h(
          'tr',
          { class: b.n ? null : 'untried' },
          h('td', h('span.gd-tname', { style: { '--c': tp.color || '#8f84b8' } }, h('i', tp.icon), typeLabel(tp))),
          h('td', rankBadge(b.rank, 'sm')),
          h('td', h('div.gd-meter', { style: { '--v': b.rate || 0, '--rk': RANK_COLORS[b.rank], '--i': i } }, h('i'), h('span', b.n ? pct(b.rate) : t('guild.untried')))),
          h('td.num', { title: b.excused ? t('guild.heroes.excused', { n: b.excused }) : null }, b.n ? `${b.ok}/${b.n}${b.excused ? ' ⚑' : ''}` : '—'),
          h('td.num', fmtMs(b.avgMs)),
          h('td.num', fmtK(b.avgTok)),
        ),
      );
    });
    table.append(tb);
    wrap.append(h('div.gd-dmain', radar, h('div.gd-dside', table)));

    // the last results row (from the roster; else from GET /stats)
    const pips = h('div.gd-pips');
    const fill = (list) => {
      pips.replaceChildren();
      if (!list || !list.length) return pips.append(h('span.gd-dim', t('guild.heroes.noRecent')));
      list.forEach((r, i) => {
        const tp = this.typeOf(r.type);
        const score = r.score == null ? '' : ` · ${t('guild.heroes.score', { n: Math.round(r.score <= 1 ? r.score * 100 : r.score) })}`;
        const when = r.t ? ` · ${new Date(r.t).toLocaleString()}` : '';
        pips.append(h('span.gd-pip', { class: r.excused ? 'ex' : r.ok ? 'ok' : 'bad', style: { '--i': i }, title: `${typeLabel(tp)} · ${r.excused ? t('guild.heroes.pipExcused') : r.ok ? t('guild.heroes.pipOk') : t('guild.heroes.pipFail')}${score}${when}` }, h('i', tp.icon), h('b', r.excused ? '⚑' : r.ok ? '✓' : '✗')));
      });
    };
    const local = recentOf(st);
    if (local || this.demo || 'stats' in this.cache) fill(local || this.statsRecent(hero));
    else {
      pips.append(h('span.gd-dim', t('guild.loading')));
      this.need({ opt: ['stats'] }).then(() => {
        if (pips.isConnected) fill(this.statsRecent(hero));
      });
    }
    wrap.append(h('div.gd-recent', h('b', t('guild.heroes.recent')), pips));
    this.body.append(wrap);

    const acts = [];
    if (hero.kind === 'model') {
      acts.push(this.benchButton(hero, true));
      acts.push(this.armButton(`⟲ ${t('guild.heroes.reset')}`, t('guild.heroes.resetConfirm', { name: hero.name }), () => this.resetStats(hero), { cls: 'chip.danger', title: t('guild.heroes.resetHelp') }));
    } else {
      acts.push(
        h(
          'button.chip',
          {
            type: 'button',
            on: {
              click: () => {
                const list = this.drafts.profiles ? this.drafts.profiles.value.profiles : this.savedProfiles();
                const i = list.findIndex((p) => p.id === hero.key);
                if (i >= 0) this.ui.profIdx = i;
                this.ui.detail = null;
                this.switchTab('profiles');
              },
            },
          },
          `✎ ${t('guild.heroes.editProfile')}`,
        ),
      );
    }
    this.foot.replaceChildren(...[h('button.chip', { type: 'button', on: { click: back } }, `← ${t('guild.heroes.back')}`), h('span.gd-spacer'), hero.kind === 'profile' ? h('span.gd-hint', t('guild.heroes.profileResetNote')) : null, ...acts].filter(Boolean));
  }

  // 🪑 on a model card (or a big one in the detail view): benches or brings back that model at once
  benchButton(hero, big = false) {
    const bench = this.savedBench() || [];
    const viaProvider = hero.benched && bench.includes(`${provOf(hero.key)}/*`) && !bench.includes(hero.key);
    const title = !hero.benched ? t('guild.bench.bench') : viaProvider ? t('guild.bench.unbenchOne') : t('guild.bench.unbench');
    return h(
      big ? 'button.chip.gd-bench-big' : 'button.gd-bench-btn',
      {
        type: 'button',
        class: hero.benched ? 'on' : null,
        title,
        'aria-label': title,
        'aria-pressed': hero.benched ? 'true' : 'false',
        on: {
          click: (e) => {
            e.stopPropagation();
            this.quickBench(hero);
          },
          // Enter / Space press this button, not the card under it (Esc still closes the guild)
          keydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
          },
        },
      },
      big ? `🪑 ${hero.benched ? t('guild.bench.unbenchShort') : t('guild.bench.benchShort')}` : '🪑',
    );
  }

  // the quick bench: the card changes at once, in place (no re-deal, no re-sort), and the save follows behind,
  // one PUT at a time in the order of the presses (PUT {bench} merges into the saved policy)
  async quickBench(hero) {
    if (!this.savedBench()) {
      try {
        await this.need({ req: ['policy'] });
      } catch {
        /* the roster's own bench is used */
      }
    }
    const siblings = this.models().filter((m) => provOf(m.modelRef) === provOf(hero.key)).map((m) => m.modelRef);
    const next = benchToggle(this.savedBench() || [], hero.key, siblings);
    this.setBenchLocal(next);
    const on = onBench(next, hero.key);
    if (!on && this.cache.roster && Array.isArray(this.cache.roster.models)) for (const m of this.cache.roster.models) if (m.modelRef === hero.key) m.autoBench = false;
    this.sound(on ? 'deny' : 'equip');
    this.toast(t(on ? 'guild.bench.onDone' : 'guild.bench.offDone', { name: hero.name }), on ? BENCH_COLOR : '#4fffb0');
    this.refreshHeroesInPlace();
    this.benchChain = (this.benchChain || Promise.resolve()).then(async () => {
      try {
        const r = await this.put(`${API}/policy`, { bench: next });
        // the newest press wins: a later toggle already changed the local bench, so only the rest is taken
        this.cache.policy = r && r.rules ? { ...r, bench: this.savedBench() || r.bench } : this.cache.policy;
        this.onChanged('policy', this.cache.policy);
      } catch (err) {
        this.sound('deny');
        this.toast(t('guild.bench.failed', { error: err.message }), '#ff4f5e');
        // back to what the server has
        delete this.cache.policy;
        try {
          await this.need({ req: ['policy'] });
        } catch {
          /* shown as it was */
        }
        this.refreshHeroesInPlace();
      }
    });
  }

  // the bench in memory (and in an open POLICY draft, not counted as a change there)
  setBenchLocal(bench) {
    this.cache.policy = { ...(this.cache.policy || {}), bench };
    const d = this.drafts.policy;
    if (d) {
      d.value.bench = clone(bench);
      const base = JSON.parse(d.base);
      base.bench = clone(bench);
      d.base = JSON.stringify(base);
    }
  }

  // every hero card rebuilt where it is, without the deal-in animation and without sorting again (a bench
  // change must not shuffle or replay the grid); the detail view is drawn again, its animations off
  refreshHeroesInPlace() {
    if (!this.isOpen || this.tab !== 'heroes') return;
    if (this.ui.detail) {
      this.rerender();
      for (const e of this.body.querySelectorAll('.gd-detail, .gd-meter i, .gd-pip')) e.style.animation = 'none';
      return;
    }
    const all = this.heroes();
    const types = this.types();
    this.oldGroups = this.foldGroups(all.models);
    const byKey = new Map([...all.models, ...all.profiles].map((x) => [`${x.kind}:${x.key}`, x]));
    for (const el of this.body.querySelectorAll('.gd-hero[data-hk]')) {
      const hero = byKey.get(el.dataset.hk);
      if (!hero) continue;
      const old = el.dataset.of ? byKey.get(`model:${el.dataset.of}`) || null : null;
      const fresh = this.heroCard(hero, types, el.dataset.medal || null, Number(el.dataset.i) || 0, { old });
      fresh.classList.add('static');
      el.replaceWith(fresh);
    }
  }

  statsRecent(hero) {
    const s = this.cache.stats;
    if (!s) return null;
    const group = hero.kind === 'model' ? s.models : s.profiles;
    return recentOf(group && group[hero.key]);
  }

  async resetStats(hero) {
    try {
      await this.put(`${API}/stats${hero ? `?modelRef=${encodeURIComponent(hero.key)}` : ''}`, undefined, 'DELETE');
      if (this.demo) {
        const r = this.cache.roster;
        const empty = () => ({ level: 0, total: { n: 0, ok: 0 }, byType: {} });
        for (const m of r.models) if (!hero || m.modelRef === hero.key) m.stats = empty();
        if (!hero) for (const p of r.profiles) p.stats = empty();
      } else {
        delete this.cache.roster;
        delete this.cache.stats;
        await this.need(NEEDS.heroes);
      }
      this.sound('deny');
      this.toast(hero ? t('guild.heroes.resetDone', { name: hero.name }) : t('guild.heroes.resetAllDone'), '#4fffb0');
      this.onChanged('stats', { modelRef: hero ? hero.key : null });
      if (this.isOpen && this.tab === 'heroes') this.rerender();
    } catch (err) {
      this.toast(t('guild.heroes.resetFailed', { error: err.message }), '#ff4f5e');
    }
  }
}
