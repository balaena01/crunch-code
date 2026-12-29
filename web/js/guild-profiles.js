// GUILD → PROFILES and POLICY (Issue #8, stage G3: moved from guild.js as it was): the named workers (model, effort,
// permission ceiling, the types they are good at, their own equipment, role prompt, the default ★), and who gets
// which task type (strategy, preferred heroes, exploration, the bench). guild.js adds these methods to Guild with
// mixin(Guild, GuildProfiles): `this` is the Guild. The helpers come from guild-common.js (never guild.js).
import { t } from './i18n.js';
import { PERMS } from './permission.js';
import { equipGlyph } from './icons.js';
import { API, PROFILE_ID, STRATS, BENCH_REF, BENCH_MAX, BENCH_COLOR, clone, pct, provOf, onBench, benchToggle, benchProvider, h, select, sec, row, iconPicker, field, typeLabel } from './guild-common.js';

export class GuildProfiles {
  // ════════════════════════════════════════════════════════════════════
  // PROFILES
  // ════════════════════════════════════════════════════════════════════
  checkProfiles(v) {
    const errs = [];
    const seen = new Set();
    if (!v.profiles.length) errs.push(t('guild.prof.err.none'));
    if (v.profiles.length > 24) errs.push(t('guild.prof.err.many'));
    v.profiles.forEach((p, i) => {
      const name = p.name || p.id || `#${i + 1}`;
      if (!PROFILE_ID.test(p.id || '')) errs.push(t('guild.prof.err.id', { name }));
      else if (seen.has(p.id)) errs.push(t('guild.prof.err.idTaken', { id: p.id }));
      seen.add(p.id);
      if (!String(p.name || '').trim()) errs.push(t('guild.prof.err.name', { id: p.id || `#${i + 1}` }));
    });
    if (v.profiles.length && !v.profiles.some((p) => p.id === v.defaultWorker)) errs.push(t('guild.prof.err.default'));
    return errs;
  }

  renderProfiles() {
    const src = this.cache.profiles || {};
    const norm = (p) => ({ id: '', name: '', icon: '🗡', modelRef: null, effort: null, permission: 'inherit', rolePrompt: '', goodAt: [], maxSteps: null, timeoutMs: null, tools: true, equipments: [], ...p });
    const d = this.draft('profiles', () => ({ defaultWorker: src.defaultWorker || 'default', profiles: (src.profiles || []).map(norm) }));
    const v = d.value;
    if (this.ui.profIdx >= v.profiles.length) this.ui.profIdx = Math.max(0, v.profiles.length - 1);
    const touch = () => this.touch('profiles');

    const list = h('div.gd-list', { 'data-keep-scroll': 'prof' });
    const items = [];
    v.profiles.forEach((p, i) => {
      const item = h(
        'button.gd-li',
        {
          type: 'button',
          class: i === this.ui.profIdx ? 'on' : null,
          on: {
            click: () => {
              this.ui.profIdx = i;
              this.tick();
              this.rerender();
            },
          },
        },
        h('span.gd-li-ico', p.icon || '🗡'),
        h('span.gd-li-text', h('b', p.name || p.id), h('small', this.modelLabel(p.modelRef))),
        p.id === v.defaultWorker ? h('span.gd-li-star', { title: t('guild.prof.default') }, '★') : null,
      );
      items[i] = item;
      list.append(item);
    });
    list.append(h('button.gd-add', { type: 'button', disabled: v.profiles.length >= 24, on: { click: () => this.addProfile() } }, `+ ${t('guild.prof.add')}`));

    const ed = h('div.gd-editor');
    const p = v.profiles[this.ui.profIdx];
    if (!p) ed.append(h('div.gd-empty', t('guild.prof.none')));
    else {
      const item = items[this.ui.profIdx];
      const isNew = this.newProfiles.has(p);
      const isDefault = p.id === v.defaultWorker;
      const icoBig = h('span.gd-ed-ico', p.icon || '🗡');
      const titleOut = h('b', p.name || p.id);
      const idOut = h('code', p.id);
      const del = this.armButton(
        `🗑 ${t('guild.delete')}`,
        t('guild.deleteConfirm'),
        () => {
          v.profiles.splice(this.ui.profIdx, 1);
          this.ui.profIdx = Math.max(0, this.ui.profIdx - 1);
          touch();
          this.rerender();
        },
        { disabled: isDefault, title: isDefault ? t('guild.prof.cantDeleteDefault') : null },
      );
      ed.append(
        h(
          'div.gd-ed-head',
          icoBig,
          h('div.gd-ed-title', titleOut, idOut),
          isDefault
            ? h('span.gd-star-badge', { title: t('guild.prof.defaultHelp') }, `★ ${t('guild.prof.default')}`)
            : h(
                'button.chip.gd-mkdef',
                {
                  type: 'button',
                  title: t('guild.prof.defaultHelp'),
                  on: {
                    click: () => {
                      v.defaultWorker = p.id;
                      touch();
                      this.sound('equip');
                      this.rerender();
                    },
                  },
                },
                `☆ ${t('guild.prof.makeDefault')}`,
              ),
          del,
        ),
      );
      const form = h('div.gd-form');
      form.append(
        field(
          t('guild.prof.name'),
          this.input(
            p.name,
            (val) => {
              p.name = val;
              titleOut.textContent = item.querySelector('b').textContent = val || p.id;
              touch();
            },
            { fid: 'p.name', placeholder: t('guild.prof.namePh'), maxLength: 40 },
          ),
        ),
      );
      if (isNew) {
        form.append(
          field(
            t('guild.prof.id'),
            this.input(
              p.id,
              (val) => {
                const old = p.id;
                p.id = val.trim();
                if (v.defaultWorker === old) v.defaultWorker = p.id;
                idOut.textContent = p.id;
                touch();
              },
              { fid: 'p.id', mono: true, maxLength: 32 },
            ),
            t('guild.prof.idHelp'),
          ),
        );
      } else form.append(field(t('guild.prof.id'), h('code.gd-idfixed', p.id), t('guild.prof.idLocked')));
      const picks = iconPicker(
        p.icon,
        (code) => {
          p.icon = code;
          icoBig.textContent = item.querySelector('.gd-li-ico').textContent = p.icon;
          touch();
        },
        t('guild.prof.icon'),
        () => this.tick(),
      );
      form.append(field(t('guild.prof.icon'), picks, null, true));

      // model (grouped by provider; models that aren't ready can't be picked)
      const models = this.models();
      const groups = [];
      for (const m of models) {
        const g = m.providerLabel || String(m.modelRef).split('/')[0];
        let grp = groups.find((x) => x.group === g);
        if (!grp) groups.push((grp = { group: g, items: [] }));
        grp.items.push({ value: m.modelRef, label: m.ready === false ? `${m.label} — ${m.reason || t('guild.heroes.notReady')}` : m.label, disabled: m.ready === false && m.modelRef !== p.modelRef });
      }
      const opts = [{ value: '', label: `↺ ${t('guild.sessionModel')}` }, ...groups];
      if (p.modelRef && !models.some((m) => m.modelRef === p.modelRef)) opts.push({ value: p.modelRef, label: t('guild.prof.unknownModel', { ref: p.modelRef }) });
      form.append(
        field(
          t('guild.prof.model'),
          select(opts, p.modelRef || '', (val) => {
            p.modelRef = val || null;
            const m = models.find((x) => x.modelRef === p.modelRef);
            if (!m || !(m.efforts || []).includes(p.effort)) p.effort = null;
            touch();
            this.rerender();
          }),
          models.length ? t('guild.prof.modelHelp') : t('guild.prof.noRoster'),
        ),
      );
      const m = models.find((x) => x.modelRef === p.modelRef);
      const efforts = (m && m.efforts) || [];
      form.append(
        field(
          t('guild.prof.effort'),
          select(
            [{ value: '', label: t('guild.default') }, ...efforts.map((e) => ({ value: e, label: `◎ ${e}` }))],
            p.effort || '',
            (val) => {
              p.effort = val || null;
              touch();
            },
            'gd-select',
            { disabled: !efforts.length },
          ),
          efforts.length ? t('guild.prof.effortHelp') : p.modelRef ? t('guild.prof.noEffort') : t('guild.prof.effortPickModel'),
        ),
      );
      const perms = [{ value: 'inherit', label: `↺ ${t('guild.perm.inherit')}`, title: t('guild.perm.inheritHelp') }, ...PERMS.filter((x) => x.id !== 'full').map((x) => ({ value: x.id, label: `${x.icon} ${x.label}`, title: x.help }))];
      form.append(
        field(
          t('guild.prof.perm'),
          this.seg(perms, p.permission || 'inherit', (val) => {
            p.permission = val;
            touch();
          }),
          t('guild.prof.permHelp'),
          true,
        ),
      );
      const chips = h('div.gd-chips');
      for (const tp of this.types()) {
        const on = (p.goodAt || []).includes(tp.id);
        const c = h('button.gd-chipt', { type: 'button', class: on ? 'on' : null, style: { '--c': tp.color || '#a37bff' }, 'aria-pressed': on ? 'true' : 'false' }, h('i', tp.icon), typeLabel(tp));
        c.addEventListener('click', () => {
          const cur = (p.goodAt || []).slice();
          const i = cur.indexOf(tp.id);
          if (i >= 0) cur.splice(i, 1);
          else cur.push(tp.id);
          p.goodAt = cur;
          c.classList.toggle('on', i < 0);
          c.setAttribute('aria-pressed', i < 0 ? 'true' : 'false');
          this.tick();
          touch();
        });
        chips.append(c);
      }
      form.append(field(t('guild.prof.goodAt'), chips, t('guild.prof.goodAtHelp'), true));
      // its own equipment: a worker with this profile wears these instead of the session's
      const kit = this.equipStore ? this.equipStore.list : [];
      if (kit.length) {
        const eq = h('div.gd-chips');
        for (const e of kit) {
          const on = (p.equipments || []).includes(e.id);
          const c = h('button.gd-chipt', { type: 'button', class: on ? 'on' : null, style: { '--c': e.color || '#ff8c32' }, 'aria-pressed': on ? 'true' : 'false', title: t('guild.eq.weight', { w: e.weight }) }, h('i', equipGlyph(e.icon)), e.name);
          c.addEventListener('click', () => {
            const cur = (p.equipments || []).slice();
            const i = cur.indexOf(e.id);
            if (i >= 0) cur.splice(i, 1);
            else cur.push(e.id);
            p.equipments = cur;
            c.classList.toggle('on', i < 0);
            c.setAttribute('aria-pressed', i < 0 ? 'true' : 'false');
            this.tick();
            touch();
          });
          eq.append(c);
        }
        form.append(field(t('guild.prof.equip'), eq, t('guild.prof.equipHelp'), true));
      }
      form.append(
        h(
          'div.gd-form3',
          field(
            t('guild.prof.maxSteps'),
            this.stepper(p.maxSteps, { min: 1, max: 1000, allowEmpty: true, start: 20, placeholder: t('guild.default'), fid: 'p.steps' }, (n) => {
              p.maxSteps = n;
              touch();
            }),
            t('guild.prof.maxStepsHelp'),
          ),
          field(
            t('guild.prof.timeout'),
            this.stepper(p.timeoutMs ? Math.max(1, Math.round(p.timeoutMs / 60000)) : null, { min: 1, max: 1440, allowEmpty: true, start: 15, placeholder: t('guild.none'), suffix: t('guild.min'), fid: 'p.timeout' }, (n) => {
              p.timeoutMs = n ? n * 60000 : null;
              touch();
            }),
            t('guild.prof.timeoutHelp'),
          ),
          field(
            t('guild.prof.tools'),
            this.toggle(p.tools !== false, (on) => {
              p.tools = on;
              touch();
            }),
            t('guild.prof.toolsHelp'),
          ),
        ),
      );
      form.append(
        field(
          t('guild.prof.role'),
          this.textarea(
            p.rolePrompt,
            (val) => {
              p.rolePrompt = val;
              touch();
            },
            { fid: 'p.role', rows: 4, placeholder: t('guild.prof.rolePh'), maxLength: 4000 },
          ),
          t('guild.prof.roleHelp'),
          true,
        ),
      );
      ed.append(form);
    }
    this.body.append(h('div.gd-split', list, ed));
    this.saveBar('profiles', () => this.saveProfiles());
  }

  addProfile() {
    const v = this.drafts.profiles.value;
    let n = v.profiles.length + 1;
    let id = `hero-${n}`;
    while (v.profiles.some((p) => p.id === id)) id = `hero-${++n}`;
    const p = { id, name: t('guild.prof.newName', { n }), icon: '🛡', modelRef: null, effort: null, permission: 'inherit', rolePrompt: '', goodAt: [], maxSteps: null, timeoutMs: null, tools: true };
    this.newProfiles.add(p);
    v.profiles.push(p);
    this.ui.profIdx = v.profiles.length - 1;
    this.touch('profiles');
    this.sound('equip');
    this.rerender();
    const name = this.card.querySelector('[data-fid="p.name"]');
    if (name) {
      name.focus();
      name.select();
    }
  }

  async saveProfiles() {
    const v = clone(this.drafts.profiles.value);
    const r = await this.put(`${API}/profiles`, v);
    const saved = r && Array.isArray(r.profiles) ? r : v;
    this.cache.profiles = saved;
    delete this.drafts.profiles;
    // the roster lists profiles too: patch it now, refetch it on the next visit
    const roster = this.cache.roster;
    if (roster) {
      const old = new Map((roster.profiles || []).map((x) => [x.id, x.stats]));
      roster.profiles = saved.profiles.map((x) => ({ ...x, stats: old.get(x.id) || { level: 0, total: { n: 0, ok: 0 }, byType: {} } }));
      roster.defaultWorker = saved.defaultWorker;
    }
    this.stale.add('roster');
    this.onChanged('profiles', saved);
  }

  // ════════════════════════════════════════════════════════════════════
  // POLICY
  // ════════════════════════════════════════════════════════════════════
  renderPolicy() {
    const src = this.cache.policy || {};
    const d = this.draft('policy', () => ({ v: 1, pool: 'all-ready', explore: 0.25, maxExplorePerRun: 1, exploreWrites: true, ...clone(src), bench: Array.isArray(src.bench) ? src.bench.slice() : [], rules: { '*': { prefer: [], strategy: 'best', allowOthers: true }, ...(src.rules || {}) } }));
    const p = d.value;
    const touch = () => this.touch('policy');
    this.body.append(sec(t('guild.pol.global'), t('guild.pol.globalHelp')));
    this.body.append(
      row(
        t('guild.pol.pool'),
        t('guild.pol.poolHelp'),
        this.seg(
          [
            { value: 'all-ready', label: t('guild.pol.poolAll'), title: t('guild.pol.poolAllHelp') },
            { value: 'profiles', label: t('guild.pol.poolProfiles'), title: t('guild.pol.poolProfilesHelp') },
          ],
          p.pool,
          (val) => {
            p.pool = val;
            touch();
          },
        ),
      ),
    );
    const out = h('output', pct(p.explore));
    const range = h('input', { type: 'range', min: 0, max: 1, step: 0.05, 'aria-label': t('guild.pol.explore') });
    range.value = String(p.explore);
    range.addEventListener('input', () => {
      p.explore = Math.round(Number(range.value) * 100) / 100;
      out.textContent = pct(p.explore);
      touch();
    });
    this.body.append(row(t('guild.pol.explore'), t('guild.pol.exploreHelp'), h('div.gd-slider', h('small', t('guild.pol.exploreLow')), range, h('small', t('guild.pol.exploreHigh')), out)));
    this.body.append(
      row(
        t('guild.pol.maxExplore'),
        t('guild.pol.maxExploreHelp'),
        this.stepper(p.maxExplorePerRun, { min: 0, max: 6, fid: 'pol.maxExplore' }, (n) => {
          p.maxExplorePerRun = n;
          touch();
        }),
      ),
    );
    this.body.append(
      row(
        t('guild.pol.exploreWrites'),
        t('guild.pol.exploreWritesHelp'),
        this.toggle(p.exploreWrites !== false, (on) => {
          p.exploreWrites = on;
          touch();
        }),
      ),
    );
    this.renderBench(p);
    this.body.append(sec(t('guild.pol.rules'), t('guild.pol.rulesHelp')));
    this.body.append(h('div.gd-legend-line', STRATS.map((s) => h('span', h('b', t(`guild.strat.${s}`)), ` ${t(`guild.strat.${s}.help`)}`))));
    const rules = h('div.gd-rules');
    rules.append(this.ruleRow(p, '*', null));
    for (const tp of this.types()) rules.append(this.ruleRow(p, tp.id, tp));
    // rules for types the catalog no longer has: shown so they can be cleared
    for (const id of Object.keys(p.rules)) if (id !== '*' && !this.types().some((x) => x.id === id)) rules.append(this.ruleRow(p, id, { id, icon: '❔', color: '#ff8a3d', label: id }));
    this.body.append(rules);
    if (!this.savedProfiles().length) this.body.append(h('div.opt-note', t('guild.pol.noProfiles')));
    this.saveBar('policy', () => this.savePolicy());
  }

  // 🪑 BENCH: models grouped by provider; a chip per model and a "whole provider" switch
  renderBench(p) {
    const set = (next) => {
      p.bench = next;
      this.touch('policy');
      this.rerender();
    };
    this.body.append(sec(`🪑 ${t('guild.bench.title')}`, t('guild.bench.help')));
    const models = this.models();
    const groups = new Map();
    for (const m of models) {
      const prov = provOf(m.modelRef);
      if (!groups.has(prov)) groups.set(prov, { label: m.providerLabel || prov, models: [] });
      groups.get(prov).models.push(m);
    }
    const box = h('div.gd-bench');
    for (const [prov, g] of groups) {
      const refs = g.models.map((m) => m.modelRef);
      const whole = p.bench.includes(`${prov}/*`);
      const n = refs.filter((ref) => onBench(p.bench, ref)).length;
      const chips = h('div.gd-chips');
      for (const m of g.models) {
        const on = onBench(p.bench, m.modelRef);
        const notReady = m.ready === false ? ` · ⛔ ${m.reason || t('guild.heroes.notReady')}` : '';
        chips.append(
          h(
            'button.gd-chipt.gd-bchip',
            {
              type: 'button',
              class: `${on ? 'on' : ''}${m.ready === false ? ' nr' : ''}`,
              style: { '--c': BENCH_COLOR },
              'aria-pressed': on ? 'true' : 'false',
              title: `${m.modelRef} · ${t(on ? 'guild.bench.chipOn' : 'guild.bench.chipOff')}${notReady}`,
              on: {
                click: () => {
                  this.tick();
                  set(benchToggle(p.bench, m.modelRef, refs));
                },
              },
            },
            h('i', on ? '🪑' : '○'),
            m.label || m.modelRef,
          ),
        );
      }
      const head = h(
        'div.gd-bench-head',
        h('b', g.label),
        h('small.gd-bench-n', t('guild.bench.count', { n, total: refs.length })),
        h('span.gd-spacer'),
        h('div.gd-bench-all', { title: t('guild.bench.wholeHelp') }, h('small', `🪑 ${t('guild.bench.whole')}`), this.toggle(whole, (on) => set(benchProvider(p.bench, prov, on)))),
      );
      box.append(h('div.gd-bench-group', { class: whole ? 'whole' : n ? 'some' : null }, head, chips));
    }
    // entries for models (or providers) the roster does not list: shown so they can be removed
    const known = new Set(models.map((m) => m.modelRef));
    const extra = p.bench.filter((x) => (x.endsWith('/*') ? !groups.has(provOf(x)) : !known.has(x)));
    if (extra.length) {
      const chips = extra.map((x) =>
        h(
          'button.gd-chipt.gd-bchip.on',
          {
            type: 'button',
            style: { '--c': BENCH_COLOR },
            title: t('guild.bench.unknownHelp'),
            on: {
              click: () => {
                this.tick();
                set(p.bench.filter((y) => y !== x));
              },
            },
          },
          h('i', '🪑'),
          h('code', x),
          h('b.gd-bchip-x', '✕'),
        ),
      );
      box.append(h('div.gd-bench-group.extra', h('div.gd-bench-head', h('b', t('guild.bench.unknown')), h('small', t('guild.bench.unknownHelp'))), h('div.gd-chips', chips)));
    }
    if (!models.length) box.append(h('div.opt-note', t('guild.bench.noRoster')));
    else if (!p.bench.length) box.append(h('div.gd-bench-empty', t('guild.bench.empty')));
    this.body.append(box);
  }

  checkPolicy(v) {
    const bench = Array.isArray(v.bench) ? v.bench : [];
    const errs = [];
    const bad = bench.find((x) => typeof x !== 'string' || !BENCH_REF.test(x));
    if (bad !== undefined) errs.push(t('guild.bench.err.bad', { ref: String(bad) }));
    if (bench.length > BENCH_MAX) errs.push(t('guild.bench.err.many', { max: BENCH_MAX }));
    return errs;
  }

  ruleRow(p, id, tp) {
    const touch = () => this.touch('policy');
    const rule = p.rules[id];
    const isStar = id === '*';
    const name = h('div.gd-rule-name', { style: { '--c': tp ? tp.color || '#a37bff' : '#ffe14f' } }, h('i', tp ? tp.icon : '★'), h('span', h('b', isStar ? t('guild.pol.star') : typeLabel(tp)), h('small', isStar ? t('guild.pol.starHelp') : tp.writes ? `🌿 ${t('guild.types.writes')}` : `👁 ${t('guild.types.readOnly')}`)));
    const r = h('div.gd-rule', { class: rule ? null : 'inherit' }, name);
    if (!rule) {
      r.append(
        h('span.gd-rule-inh', `↳ ${t('guild.pol.inherit')}`),
        h(
          'button.chip.mini',
          {
            type: 'button',
            on: {
              click: () => {
                p.rules[id] = { prefer: [], strategy: 'best', allowOthers: true };
                touch();
                this.tick();
                this.rerender();
              },
            },
          },
          `+ ${t('guild.pol.setRule')}`,
        ),
      );
      return r;
    }
    const strat = this.seg(
      STRATS.map((s) => ({ value: s, label: t(`guild.strat.${s}`), title: t(`guild.strat.${s}.help`) })),
      rule.strategy || 'best',
      (val) => {
        rule.strategy = val;
        touch();
        this.rerender();
      },
    );
    const prefer = Array.isArray(rule.prefer) ? rule.prefer : [];
    const setPrefer = (list) => {
      rule.prefer = list;
      touch();
      this.rerender();
    };
    const profs = this.savedProfiles();
    const list = h('div.gd-prefer');
    if (!prefer.length) list.append(h('span.gd-dim', t('guild.pol.noPrefer')));
    prefer.forEach((pid, i) => {
      const pr = profs.find((x) => x.id === pid);
      list.append(
        h(
          'span.gd-pref',
          { class: pr ? null : 'unknown', title: pr ? `🤖 ${this.modelLabel(pr.modelRef)}` : t('guild.pol.unknownProfile') },
          h('em', String(i + 1)),
          h('span', pr ? `${pr.icon || '🗡'} ${pr.name || pr.id}` : `⚠ ${pid}`),
          pr && pr.modelRef && onBench(p.bench, pr.modelRef) ? h('i.gd-pref-bench', { title: t('guild.bench.prefSkipped') }, '🪑') : null,
          h('button', { type: 'button', title: t('guild.up'), 'aria-label': t('guild.up'), disabled: i === 0, on: { click: () => setPrefer(Object.assign(prefer.slice(), { [i - 1]: prefer[i], [i]: prefer[i - 1] })) } }, '▲'),
          h('button', { type: 'button', title: t('guild.down'), 'aria-label': t('guild.down'), disabled: i === prefer.length - 1, on: { click: () => setPrefer(Object.assign(prefer.slice(), { [i + 1]: prefer[i], [i]: prefer[i + 1] })) } }, '▼'),
          h('button.x', { type: 'button', title: t('guild.remove'), 'aria-label': t('guild.remove'), on: { click: () => setPrefer(prefer.filter((_, j) => j !== i)) } }, '✕'),
        ),
      );
    });
    const avail = profs.filter((x) => !prefer.includes(x.id));
    if (avail.length && prefer.length < 12) {
      list.append(
        select(
          [{ value: '', label: `+ ${t('guild.pol.addHero')}` }, ...avail.map((x) => ({ value: x.id, label: `${x.icon || '🗡'} ${x.name || x.id}` }))],
          '',
          (val) => {
            if (!val) return;
            this.sound('equip');
            setPrefer([...prefer, val]);
          },
          'gd-select.mini',
          { 'aria-label': t('guild.pol.addHero') },
        ),
      );
    }
    const others = h(
      'div.gd-rule-others',
      { title: t('guild.pol.allowOthersHelp') },
      h('small', t('guild.pol.allowOthers')),
      this.toggle(rule.allowOthers !== false, (on) => {
        rule.allowOthers = on;
        touch();
      }),
    );
    r.append(strat, list, others);
    if (!isStar) {
      r.append(
        h(
          'button.chip.mini.gd-rule-clear',
          {
            type: 'button',
            title: t('guild.pol.clearHelp'),
            on: {
              click: () => {
                delete p.rules[id];
                touch();
                this.tick();
                this.rerender();
              },
            },
          },
          t('guild.pol.clear'),
        ),
      );
    } else r.append(h('span'));
    if (rule.strategy === 'fixed' && !prefer.length) r.append(h('div.gd-warn', `⚠ ${t('guild.pol.fixedEmpty')}`));
    if (rule.allowOthers === false && !prefer.length) r.append(h('div.gd-warn', `⚠ ${t('guild.pol.nobody')}`));
    return r;
  }

  async savePolicy() {
    const v = clone(this.drafts.policy.value);
    const r = await this.put(`${API}/policy`, v);
    this.cache.policy = r && r.rules ? r : v;
    delete this.drafts.policy;
    this.onChanged('policy', this.cache.policy);
  }
}
