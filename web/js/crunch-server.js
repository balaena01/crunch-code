// OPTIONS → MODELS → CrunchServer (docs/internal/crunch-server.md 7-1): outside AI partners as models. Their doors
// (the name door over `tailscale serve` HTTPS and the IP door on this PC's Tailscale address), the partners (whether
// each comes now, when it came last, from which device), adding one, a new token, switching one off, taking the
// device pin off, taking one off. Read once when it opens and after the user's own change; every other change comes
// from /api/events ({ type: 'crunchserver', view }: main.js onNote → crunchServerFeed) and is drawn at once (while a
// field has the focus: when it lets go). "12 seconds ago" is counted on the page (nothing is read for it).
// A token is in the answer of the request that made it; it is shown here once and kept only in this page's memory,
// until the user closes it (never in localStorage, never sent again).
import { api } from './api.js';
import { t, lang } from './i18n.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

let reveal = null; // { id, label, token }: the token made last, until it is closed
let live = null; // the section on screen: (view) → drawn (crunchServerFeed)
let howtoOpen = false; // "what to write on the partner's side" stays open when the section is drawn again
const setupKind = new Map(); // partner id → the setup text picked on its card (kept when the section is drawn again)

// a 'crunchserver' event of /api/events (main.js onNote): the section on screen draws it at once
export function crunchServerFeed(view) {
  if (live && view && Array.isArray(view.partners)) live(view);
}

const agoText = (at) => {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return t('opt.cs.ago.s', { n: s });
  if (s < 3600) return t('opt.cs.ago.m', { n: Math.round(s / 60) });
  if (s < 86400) return t('opt.cs.ago.h', { n: Math.round(s / 3600) });
  return t('opt.cs.ago.d', { n: Math.round(s / 86400) });
};

export function statusText(st) {
  if (!st) return '';
  if (st.connected) return t('opt.cs.here', { ago: st.lastSeen ? agoText(st.lastSeen) : '' });
  return st.lastSeen ? t('opt.cs.away', { ago: agoText(st.lastSeen) }) : t('opt.cs.never');
}

// say: { ok(message), bad(message) } (a success has no ✗ in front)
function copyButton(text, say) {
  const b = el('button', 'chip mini', t('opt.cs.copy'));
  b.type = 'button';
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      say.ok(t('opt.cs.copied'));
    } catch {
      say.bad(t('opt.cs.copyFailed'));
    }
  });
  return b;
}

// menu: the OptionsMenu (current, flash, onModelsChanged); box: where this draws
export function crunchServerSection(menu, box) {
  let pending = null; // a view that came while a field had the focus
  let clock = null;
  const flash = (m) => menu.flash(m);
  // a line that tells of a success (no ✗ in front), gone after 4 s like flash's
  const done = (m) => {
    const n = menu.note(String(m).replace(/[&<>]/g, ''));
    setTimeout(() => n.remove(), 4000);
  };
  const say = { ok: done, bad: flash };
  const shown = () => menu.isOpen !== false && menu.current === 'models' && box.isConnected;
  const typing = () => box.contains(document.activeElement) && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
  const stop = () => {
    if (live === draw) live = null;
    clearInterval(clock);
  };
  // a view drawn now, or when the field being written in lets go of the focus
  const draw = (v) => {
    if (!shown()) return stop();
    if (typing()) {
      pending = v;
      return;
    }
    pending = null;
    paint(v);
  };
  box.addEventListener('focusout', () =>
    setTimeout(() => {
      if (pending && !typing()) draw(pending);
    }, 0),
  );
  const load = async () => {
    let v;
    try {
      v = await api('GET', '/api/crunch-server');
    } catch (err) {
      if (shown()) box.textContent = t('opt.readFailed', { error: String(err.message) });
      return;
    }
    draw(v);
  };
  live = draw;
  // the partners' "12 seconds ago", counted on the page; "connected" itself comes from the server
  clock = setInterval(() => {
    if (!shown()) return stop();
    for (const s of box.querySelectorAll('[data-seen]')) s.textContent = statusText({ connected: s.dataset.connected === '1', lastSeen: Number(s.dataset.seen) || null });
  }, 15000);
  const act = async (fn) => {
    try {
      const r = await fn();
      if (r && r.token && r.partner) reveal = { id: r.partner.id, label: r.partner.label, token: r.token };
      menu.onModelsChanged();
    } catch (err) {
      flash(err.message);
    }
    load();
  };

  const stateText = (v) => {
    if (!v.on) return t('opt.cs.state.off');
    if (!v.partners.length) return t('opt.cs.state.noPartner');
    if (v.open && v.open.open) return v.open.test ? t('opt.cs.state.test') : t('opt.cs.state.open');
    if (v.reason === 'noTailscale') return t('opt.cs.state.noTailscale');
    return t('opt.cs.state.noDoor');
  };

  const doorRow = (v, key, label, help) => {
    const r = el('div', 'opt-row cs-door');
    const lab = el('div', 'opt-label');
    lab.append(el('b', '', label), el('small', '', help));
    const ctl = el('div', 'cs-door-ctl');
    const box1 = el('input');
    box1.type = 'checkbox';
    box1.checked = !!v.doors[key];
    box1.setAttribute('aria-label', label);
    box1.addEventListener('change', () => act(() => api('PUT', '/api/crunch-server', { doors: { [key]: box1.checked } })));
    ctl.appendChild(box1);
    const d = v.open && v.open[key];
    if (d && d.url) {
      ctl.appendChild(el('code', 'pv-url', d.url));
      if (d.open) ctl.appendChild(copyButton(d.url, say));
      else ctl.appendChild(el('span', 'pv-key', d.error === 'nameTaken' ? t('opt.cs.state.nameTaken') : t('opt.cs.closed')));
    } else if (v.on && v.doors[key]) ctl.appendChild(el('span', 'pv-key', t('opt.cs.closed')));
    r.append(lab, ctl);
    return r;
  };

  const partnerCard = (p) => {
    const st = p.status || {};
    const card = el('div', `pv cs-partner${st.connected && p.enabled ? ' ok' : ''}`);
    card.dataset.partner = p.id;
    const head = el('div', 'pv-head');
    head.append(el('b', '', p.label), el('code', '', p.ref));
    const state = head.appendChild(el('span', `pv-key${st.connected && p.enabled ? ' ok' : ''}`, p.enabled ? statusText(st) : t('opt.cs.off')));
    if (p.enabled) Object.assign(state.dataset, { seen: String(st.lastSeen || ''), connected: st.connected ? '1' : '' });
    card.appendChild(head);
    const facts = [];
    if (p.node) facts.push(t('opt.cs.pinned', { name: p.node.name || p.node.ip }));
    if (st.waiting) facts.push(t('opt.cs.waiting', { n: st.waiting }));
    if (facts.length) card.appendChild(el('div', 'opt-note', facts.join(' · ')));
    const ctl = el('div', 'pv-actions cs-ctl');
    const vis = el('label', 'cs-check');
    const vbox = el('input');
    vbox.type = 'checkbox';
    vbox.checked = !!p.vision;
    vbox.addEventListener('change', () => act(() => api('PATCH', `/api/crunch-server/partners/${p.id}`, { vision: vbox.checked })));
    vis.append(vbox, el('span', '', t('opt.cs.vision')));
    const par = el('select', 'opt-select');
    par.setAttribute('aria-label', t('opt.cs.parallel'));
    for (const n of [1, 2, 3, 4]) {
      const o = el('option', '', t('opt.cs.parallelN', { n }));
      o.value = String(n);
      par.appendChild(o);
    }
    par.value = String(p.parallel || 2);
    par.addEventListener('change', () => act(() => api('PATCH', `/api/crunch-server/partners/${p.id}`, { parallel: Number(par.value) })));
    const ctx = el('input', 'opt-text short');
    Object.assign(ctx, { type: 'number', min: 1000, step: 1000, placeholder: t('opt.cs.contextAuto'), value: p.context || '' });
    ctx.setAttribute('aria-label', t('opt.cs.context'));
    ctx.title = t('opt.cs.context');
    ctx.addEventListener('change', () => act(() => api('PATCH', `/api/crunch-server/partners/${p.id}`, { context: ctx.value ? Number(ctx.value) : null })));
    const tok = el('button', 'chip mini', t('opt.cs.newToken'));
    tok.addEventListener('click', () => {
      if (confirm(t('opt.cs.newTokenConfirm', { label: p.label }))) act(() => api('POST', `/api/crunch-server/partners/${p.id}/token`, {}));
    });
    const onoff = el('button', 'chip mini', p.enabled ? t('opt.cs.disable') : t('opt.cs.enable'));
    onoff.addEventListener('click', () => act(() => api('PATCH', `/api/crunch-server/partners/${p.id}`, { enabled: !p.enabled })));
    ctl.append(vis, par, ctx, tok, onoff);
    if (p.node) {
      const unpin = el('button', 'chip mini', t('opt.cs.unpin'));
      unpin.addEventListener('click', () => act(() => api('PATCH', `/api/crunch-server/partners/${p.id}`, { unpin: true })));
      ctl.appendChild(unpin);
    }
    const rm = el('button', 'chip mini danger', t('opt.cs.remove'));
    rm.addEventListener('click', () => {
      if (confirm(t('opt.cs.removeConfirm', { label: p.label }))) act(() => api('DELETE', `/api/crunch-server/partners/${p.id}`));
    });
    ctl.appendChild(rm);
    card.appendChild(ctl);
    card.appendChild(setupRow(p));
    return card;
  };

  // "Copy the setup text": the first words for the partner's own chat (GET …/setup: the open doors' addresses, never
  // the token). For Muse, or the short text for any other partner; Muse first when its id or name says Muse. Where the
  // page cannot write the clipboard (plain http on the LAN), the text shows in a box to copy by hand
  const setupRow = (p) => {
    const row = el('div', 'pv-actions cs-ctl cs-setup');
    const kind = el('select', 'opt-select');
    kind.setAttribute('aria-label', t('opt.cs.setup.kind'));
    for (const k of ['muse', 'generic']) {
      const o = el('option', '', t(`opt.cs.setup.${k}`));
      o.value = k;
      kind.appendChild(o);
    }
    kind.value = setupKind.get(p.id) || (/muse/i.test(`${p.id} ${p.label}`) ? 'muse' : 'generic');
    kind.addEventListener('change', () => setupKind.set(p.id, kind.value));
    const copy = el('button', 'chip mini', t('opt.cs.setup.copy'));
    copy.title = t('opt.cs.setup.help');
    const box = el('textarea', 'opt-text cs-setup-text');
    Object.assign(box, { readOnly: true, rows: 8, spellcheck: false, hidden: true });
    box.setAttribute('aria-label', t('opt.cs.setup.copy'));
    copy.addEventListener('click', async () => {
      let text = '';
      try {
        text = (await api('GET', `/api/crunch-server/partners/${p.id}/setup?kind=${kind.value}&lang=${lang === 'en' ? 'en' : 'ja'}`)).text;
        await navigator.clipboard.writeText(text);
        box.hidden = true;
        done(t('opt.cs.setup.copied'));
      } catch (err) {
        if (!text) return flash(String(err.message || err));
        box.value = text;
        box.hidden = false;
        box.focus();
        box.select();
        flash(t('opt.cs.setup.manual'));
      }
    });
    row.append(kind, copy, box);
    return row;
  };

  const tokenBox = () => {
    const b = el('div', 'pv cs-token');
    b.appendChild(el('div', 'pv-head')).append(el('b', '', t('opt.cs.token.title', { label: reveal.label })));
    const line = el('div', 'pv-actions');
    const field = el('input', 'opt-text');
    Object.assign(field, { type: 'text', readOnly: true, value: reveal.token, spellcheck: false, autocomplete: 'off' });
    field.setAttribute('aria-label', t('opt.cs.token.title', { label: reveal.label }));
    const close = el('button', 'chip mini', t('opt.cs.token.hide'));
    close.addEventListener('click', () => {
      reveal = null;
      load();
    });
    line.append(field, copyButton(reveal.token, say), close);
    b.append(line, el('div', 'opt-note', t('opt.cs.token.note')));
    return b;
  };

  // "Add an autonomous agent": its title on a line of its own, then the fields (short samples, so they are never cut
  // on a phone), and the id's rule on a line under them
  const addForm = () => {
    const f = el('div', 'pv-add cs-add');
    f.appendChild(el('span', 'cs-add-title', t('opt.cs.add')));
    const id = el('input', 'opt-text short');
    Object.assign(id, { type: 'text', placeholder: t('opt.cs.idShort'), maxLength: 32, spellcheck: false, autocomplete: 'off' });
    id.setAttribute('aria-label', t('opt.cs.id'));
    const name = el('input', 'opt-text short');
    Object.assign(name, { type: 'text', placeholder: t('opt.cs.name'), maxLength: 40 });
    name.setAttribute('aria-label', t('opt.cs.name'));
    const vis = el('label', 'cs-check');
    const vbox = el('input');
    vbox.type = 'checkbox';
    vis.append(vbox, el('span', '', t('opt.cs.vision')));
    const go = el('button', 'chip mini', t('opt.cs.addBtn'));
    go.addEventListener('click', () => act(() => api('POST', '/api/crunch-server/partners', { id: id.value.trim().toLowerCase(), label: name.value.trim(), vision: vbox.checked })));
    f.append(id, name, vis, go, el('small', 'cs-add-help', t('opt.cs.idHelp')));
    return f;
  };

  const howto = (v) => {
    const base = (v.open && ((v.open.name && v.open.name.open && v.open.name.url) || (v.open.ip && v.open.ip.open && v.open.ip.url))) || 'https://<this PC>.<tailnet>.ts.net:8443';
    const d = el('details', 'cs-howto');
    d.open = howtoOpen;
    d.addEventListener('toggle', () => (howtoOpen = d.open));
    d.appendChild(el('summary', '', t('opt.cs.howto')));
    d.appendChild(el('div', 'opt-note', t('opt.cs.howto.http')));
    d.appendChild(el('pre', 'cs-code', [`GET  ${base}/v1/jobs/next?wait=30          (full=1: ${t('opt.cs.howto.fullWord')})`, `     Authorization: Bearer <${t('opt.cs.token.word')}>`, `POST ${base}/v1/jobs/<job>/events  {"seq":1,"events":[{"type":"text","text":"…"}]}`, `POST ${base}/v1/jobs/<job>/done    {"finish_reason":"stop"}`, `GET  ${base}/v1/jobs/<job>/full`].join('\n')));
    // the JSON-only answers and the conversation sent in parts (server/crunch-server/relay.js publicJob)
    d.appendChild(el('div', 'opt-note', t('opt.cs.howto.json')));
    d.appendChild(el('div', 'opt-note', t('opt.cs.howto.mcp')));
    d.appendChild(el('pre', 'cs-code', JSON.stringify({ type: 'http', url: `${base}/mcp`, headers: { Authorization: `Bearer <${t('opt.cs.token.word')}>` } }, null, 2)));
    // the worker's rule we recommend (the same words end each request's system message: relay.js PARTNER_NOTE)
    d.appendChild(el('div', 'opt-note', t('opt.cs.howto.rules')));
    // a message of the partner's own (server/crunch-server/home.js): to its own session, a turn starts there
    d.appendChild(el('div', 'opt-note', t('opt.cs.howto.send')));
    d.appendChild(el('pre', 'cs-code', [`POST ${base}/v1/messages`, `     Authorization: Bearer <${t('opt.cs.token.word')}>`, `     {"text":"…","files":[{"name":"notes.md","mime":"text/markdown","data":"<base64>"}]}`].join('\n')));
    return d;
  };

  const paint = (v) => {
    box.textContent = '';
    box.appendChild(el('div', 'opt-note', t('opt.cs.about')));
    const onRow = el('div', 'opt-row');
    const lab = el('div', 'opt-label');
    lab.append(el('b', '', t('opt.cs.on')), el('small', '', t('opt.cs.onHelp')));
    const sw = el('input');
    sw.type = 'checkbox';
    sw.checked = !!v.on;
    sw.setAttribute('aria-label', t('opt.cs.on'));
    sw.addEventListener('change', () => act(() => api('PUT', '/api/crunch-server', { on: sw.checked })));
    onRow.append(lab, sw);
    box.appendChild(onRow);
    box.appendChild(el('div', `opt-note cs-state${v.open && v.open.open ? ' ok' : ''}`, stateText(v)));
    if (v.open && v.open.test) {
      if (v.open.name && v.open.name.url) box.appendChild(el('code', 'pv-url', v.open.name.url));
    } else if (v.on) {
      box.appendChild(doorRow(v, 'name', t('opt.cs.doorName'), t('opt.cs.doorNameHelp', { port: v.namePort })));
      box.appendChild(doorRow(v, 'ip', t('opt.cs.doorIp'), t('opt.cs.doorIpHelp')));
    }
    if (reveal) box.appendChild(tokenBox());
    for (const p of v.partners) box.appendChild(partnerCard(p));
    box.appendChild(addForm());
    if (v.partners.length) box.appendChild(howto(v));
  };

  box.textContent = t('opt.models.loading');
  load();
}
