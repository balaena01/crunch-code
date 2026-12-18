// Shared controls for the pixel sheets and the three full-body tavern poses.
import { t } from './i18n.js';
import { lightbox } from './media.js';

const warning = (line) => {
  if (line.startsWith('BG. WRONG (background left)')) return t('studio.check.bgLeft');
  if (line.startsWith('BG. WRONG (character lost)')) return t('studio.check.bgLost');
  if (line.startsWith('GRID. WRONG:')) return t('studio.check.cells', { cells: line.replace(/^[^0-9]*/, '') });
  return line;
};

export class StudioArt {
  constructor(studio, h) {
    this.studio = studio;
    this.h = h;
    this.modes = new Map();
    this.edits = new Map();
    this.previews = new Map();
    this.frames = new Map();
  }

  isHost(d) {
    if (!this.modes.has(d.id)) {
      const tavern = document.documentElement.hasAttribute('data-tavern');
      this.modes.set(d.id, !!(d.hostRaws && (tavern || ((d.ultimate || d.hostDrawn) && !d.drawn && !d.imported))));
    }
    return this.modes.get(d.id);
  }

  editState(d) {
    const id = d.id + (this.isHost(d) ? ':host' : ':2d');
    if (!this.edits.has(id)) this.edits.set(id, { notes: {}, selected: new Set() });
    return this.edits.get(id);
  }

  modesBar(d) {
    const { h, studio } = this;
    const host = this.isHost(d);
    const tab = (mode, title, count) => h('button.st-mode', {
      type: 'button', 'aria-pressed': String(host === mode), dataset: { mode: mode ? 'ultimate' : '2d' },
      on: { click: () => {
        if (host === mode) return;
        this.modes.set(d.id, mode);
        studio.host.scrollTop = 0;
        studio.render();
        studio.host.querySelector('.st-mode[aria-pressed="true"]')?.focus({ preventScroll: true });
      } },
    }, h('b', title), h('span', count));
    return h('div.st-modes', { role: 'group', 'aria-label': t('studio.mode') },
      tab(false, t('studio.mode.pixel'), `${d.drawn}/${d.total}`),
      d.hostRaws ? tab(true, t('studio.mode.host'), `${d.hostDrawn}/3`) : null);
  }

  upload(asset, text, busy, frame = null) {
    const { h, studio } = this;
    const input = h('input', { type: 'file', accept: 'image/*', hidden: true, on: { change: () => {
      if (input.files[0]) studio.replaceArt(asset, { file: input.files[0], frame: frame?.() });
    } } });
    return h('span.st-upload', input, h('button.chip.mini', { type: 'button', disabled: busy, on: { click: () => input.click() } }, text));
  }

  canDraw(d) {
    return this.studio.backends.some((b) => b.id === d.backend && b.ready);
  }

  drawnProp(d, asset, busy) {
    const { h, studio } = this;
    const key = asset === 'host-take' ? 'ticket' : asset === 'host-give' ? 'report' : '';
    if (!key) return null;
    const input = h('input', { type: 'checkbox', checked: !!d.hostProps?.[key], disabled: busy,
      on: { change: async () => {
        input.disabled = true;
        await studio.patch({ hostProps: { [key]: input.checked } });
        if (input.isConnected) {
          input.checked = !!studio.detail?.hostProps?.[key];
          input.disabled = studio.busy();
        }
      } } });
    return h('label.st-check.st-embedded', input, t(key === 'ticket' ? 'studio.prop.ticket' : 'studio.prop.report'));
  }

  frameTools(r, busy, blocked, repair) {
    if (!r.file || !(r.frames > 1)) return null;
    const { h, studio } = this;
    const key = studio.detail.id + ':' + r.asset;
    const portrait = r.asset === 'portrait';
    const labels = Array.from({ length: r.frames }, (_, i) => portrait ? t(`studio.face.${i + 1}`) : t('studio.frame.n', { n: i + 1 }));
    const frame = h('select.st-sel.st-frame', { disabled: busy, 'aria-label': t('studio.frame.which'),
      on: { change: () => choose(frame.value) } },
      labels.map((label, i) => h('option', { value: String(i + 1) }, label)));
    const draw = h('button.chip.mini.st-frame-draw', { type: 'button', disabled: blocked,
      on: { click: () => repair([r.asset], Number(frame.value)) } });
    const tiles = labels.map((label, i) => {
      const tile = h('button.st-tile', { type: 'button', title: label, 'aria-label': label, disabled: busy,
        on: { click: () => choose(String(i + 1)) } });
      tile.style.backgroundImage = `url("${studio.file(r.file)}")`;
      tile.style.backgroundSize = portrait ? '300% 300%' : '300% 200%';
      tile.style.backgroundPosition = `${(i % 3) * 50}% ${Math.floor(i / 3) * (portrait ? 50 : 100)}%`;
      return tile;
    });
    const choose = (value) => {
      frame.value = value;
      this.frames.set(key, value);
      tiles.forEach((tile, i) => tile.setAttribute('aria-pressed', String(i === frame.selectedIndex)));
      draw.textContent = t('studio.frame.draw', { n: value });
    };
    choose(this.frames.get(key) || '1');
    const older = r.history.slice(1);
    const version = h('select.st-sel', { disabled: busy, 'aria-label': t('studio.frame.from') },
      older.map((rev) => h('option', { value: String(rev.version) }, t('studio.version', { n: rev.version }))));
    const content = h('div.st-frame-body',
      h('p.st-dim', t('studio.frame.order')),
      h('div.st-tiles', { role: 'group', 'aria-label': t('studio.frame.which') }, tiles),
      frame, draw, this.upload(r.asset, t('studio.frame.use'), busy, () => Number(frame.value)),
      older.length ? h('div.st-history', version,
        h('button.chip.mini.st-frame-restore', { type: 'button', disabled: busy, on: { click: () => {
          studio.replaceArt(r.asset, { version: Number(version.value), frame: Number(frame.value) });
        } } }, t('studio.frame.restore'))) : null);
    const tools = h('details.st-frame-tools', studio.fold('frames-' + r.asset, false),
      h('summary', t('studio.frame.edit')), content);
    tools.addEventListener('toggle', () => {
      if (!tools.isConnected || !tools.open || !tools.contains(document.activeElement)) return;
      tools.scrollIntoView({ block: 'nearest' });
    });
    return tools;
  }

  plan(d, busy) {
    const { h, studio } = this;
    const host = this.isHost(d);
    const missing = host ? 3 - d.hostDrawn : d.total - d.drawn;
    const ready = this.canDraw(d);
    const hasRef = !!(d.sheet.refs?.length || d.hostDrawn || d.drawn || d.cutin || d.ultimate);
    const action = host ? 'ultimate' : 'quick';
    const use = studio.getHost() === d.id;
    const go = h('button.chip.st-generate', { type: 'button', disabled: busy || !ready || !hasRef, on: { click: () => studio.run({ action }) } },
      host ? t('studio.host.draw', { n: missing }) : t('studio.quick.draw', { n: d.quickCount }));
    return h('section.st-plan',
      h('div.st-plan-copy',
        h('b', host ? t('studio.host.title') : missing ? t('studio.quick.title', { n: missing, count: d.quickCount }) : t('studio.quick.done')),
        h('p.st-dim', host ? t('studio.host.help') : t('studio.quick.help'))),
      h('div.st-row',
        missing ? go : null,
        host ? this.upload('host-sheet', t('studio.host.upload'), busy) : null,
        host && d.ultimate ? h('button.chip.st-apply', { type: 'button', disabled: busy || use, on: { click: () => {
          studio.onHost(d);
          studio.render();
        } } }, use ? t('studio.host.on') : t('studio.host.use')) : null,
        host && d.ultimate && use && studio.previewHost && document.querySelector('#ult-room[data-renderer="webgl2"]') ?
          h('button.chip.st-play', { type: 'button', disabled: busy, on: { click: studio.previewHost } }, t('studio.host.preview')) : null,
        !host ? h('button.chip.mini.st-jump', { type: 'button', on: { click: () => {
          const review = studio.host.querySelector('[data-n="4"]');
          review.open = true;
          const head = studio.host.querySelector('.st-head');
          studio.host.scrollTop += review.getBoundingClientRect().top - studio.host.getBoundingClientRect().top - head.offsetHeight - 8;
        } } }, t('studio.quick.review')) : null),
      missing && (!ready || !hasRef) ? h('small.st-need', !ready ? t('studio.needAi') : t('studio.needRef')) : null,
      missing && ready && hasRef && !d.sheet.refs?.length ? h('small.st-need', t('studio.reuseArt')) : null,
    );
  }

  revisions(r, busy, image) {
    if (!(r.history?.length > 1)) return null;
    const { h, studio } = this;
    const key = studio.detail.id + ':' + r.asset;
    const saved = this.previews.get(key);
    const selected = saved?.latest === r.file ? r.history.find((rev) => rev.version === saved.version) : null;
    if (selected) image.src = studio.file(selected.file);
    const restore = h('button.chip.mini.st-restore', { type: 'button', disabled: busy || !selected, on: { click: () => {
      studio.replaceArt(r.asset, { version: Number(select.value) });
    } } }, t('studio.restore'));
    const select = h('select.st-sel', { disabled: busy, 'aria-label': t('studio.versions'), on: { change: () => {
      const rev = r.history[select.selectedIndex];
      if (select.selectedIndex) this.previews.set(key, { latest: r.file, version: rev.version });
      else this.previews.delete(key);
      image.src = studio.file(rev.file);
      restore.disabled = busy || select.selectedIndex === 0;
    } } }, r.history.map((rev, i) => h('option', { value: String(rev.version), selected: rev === selected }, t(i ? 'studio.version' : 'studio.current', { n: rev.version }))));
    return h('div.st-history', select, restore);
  }

  blinkPreview(d, row, column) {
    const { h } = this;
    if (row.blink == null) return row.file ? h('small.st-dim', t('studio.blink.pending')) : null;
    if (!row.blink) return h('small.st-wrong', t('studio.blink.missing'));
    const canvas = h('canvas', { width: 512, hidden: true });
    let frames, closed = false;
    const draw = () => {
      canvas.getContext('2d').putImageData(closed ? frames.closed : frames.open, -column * 512, 0);
      button.textContent = t(closed ? 'studio.blink.open' : 'studio.blink.close');
    };
    const button = h('button.chip.mini', { type: 'button', hidden: true, on: { click: () => {
      closed = !closed;
      draw();
    } } });
    const status = h('small.st-dim', t('studio.loading'));
    const panel = h('details.st-blink', { on: { toggle: async () => {
      if (!panel.open || frames) return;
      try {
        const { blinkFrames } = await import('./studio-blink.js');
        frames = await blinkFrames(d.ultimate, column);
        canvas.height = frames.open.height;
        draw();
        canvas.hidden = button.hidden = false;
        status.hidden = true;
      } catch {
        frames = null;
        status.textContent = t('studio.blink.error');
      }
    } } }, h('summary', t('studio.blink.preview')), status, canvas, button);
    return panel;
  }

  review(d, busy) {
    const { h, studio } = this;
    const host = this.isHost(d);
    const raws = host ? d.hostRaws : d.raws;
    const { notes, selected } = this.editState(d);
    const ready = this.canDraw(d);
    const blocked = busy || !ready;
    const issues = raws.filter((r) => r.wrong?.length);
    const repair = (assets, frame) => {
      const edits = {};
      for (const asset of assets) {
        const r = raws.find((row) => row.asset === asset);
        edits[asset] = notes[asset]?.trim() || (r.wrong || []).join('\n').slice(0, 600);
      }
      studio.run({ action: host ? 'ultimate' : 'repair', assets, notes: edits, frame });
    };
    const submit = h('button.chip.st-selected', { type: 'button', on: { click: () => repair([...selected]) } });
    function refresh() {
      submit.disabled = blocked || !selected.size;
      // A cut-in set, a portrait or a host set uses one sheet. Motion sheets fit two animations.
      const kinds = [...selected].map((a) => a.split('-')[0]);
      const motions = kinds.filter((k) => k === 'arena').length;
      const count = new Set(kinds.filter((k) => k !== 'arena')).size + Math.ceil(motions / 2);
      submit.textContent = t(selected.size > 1 ? 'studio.repairPlan' : 'studio.repair', { n: selected.size, count });
    }
    refresh();
    const toggle = (warn) => {
      selected.clear();
      if (warn) for (const r of issues) selected.add(r.asset);
      studio.render();
    };
    const grid = h('div.st-grid', { class: host ? 'st-poses' : 'st-pixels' }, raws.map((r, column) => {
      const a = r.asset;
      const name = host ? t('studio.' + a) : a;
      const wrong = (r.wrong || []).filter((line) => !host || !line.startsWith('EYES. WRONG')).map(warning);
      const image = r.file ? h('img', { src: studio.file(r.file), alt: name, loading: 'lazy', on: { click: () => lightbox(image.src, name) } }) : null;
      const note = h('input.st-note', {
        type: 'text', placeholder: t('studio.note.ph'), 'aria-label': name + ' · ' + t('studio.note.ph'),
        maxLength: 600, value: notes[a] || '', disabled: busy, on: { input: (e) => {
          notes[a] = e.target.value;
          if (notes[a].trim()) {
            selected.add(a);
            check.checked = true;
            refresh();
          }
        } },
      });
      const check = h('input', { type: 'checkbox', checked: selected.has(a), disabled: busy, on: { change: () => {
        if (check.checked) selected.add(a);
        else selected.delete(a);
        refresh();
      } } });
      return h('div.st-cell', { dataset: { asset: a }, class: r.wrong?.length ? 'warn' : r.file ? 'ok' : 'empty' },
        h('label.st-part', check, h('b', name)),
        image || h('span.st-placeholder', host ? String(raws.indexOf(r) + 1).padStart(2, '0') : t('studio.notyet')),
        this.revisions(r, busy, image),
        host ? this.blinkPreview(d, r, column) : null,
        host && r.file ? this.drawnProp(d, a, busy) : null,
        wrong.length ? h('small.st-wrong', { title: wrong.join('\n') }, wrong.slice(0, 2).join(' / ')) : null,
        note,
        h('div.st-part-actions',
          h('button.chip.mini.st-redraw', { type: 'button', disabled: blocked, on: { click: () => repair([a]) } }, !r.file ? t('studio.drawOne') : t(r.frames > 1 ? 'studio.redrawAll' : 'studio.redraw')),
          this.upload(a, t('studio.replace'), busy)),
        this.frameTools(r, busy, blocked, repair),
      );
    }));
    return h('div.st-review',
      h('div.st-row.st-select',
        submit,
        issues.length ? h('button.chip.mini', { type: 'button', disabled: busy, on: { click: () => toggle(true) } }, t('studio.issues', { n: issues.length })) : null,
        h('button.chip.mini', { type: 'button', disabled: busy, on: { click: () => toggle(false) } }, t('studio.clear'))),
      grid);
  }
}
