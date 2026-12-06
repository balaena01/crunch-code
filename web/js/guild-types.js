// GUILD → TASK TYPES (Issue #8, stage G3: moved from guild.js as it was): the built-in types (read-only) and your own
// (label, icon, colour, writes or reads, stage, role prompt). guild.js adds these methods to Guild with
// mixin(Guild, GuildTypes): `this` is the Guild. The helpers come from guild-common.js (never guild.js).
import { toVar } from './theme.js';
import { t, hasKey } from './i18n.js';
import { API, TYPE_ID, BUILTIN_TYPES, clone, h, sec, iconPicker, field, typeLabel } from './guild-common.js';

export class GuildTypes {
  // ════════════════════════════════════════════════════════════════════
  // TASK TYPES
  // ════════════════════════════════════════════════════════════════════
  checkTypes(v) {
    const errs = [];
    const builtin = new Set(this.types().filter((x) => x.builtin).map((x) => x.id).concat(BUILTIN_TYPES.map((x) => x.id), 'integrate'));
    const seen = new Set();
    if (v.custom.length > 24) errs.push(t('guild.types.err.many'));
    v.custom.forEach((tp, i) => {
      const name = tp.label || tp.id || `#${i + 1}`;
      if (!TYPE_ID.test(tp.id || '')) errs.push(t('guild.types.err.id', { name }));
      else if (builtin.has(tp.id) || seen.has(tp.id)) errs.push(t('guild.types.err.idTaken', { id: tp.id }));
      seen.add(tp.id);
      if (!String(tp.label || '').trim()) errs.push(t('guild.types.err.label', { id: tp.id || `#${i + 1}` }));
      if (!/^#[0-9a-f]{6}$/i.test(tp.color || '')) errs.push(t('guild.types.err.color', { name }));
    });
    return errs;
  }

  stageTag(rank, help = true) {
    return h(
      'span.gd-stage',
      { title: help ? t('guild.types.stageHelp') : null },
      h('small', t('guild.types.stage')),
      [0, 1, 2, 3, 4].map((n) => h('i', { class: n === rank ? 'on' : null }, String(n))),
    );
  }

  writesTag(writes) {
    return writes ? h('span.gd-tag.writes', { title: t('guild.types.writesHelp') }, `🌿 ${t('guild.types.writes')}`) : h('span.gd-tag.reads', { title: t('guild.types.readOnlyHelp') }, `👁 ${t('guild.types.readOnly')}`);
  }

  renderTypes() {
    const all = (this.cache.catalog && this.cache.catalog.types) || BUILTIN_TYPES;
    const builtins = all.filter((x) => x.builtin && x.id !== 'integrate' && !x.internal);
    const d = this.draft('types', () => ({ custom: all.filter((x) => !x.builtin && x.id !== 'integrate').map((x) => ({ label: '', icon: '◆', color: '#a37bff', writes: false, rank: 2, role: '', ...x })) }));
    const v = d.value;
    const touch = () => this.touch('types');
    this.body.append(sec(`🔒 ${t('guild.types.builtin')}`, t('guild.types.builtinHelp')));
    this.body.append(
      h(
        'div.gd-types',
        builtins.map((tp) =>
          h(
            'div.gd-type',
            { style: { '--c': tp.color || '#8f84b8' } },
            h('div.gd-type-ico', tp.icon),
            h('div.gd-type-main', h('div', h('b', typeLabel(tp)), h('code', tp.id)), h('div.gd-type-tags', this.writesTag(tp.writes), this.stageTag(tp.rank))),
            tp.role ? h('p.gd-type-role', { title: t('guild.types.prompt', { text: tp.role }) }, hasKey(`guild.type.role.${tp.id}`) ? t(`guild.type.role.${tp.id}`) : tp.role) : null,
          ),
        ),
      ),
    );
    this.body.append(sec(t('guild.types.custom'), t('guild.types.customHelp')));
    const list = h('div.gd-ctypes');
    if (!v.custom.length) list.append(h('div.gd-empty', t('guild.types.none')));
    v.custom.forEach((tp, i) => list.append(this.customTypeCard(v, tp, i, touch)));
    list.append(h('button.gd-add', { type: 'button', disabled: v.custom.length >= 24, on: { click: () => this.addType() } }, `+ ${t('guild.types.add')}`));
    this.body.append(list);
    this.saveBar('types', () => this.saveTypes());
  }

  customTypeCard(v, tp, i, touch) {
    const isNew = this.newTypes.has(tp);
    const card = h('div.gd-ctype', { style: { '--c': tp.color || '#a37bff' } });
    const icoOut = h('div.gd-type-ico', tp.icon || '◆');
    const idOut = h('code', tp.id);
    const del = this.armButton(`🗑 ${t('guild.delete')}`, t('guild.deleteConfirm'), () => {
      v.custom.splice(i, 1);
      touch();
      this.rerender();
    });
    const label = this.input(
      tp.label,
      (val) => {
        tp.label = val;
        touch();
      },
      { fid: `ct${i}.label`, placeholder: t('guild.types.labelPh'), maxLength: 24, cls: 'gd-input.big' },
    );
    const head = h('div.gd-ctype-head', label, isNew ? null : idOut, del);
    const colorIn = h('input.gd-color', { type: 'color', 'aria-label': t('guild.types.color'), dataset: { fid: `ct${i}.color` } });
    colorIn.value = /^#[0-9a-f]{6}$/i.test(tp.color || '') ? tp.color : '#a37bff';
    colorIn.addEventListener('input', () => {
      tp.color = colorIn.value;
      card.style.setProperty('--c', toVar(tp.color));
      touch();
    });
    const fields = h(
      'div.gd-form.gd-form4',
      isNew
        ? field(
            t('guild.types.id'),
            this.input(
              tp.id,
              (val) => {
                tp.id = val.trim();
                touch();
              },
              { fid: `ct${i}.id`, mono: true, maxLength: 24 },
            ),
            t('guild.types.idHelp'),
          )
        : null,
      field(
        t('guild.types.icon'),
        iconPicker(
          tp.icon,
          (code) => {
            tp.icon = code;
            icoOut.textContent = tp.icon;
            touch();
          },
          t('guild.types.icon'),
          () => this.tick(),
        ),
        null,
        true,
      ),
      field(t('guild.types.color'), colorIn),
      field(
        t('guild.types.writesField'),
        this.toggle(tp.writes, (on) => {
          tp.writes = on;
          touch();
        }),
        t('guild.types.writesHelp'),
      ),
      field(
        t('guild.types.stage'),
        this.seg(
          [0, 1, 2, 3, 4].map((n) => ({ value: n, label: String(n) })),
          tp.rank,
          (n) => {
            tp.rank = n;
            touch();
          },
          'stage',
        ),
        t('guild.types.stageHelp'),
      ),
      field(
        t('guild.types.role'),
        this.textarea(
          tp.role,
          (val) => {
            tp.role = val;
            touch();
          },
          { fid: `ct${i}.role`, rows: 2, placeholder: t('guild.types.rolePh'), maxLength: 1200 },
        ),
        t('guild.types.roleHelp'),
        true,
      ),
    );
    card.append(icoOut, h('div.gd-ctype-main', head, fields));
    return card;
  }

  addType() {
    const v = this.drafts.types.value;
    let n = v.custom.length + 1;
    let id = `custom-${n}`;
    while (v.custom.some((x) => x.id === id)) id = `custom-${++n}`;
    const tp = { id, label: t('guild.types.newLabel'), icon: '◆', color: '#a37bff', writes: false, rank: 2, role: '' };
    this.newTypes.add(tp);
    v.custom.push(tp);
    this.touch('types');
    this.sound('equip');
    this.rerender();
    const inp = this.card.querySelector(`[data-fid="ct${v.custom.length - 1}.label"]`);
    if (inp) {
      inp.scrollIntoView({ block: 'center' });
      inp.focus();
      inp.select();
    }
  }

  async saveTypes() {
    const custom = clone(this.drafts.types.value.custom).map((x) => {
      delete x.builtin;
      return x;
    });
    const r = await this.put(`${API}/catalog`, { custom });
    const builtins = ((this.cache.catalog && this.cache.catalog.types) || BUILTIN_TYPES).filter((x) => x.builtin);
    if (r && Array.isArray(r.types)) this.cache.catalog = r;
    else {
      const saved = r && Array.isArray(r.custom) ? r.custom : Array.isArray(r) ? r : custom;
      this.cache.catalog = { types: [...builtins, ...saved.map((x) => ({ ...x, builtin: false }))] };
    }
    delete this.drafts.types;
    if (this.cache.roster) this.cache.roster.types = this.cache.catalog.types;
    this.stale.add('roster');
    this.onChanged('catalog', this.cache.catalog);
  }
}
