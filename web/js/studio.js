// The character studio: the top of the LOG in a character session (GUILD → CHARACTERS → + new).
// Start with a compact 2D sheet plan or a tavern host. Individual 2D tools:
//   1 SETTINGS   reference images, your own description, the drawing AI → "draft" fills in the English
//                settings (look, details checklist, compare parts), which you read and fix
//   2 TRIAL      the idle animation and the "go" cut-in only; with two drawing AIs, a draw-off
//   3 FULL       everything not drawn yet
//   4 REVIEW     every picture, the AI's own check, the compare sheets; "redraw" with one instruction
//   5 DONE       into the app; make it the mascot
// Each action runs as this session's turn: progress, pictures and errors flow through the LOG below,
// and STOP (Ctrl+Shift+.) stops it. The server side is server/characters/studio.js.
import { api } from './api.js';
import { t } from './i18n.js';
import { ic } from './icons.js';
import { lightbox } from './media.js';
import { StudioArt } from './studio-art.js';

function h(tag, props = {}, ...kids) {
  // h('b', 'text') / h('div', node, …): no props, the second argument is already content
  if (props == null || typeof props !== 'object' || props instanceof Node || Array.isArray(props)) {
    if (props != null) kids.unshift(props);
    props = {};
  }
  const [name, ...cls] = tag.split('.');
  const e = document.createElement(name || 'div');
  if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
    else if (k === 'class') e.className += ` ${v}`;
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}

// any picture the browser can read → a PNG data URL (at most 2048 px on the long side)
async function toPng(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export class Studio {
  // host: the element above the transcript; input: the composer textarea (it is locked here)
  // onStarted(sessionId, turnId, label): a studio action started as this session's turn (the LOG follows it)
  // onUpdated(characterId): an action finished (its pictures may have changed)
  constructor(host, { input, toast = () => {}, onMascot = () => {}, getMascot = () => 'kujira', onHost = () => {}, getHost = () => 'kujira', previewHost, onStarted = () => {}, onUpdated = () => {}, sfx = null } = {}) {
    this.host = host;
    this.input = input;
    this.toast = toast;
    this.onMascot = onMascot;
    this.getMascot = getMascot;
    this.onHost = onHost;
    this.getHost = getHost;
    this.previewHost = previewHost;
    this.onStarted = onStarted;
    this.onUpdated = onUpdated;
    this.sfx = sfx;
    this.meta = null;
    this.detail = null;
    this.backends = [];
    this.stamp = Date.now();
    this.mono = false;
    this.art = new StudioArt(this, h);
    this.saving = new Set();
    this.collapsed = new Set();
    this.scroll = new Map();
    this.drawOff = false;
    this.second = '';
    this.loading = null;
    this.placeholder = input ? input.placeholder : '';
    // which blocks are open, as the person left them ("<character>:<1–5 | en>" → open). render() makes the studio
    // again (a checkbox, a saved setting, every update of the session): without this, a block opened by hand closed.
    // The first time, and when the current step moves on, the current step's block opens as before
    this.opened = new Map();
    this.openedFor = new Map(); // character → the step its blocks were opened for
    // the input box is not used here (sync): a line on it says so, with the lock
    this.lockNote = null;
    if (input && input.parentNode) {
      this.lockNote = h('div.st-locked', { hidden: true, role: 'note' }, h('span.st-lock', { innerHTML: ic('lock') }), h('span', t('studio.locked')));
      input.parentNode.insertBefore(this.lockNote, input);
    }
  }

  get active() {
    return !!(this.meta && this.meta.kind === 'character');
  }

  // called with the focused session's meta whenever it changes
  sync(meta) {
    const was = this.meta;
    const previous = this.lastState;
    this.meta = meta && meta.kind === 'character' ? meta : null;
    this.lastState = this.meta?.state;
    if (!this.meta) {
      if (was) this.leave();
      return;
    }
    // the input box is locked (read only: composer.js then counts no keys, pastes nothing, sends nothing); main.js
    // turns away files and the voice while html.studio-mode is on, and style.css dims the box and its buttons
    document.documentElement.classList.add('studio-mode');
    if (this.input) {
      this.input.readOnly = true;
      this.input.placeholder = t('studio.composer');
      this.input.setAttribute('aria-disabled', 'true');
    }
    if (this.lockNote) this.lockNote.hidden = false;
    this.host.hidden = false;
    const changed = !was || was.id !== this.meta.id;
    const finished = !changed && previous === 'working' && this.meta.state !== 'working';
    if (finished) this.onUpdated(this.meta.character);
    if (changed) {
      this.detail = null;
      this.host.scrollTop = 0;
      this.render();
    }
    if (changed || finished) this.load();
    else if (previous !== this.lastState) this.render();
  }

  leave() {
    document.documentElement.classList.remove('studio-mode');
    if (this.input) {
      this.input.readOnly = false;
      this.input.placeholder = this.placeholder;
      this.input.removeAttribute('aria-disabled');
    }
    if (this.lockNote) this.lockNote.hidden = true;
    this.host.hidden = true;
    this.host.replaceChildren();
    this.loading = null;
    this.detail = null;
  }

  async load() {
    if (!this.meta) return;
    const id = this.meta.character;
    const job = Promise.all([api('GET', `/api/characters/${encodeURIComponent(id)}`), api('GET', '/api/characters')]);
    this.loading = job;
    try {
      const [d, all] = await job;
      if (this.loading !== job || this.meta?.character !== id) return;
      this.detail = d;
      this.backends = all.backends || [];
      this.stamp = Date.now();
      if (!this.second) this.second = (this.backends.find((b) => b.ready && b.id !== d.backend) || {}).id || '';
    } catch (err) {
      if (this.loading !== job) return;
      this.detail = null;
      this.error = err.message;
    }
    this.render();
  }

  busy() {
    return !!(this.meta && (this.saving.has(this.meta.character) || this.meta.state === 'working' || this.meta.state === 'blocked'));
  }

  file(rel) {
    return `/api/sessions/${encodeURIComponent(this.meta.id)}/file?path=${encodeURIComponent(rel)}&v=${this.stamp}`;
  }

  async patch(body) {
    const id = this.detail.id;
    const request = api('PATCH', `/api/characters/${encodeURIComponent(id)}`, body);
    this.pending = request;
    try {
      const data = await request;
      if (body.hostProps) this.onUpdated(id);
      if (this.pending !== request || this.meta?.character !== id) return;
      this.detail = data;
      this.render();
    } catch (err) {
      this.toast(err.message);
    } finally {
      if (this.pending === request) this.pending = null;
    }
  }

  async run(body) {
    if (this.busy()) return;
    const id = this.detail.id;
    const state = this.art.editState(this.detail);
    this.saving.add(id);
    try {
      await this.pending;
      if (this.meta?.character !== id) return;
      const r = await api('POST', `/api/characters/${encodeURIComponent(id)}/run`, body);
      if (this.meta?.character !== id) return;
      for (const asset of body.assets || []) state.selected.delete(asset);
      if (this.sfx && this.sfx.send) this.sfx.send();
      const frame = body.frame ? ` #${body.frame}` : '';
      this.onStarted(r.sessionId, r.turnId, `🎨 ${t(`studio.act.${body.action}`)}${body.assets?.length ? ` · ${body.assets.join(', ')}` : ''}${frame}${body.note ? ` · ${body.note}` : ''}`);
    } catch (err) {
      this.toast(err.message);
    } finally {
      this.saving.delete(id);
    }
  }

  async replaceArt(asset, { file, version, frame }) {
    if (this.busy()) return;
    const id = this.detail.id;
    this.saving.add(id);
    this.render();
    try {
      await this.pending;
      const dataUrl = file ? await toPng(file) : undefined;
      const data = await api('POST', `/api/characters/${encodeURIComponent(id)}/art`, { asset, dataUrl, version, frame });
      this.onUpdated(id);
      if (this.meta?.character !== id) return;
      this.detail = data;
      this.stamp = Date.now();
      this.toast(t(version ? 'studio.restored' : 'studio.replaced'));
    } catch (err) {
      this.toast(err.message);
    } finally {
      this.saving.delete(id);
      if (this.meta?.character === id) this.render();
    }
  }

  async addRefs(files) {
    const id = this.detail.id;
    for (const f of [...files].slice(0, 6)) {
      try {
        const dataUrl = await toPng(f);
        if (this.meta?.character !== id) return;
        const data = await api('POST', `/api/characters/${encodeURIComponent(id)}/refs`, { name: f.name, dataUrl });
        if (this.meta?.character !== id) return;
        this.detail = data;
      } catch (err) {
        this.toast(err.message);
      }
    }
    this.stamp = Date.now();
    this.render();
  }

  // which step we are on (the first one that still needs something)
  step(d) {
    const s = d.sheet;
    if (this.art.isHost(d)) return d.ultimate ? 3 : d.hostDrawn || s.refs?.length ? 2 : 1;
    if (d.drawn === d.total) return d.imported ? 5 : 4;
    if (d.fromFile && d.imported && !d.drawn) return 5; // read from a shared file: ready to use
    if (!(s.refs || []).length || !s.look) return 1;
    if (!d.raws.some((r) => r.asset === 'arena-idle' && r.file)) return 2;
    if (d.drawn < d.total) return 3;
    if (!d.imported) return 4;
    return 5;
  }

  render() {
    if (!this.meta) return;
    const d = this.detail;
    if (!d) {
      this.host.replaceChildren(h('div.st-card', h('div.st-head', h('b', '🎨 STUDIO'), h('span.st-dim', this.error || t('studio.loading')))));
      return;
    }
    const top = this.host.scrollTop;
    const folded = this.collapsed.has(d.id);
    const host = this.art.isHost(d);
    const step = this.step(d);
    // the first time, or the current step moved on: the open blocks are forgotten, so the current step opens
    if (this.openedFor.get(d.id) !== step) {
      for (const k of [...this.opened.keys()]) if (k.startsWith(`${d.id}:`)) this.opened.delete(k);
      this.openedFor.set(d.id, step);
    }
    const busy = this.busy();
    const ready = this.backends.filter((b) => b.ready);
    const steps = [1, 2, 3, 4, 5].map((n) => h('span.st-step', { class: n === step ? 'on' : n < step ? 'done' : '' }, `${n} ${t(`studio.step.${n}`)}`));
    const card = h(
      'div.st-card',
      { class: `${busy ? 'busy' : ''}${this.mono ? ' mono' : ''}` },
      h('div.st-head', h('b', d.name), d.romaji && d.romaji !== d.name ? h('span.st-dim', d.romaji) : null,
        !host && !folded ? h('span.st-steps', steps) : null, busy ? h('span.st-busy', t('studio.busy')) : null,
        h('button.chip.mini.st-fold', { type: 'button', 'aria-expanded': String(!folded), on: { click: () => {
          if (folded) this.collapsed.delete(d.id);
          else {
            this.scroll.set(d.id, this.host.scrollTop);
            this.collapsed.add(d.id);
          }
          this.render();
          if (folded) this.host.scrollTop = this.scroll.get(d.id) || 0;
          this.host.querySelector('.st-fold')?.focus({ preventScroll: true });
        } } }, folded ? t('studio.expand') : t('studio.fold'))),
      ...(folded ? [] : [
        this.art.modesBar(d),
        this.art.plan(d, busy),
        this.blockSettings(d, ready, busy),
        host ? this.block(2, t('studio.host.poses'), true, h('p.st-dim', t('studio.host.order')),
          d.hostBlink ? h('b', t('studio.blink.count', d.hostBlink)) : null, this.art.review(d, busy)) :
          [this.blockTrial(d, ready, busy), this.blockFull(d, busy), this.blockReview(d, busy), this.blockDone(d, busy)],
      ]),
    );
    this.host.replaceChildren(card);
    this.host.scrollTop = top;
  }

  // a <details> that stays as the person left it (this.opened); open: how it is when they have not touched it
  fold(key, open) {
    const k = `${this.detail.id}:${this.art.isHost(this.detail) ? 'host' : 'pixel'}:${key}`;
    return { open: (this.opened.has(k) ? this.opened.get(k) : !!open) || undefined, on: { toggle: (e) => this.opened.set(k, e.target.open) } };
  }

  block(n, title, open, ...kids) {
    const det = h('details.st-block', { ...this.fold(n, open), dataset: { n } }, h('summary', h('i', String(n)), title), ...kids);
    return det;
  }

  blockSettings(d, ready, busy) {
    const s = d.sheet;
    const refs = h(
      'div.st-refs',
      (s.refs || []).map((r) =>
        h(
          'span.st-ref',
          h('img', { src: this.file(r), alt: r, on: { click: () => lightbox(this.file(r), r) } }),
          h('button.chip.mini', { type: 'button', title: t('studio.ref.remove'), disabled: busy, on: { click: async () => {
            try {
              this.detail = await api('DELETE', `/api/characters/${encodeURIComponent(d.id)}/refs?ref=${encodeURIComponent(r)}`);
              this.render();
            } catch (err) {
              this.toast(err.message);
            }
          } } }, '✕'),
        ),
      ),
    );
    const pick = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, on: { change: (e) => this.addRefs(e.target.files) } });
    const drop = h('button.st-drop', { type: 'button', disabled: busy, on: { click: () => pick.click(), dragover: (e) => e.preventDefault(), drop: (e) => {
      e.preventDefault();
      if (e.dataTransfer && e.dataTransfer.files.length) this.addRefs(e.dataTransfer.files);
    } } }, t('studio.ref.add'));
    refs.append(drop, pick);
    const desc = h('textarea.st-text', { rows: 3, placeholder: t('studio.desc.ph'), value: s.description || '', disabled: busy, on: { change: (e) => this.patch({ description: e.target.value }) } });
    const sel = h(
      'select.st-sel',
      { disabled: busy, on: { change: (e) => this.patch({ backend: e.target.value }) } },
      this.backends.map((b) => h('option', { value: b.id, selected: b.id === (s.backend || 'codex'), disabled: !b.ready }, `${b.label}${b.ready ? '' : ` — ${t(`studio.reason.${b.reason}`)}`}`)),
    );
    const drafted = !!s.look;
    const doubts = (s.doubts || []).length
      ? h(
          'div.st-doubts',
          h('b', t('studio.doubts', { n: s.doubts.length })),
          h('ul', s.doubts.map((q) => h('li', q))),
          h('div.st-row', h('span.st-dim', t('studio.doubts.help')), h('button.chip.mini', { type: 'button', disabled: busy, on: { click: () => this.patch({ doubts: [] }) } }, t('studio.doubts.clear'))),
        )
      : null;
    const field = (k, rows = 2) => h('label.st-field', h('span', t(`studio.f.${k}`)), h('textarea.st-text.mono', { rows, value: k === 'details' ? (s.details || []).join('\n') : s[k] || '', disabled: busy, on: { change: (e) => this.patch({ [k]: k === 'details' ? e.target.value.split('\n') : e.target.value }) } }));
    const english = h(
      'details.st-sub',
      this.fold('en', drafted && !d.drawn),
      h('summary', t('studio.english', { n: (s.details || []).length, parts: (s.compare || []).length })),
      h('p.st-dim', t('studio.english.help')),
      field('look', 4),
      field('details', 6),
      field('personality'),
      field('attack'),
      field('skill'),
      field('notes', 3),
    );
    return this.block(
      1,
      t('studio.step.1.title'),
      this.step(d) === 1 || !this.art.canDraw(d),
      h('p.st-dim', t('studio.ref.help')),
      refs,
      h('label.st-field', h('span', t('studio.desc')), desc),
      h('div.st-row', h('span', t('studio.backend')), sel, h('button.chip', { type: 'button', disabled: busy || !(s.refs || []).length || !ready.length, on: { click: () => this.run({ action: 'draft' }) } }, drafted ? t('studio.draft.again') : t('studio.draft'))),
      drafted ? doubts : null,
      drafted ? english : h('p.st-dim', t('studio.draft.help')),
    );
  }

  blockTrial(d, ready, busy) {
    const s = d.sheet;
    const can = ready.length >= 2;
    const others = ready.filter((b) => b.id !== (s.backend || 'codex'));
    const off = h(
      'label.st-check',
      { title: can ? '' : t('studio.drawoff.need') },
      h('input', { type: 'checkbox', checked: this.drawOff && can, disabled: !can || busy, on: { change: (e) => {
        this.drawOff = e.target.checked;
        this.render();
      } } }),
      t('studio.drawoff'),
    );
    const second = this.drawOff && can ? h('select.st-sel', { disabled: busy, on: { change: (e) => (this.second = e.target.value) } }, others.map((b) => h('option', { value: b.id, selected: b.id === this.second }, b.label))) : null;
    const go = h('button.chip', { type: 'button', disabled: busy || !s.look || !s.refs?.length || !this.art.canDraw(d), on: { click: () => this.run({ action: 'trial', backends: this.drawOff && can ? [s.backend || 'codex', this.second || (others[0] && others[0].id)] : [s.backend || 'codex'] }) } }, t('studio.trial.go'));
    // a draw-off to decide: each AI's two pictures side by side
    const board = d.trials.length
      ? h(
          'div.st-off',
          d.trials.map((b) =>
            h(
              'div.st-offcol',
              h('b', (this.backends.find((x) => x.id === b) || { label: b }).label),
              ['arena-idle', 'cutin-go'].map((a) => {
                const r = d.raws.find((x) => x.asset === a);
                const tr = r && r.trial[b];
                return tr ? h('img', { src: this.file(tr.file), alt: a, on: { click: () => lightbox(this.file(tr.file), `${a} · ${b}`) } }) : h('span.st-dim', '—');
              }),
              h('button.chip', { type: 'button', disabled: busy, on: { click: async () => {
                try {
                  this.detail = await api('POST', `/api/characters/${encodeURIComponent(d.id)}/adopt`, { backend: b });
                  this.stamp = Date.now();
                  this.render();
                } catch (err) {
                  this.toast(err.message);
                }
              } } }, t('studio.drawoff.pick')),
            ),
          ),
        )
      : null;
    return this.block(2, t('studio.step.2.title'), this.step(d) === 2, h('p.st-dim', t('studio.trial.help')), h('div.st-row', go, off, second), board);
  }

  blockFull(d, busy) {
    const left = d.total - d.drawn;
    return this.block(
      3,
      t('studio.step.3.title'),
      this.step(d) === 3,
      left ? h('p.st-dim', t('studio.full.help', { n: left, min: Math.max(3, Math.round((left * 7) / 2)) })) : null,
      h('div.st-row', h('button.chip', { type: 'button', disabled: busy || !left || !this.art.canDraw(d) || !d.sheet.refs?.length || !d.raws.some((r) => r.asset === 'arena-idle' && r.file), on: { click: () => this.run({ action: 'full' }) } }, left ? t('studio.full.go', { n: left }) : t('studio.full.none'))),
    );
  }

  blockReview(d, busy) {
    const grid = this.art.review(d, busy);
    const extras = h(
      'div.st-row',
      h('label.st-check', h('input', { type: 'checkbox', checked: this.mono, on: { change: (e) => {
        this.mono = e.target.checked;
        this.render();
      } } }), t('studio.mono')),
      d.preview ? h('button.chip.mini', { type: 'button', on: { click: () => lightbox(this.file(d.preview), 'preview') } }, t('studio.preview')) : null,
      ...d.compare.map((c) => h('button.chip.mini', { type: 'button', on: { click: () => lightbox(this.file(c), c) } }, `⇆ ${c.replace(/^compare\//, '').replace(/\.png$/, '')}`)),
      d.compare.length && (d.sheet.compare || []).length ? h('button.chip.mini', { type: 'button', disabled: busy, title: t('studio.count.help'), on: { click: () => this.run({ action: 'count' }) } }, `# ${t('studio.count')}`) : null,
    );
    return this.block(4, t('studio.step.4.title'), this.step(d) === 4 || !!d.drawn, h('p.st-dim', t('studio.review.help')), extras, grid);
  }

  blockDone(d, busy) {
    const mascot = this.getMascot() === d.id;
    return this.block(
      5,
      t('studio.step.5.title'),
      this.step(d) === 5,
      h('p.st-dim', d.imported ? t('studio.done.in', { arena: d.hasArena ? '✓' : '—' }) : t('studio.done.help')),
      h(
        'div.st-row',
        h('button.chip', { type: 'button', disabled: busy || !d.drawn, on: { click: () => this.run({ action: 'import' }) } }, t('studio.import')),
        h('button.chip', { type: 'button', disabled: !d.imported || mascot, on: { click: () => {
          this.onMascot(d.id);
          this.render();
        } } }, mascot ? t('studio.mascot.on') : t('studio.mascot')),
      ),
    );
  }
}
