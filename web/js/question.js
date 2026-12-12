// The choice card: an AI asks the user with choices (server/questions.js; docs/internal/manager-v1.md section Q).
//   questionCard(ev, { onSend })   the card for question.request; onSend(body) → Promise (POST …/question)
//   questionDone(card, ev)         question.resolved: show the answers or keep the unanswered choices read-only
// Everything the AI wrote (questions, options, previews) goes in as text, never as HTML.
// One question with one pick: tapping an option sends at once. Otherwise SEND sends what is picked and written
// (questions left empty go back empty). "Close without answering" is the skip.
import { t } from './i18n.js';
import { ic } from './icons.js';

const SOURCE = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok Build', agent: '', mock: 'MOCK' };
// "(Recommended)" / "（おすすめ）" in a label: shown once, as the card's own mark (the answer keeps the label as it is)
const REC_TEXT = /\s*[(（]\s*(recommended|おすすめ|推奨)\s*[)）]\s*/i; // i18n-ok (what an AI writes, matched; not shown)

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

// who asks: "Claude Code · Opus 5.5", or just the model for our own loop
export function askerOf(ev) {
  const src = SOURCE[ev.source] != null ? SOURCE[ev.source] : '';
  const who = [src, ev.model || ''].filter(Boolean).join(' · ');
  return who || t('ask.card.ai');
}

function head(ev) {
  const h = el('div', 'ask-head');
  h.innerHTML = ic('question', 'ask-ic');
  h.append(el('b', 'ask-who', t('ask.card.from', { who: askerOf(ev) })), el('span', 'ask-state', t(ev.isBlocking === false ? 'ask.card.async' : 'ask.card.wait')));
  return h;
}

export function syncReplyButtons(root, items) {
  const selected = new Map(items.filter((it) => it.kind === 'reply').map((it) => [it.id, it.name]));
  for (const button of root.querySelectorAll('.ask-pick')) {
    button.setAttribute('aria-pressed', String(selected.get(button.dataset.reply) === button.textContent));
  }
}

export function questionCard(ev, { onSend, draft } = {}) {
  const qs = Array.isArray(ev.questions) ? ev.questions : [];
  const card = el('div', 'ask-card');
  card.dataset.id = ev.id;
  card.dataset.state = 'wait';
  card.append(head(ev));
  if (ev.type === 'question.display') {
    card.dataset.state = 'display';
    const canPick = draft && qs.some((q) => !q.secret && q.options?.length);
    card.querySelector('.ask-state').textContent = t(canPick ? 'ask.card.inChat' : 'ask.card.readOnly');
    card.append(el('div', 'ask-reply', t(canPick ? 'ask.card.pickReply' : 'ask.card.replyInChat')));
    // Codex sometimes echoes all questions and choices as plain message text.
    // Compare only the complete text, preserving any distinct context.
    const compact = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const context = compact(ev.title);
    const copies = (bullet) => compact(qs.map((q) => [q.question, ...(q.options || []).map((o, i) =>
      (bullet === null ? (i + 1) + '. ' : bullet) + o.label)].join(' ')).join(' '));
    if (context && !qs.some((q) => context === compact(q.question)) &&
        !['', '- ', '* ', '• ', null].some((mark) => context === copies(mark))) {
      card.append(disclosure(ev.title, 'ask.card.context'));
    }
    showQuestions(card, qs, true, draft?.pick);
    if (canPick) syncReplyButtons(card, draft.items);
    return card;
  }
  if (ev.title) card.append(el('div', 'ask-title ask-text', ev.title));
  const quick = qs.length === 1 && qs[0].kind === 'choice' && !qs[0].multi;
  if (quick) card.append(el('div', 'ask-note', t('ask.card.quick')));
  const fields = new Map(); // question id → { picked: Set, text: () => string }
  let busy = false;
  const err = el('span', 'ask-err');
  const send = async (body) => {
    if (busy || card.dataset.state !== 'wait') return;
    busy = true;
    card.dataset.state = 'sending';
    card.querySelector('.ask-state').textContent = t('ask.card.sending');
    err.textContent = '';
    try {
      await onSend({ id: ev.id, ...body });
    } catch (e) {
      if (card.dataset.state !== 'sending') return; // The stream may have closed the card first.
      card.dataset.state = 'wait';
      card.querySelector('.ask-state').textContent = t(ev.isBlocking === false ? 'ask.card.async' : 'ask.card.wait');
      err.textContent = t('ask.card.error', { msg: String((e && e.message) || e).slice(0, 200) });
    } finally {
      busy = false;
    }
  };
  const answers = () => {
    const out = {};
    for (const [id, f] of fields) {
      const text = f.text();
      if (f.picked.size || text) out[id] = { picked: [...f.picked], ...(text ? { text } : {}) };
    }
    return out;
  };

  for (const q of qs) {
    const box = el('div', 'ask-q');
    box.dataset.id = q.id;
    const meta = el('div', 'ask-qhead');
    if (q.header) meta.append(el('span', 'ask-chip', q.header));
    if (q.multi) meta.append(el('span', 'ask-multi', t('ask.card.multi')));
    if (meta.childNodes.length) box.append(meta);
    box.append(el('div', 'ask-text', q.question));
    if (q.note) box.append(el('div', 'ask-note', q.note));
    const f = { picked: new Set(), text: () => '' };
    fields.set(q.id, f);
    if (q.kind === 'choice' && Array.isArray(q.options) && q.options.length) {
      const opts = el('div', 'ask-opts');
      for (const o of q.options) {
        const wrap = el('div', 'ask-optwrap');
        const b = el('button', 'ask-opt');
        b.type = 'button';
        b.setAttribute('aria-pressed', 'false');
        b.dataset.label = o.label;
        const label = el('b', 'ask-label', (o.rec && o.label.replace(REC_TEXT, ' ').trim()) || o.label);
        b.append(label);
        if (o.rec) b.append(el('i', 'ask-rec', t('ask.card.rec')));
        if (o.description) b.append(el('small', 'ask-desc', o.description));
        b.addEventListener('click', () => {
          if (card.dataset.state !== 'wait') return;
          if (quick) {
            f.picked = new Set([o.label]);
            b.setAttribute('aria-pressed', 'true');
            send({ answers: answers() });
            return;
          }
          if (q.multi) {
            if (f.picked.has(o.label)) f.picked.delete(o.label);
            else f.picked.add(o.label);
          } else f.picked = f.picked.has(o.label) ? new Set() : new Set([o.label]);
          for (const other of opts.querySelectorAll('.ask-opt')) other.setAttribute('aria-pressed', String(f.picked.has(other.dataset.label)));
        });
        wrap.append(b);
        if (o.preview) {
          const pv = el('pre', 'ask-preview', o.preview);
          pv.hidden = true;
          const pb = el('button', 'ask-prevbtn', t('ask.card.preview'));
          pb.type = 'button';
          pb.addEventListener('click', () => {
            pv.hidden = !pv.hidden;
            pb.textContent = t(pv.hidden ? 'ask.card.preview' : 'ask.card.previewHide');
          });
          wrap.append(pb, pv);
        }
        opts.append(wrap);
      }
      box.append(opts);
    }
    // the box to write in: "something else" for a choice, the answer itself for a text or number question
    if (q.kind !== 'choice' || q.other) {
      const lab = el('label', 'ask-other');
      if (q.kind === 'choice') lab.append(el('span', 'ask-otherlab', t('ask.card.other')));
      let input;
      if (q.secret) {
        input = el('input', 'ask-input');
        input.type = 'password';
        input.autocomplete = 'off';
        input.placeholder = t('ask.card.secretPh');
      } else if (q.kind === 'number') {
        input = el('input', 'ask-input');
        input.type = 'number';
        for (const k of ['min', 'max', 'step']) if (q[k] != null) input[k] = String(q[k]);
        if (q.value != null) input.value = String(q.value);
        if (q.min != null && q.max != null) lab.append(el('span', 'ask-range', `${t('ask.card.range', { min: q.min, max: q.max })}${q.unit ? ` ${q.unit}` : ''}`));
      } else {
        input = el('textarea', 'ask-input');
        input.rows = 1;
        input.placeholder = q.placeholder || t('ask.card.textPh');
      }
      input.maxLength = 4000;
      // Enter in a one-line box sends; Shift+Enter makes a new line in the text box
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          send({ answers: answers() });
        }
      });
      lab.append(input);
      f.text = () => String(input.value || '').trim();
      box.append(lab);
    }
    card.append(box);
  }

  const acts = el('div', 'ask-acts');
  if (!quick || qs[0].other) {
    const go = el('button', 'ask-send', t('ask.card.send'));
    go.type = 'button';
    go.addEventListener('click', () => send({ answers: answers() }));
    acts.append(go);
  }
  const skip = el('button', 'ask-skip', t('ask.card.skip'));
  skip.type = 'button';
  skip.addEventListener('click', () => send({ skip: true }));
  acts.append(skip, err);
  card.append(acts);
  card._questions = qs;
  return card;
}

// Use only the public questions, never form values (they may contain unsent or secret text).
function disclosure(text, key) {
  const details = el('details', 'ask-details');
  details.append(el('summary', '', t(key)), el('div', 'ask-text', text));
  return details;
}

function showQuestions(card, qs, display = false, pick) {
  for (const [index, q] of qs.entries()) {
    const box = el('div', 'ask-q');
    const text = String(q.question || '').trim();
    // Prefer the actual question. Keep the rest verbatim, even for old LOG entries.
    const end = display && text.length > 110 ? text.search(/[?？]/) : -1;
    const split = end >= 0 && end < 110 ? end + 1 : 0;
    const long = display && text.length > 110;
    const prefix = !long ? text : split ? text.slice(0, split) : Array.from(text).slice(0, 90).join('');
    const summary = long && !split ? prefix + '…' : prefix;
    box.append(el('div', 'ask-text', summary));
    if (q.note) box.append(el('div', 'ask-note', q.note));
    if (long) box.append(disclosure(text.slice(prefix.length).trim(), 'ask.card.details'));
    if (!q.secret && display && q.options?.length) {
      const list = el('ol', 'ask-read-options');
      for (const o of q.options) {
        const row = el('li');
        if (pick) {
          const b = el('button', 'ask-pick', o.label);
          b.type = 'button';
          b.dataset.reply = JSON.stringify([card.dataset.id, index]);
          b.addEventListener('click', () => pick(b.dataset.reply, summary, o.label));
          row.append(b);
        } else row.textContent = o.label;
        list.append(row);
      }
      box.append(list);
    } else if (!q.secret) {
      for (const o of q.options || []) box.append(el('div', 'ask-note', o.description ? `• ${o.label} — ${o.description}` : `• ${o.label}`));
    }
    card.append(box);
  }
}

export function questionDone(card, ev) {
  if (!card) return;
  const qs = card._questions || [];
  const answered = ev.how === 'answered' && qs.some((q) => {
    const a = ev.answers && ev.answers[q.id];
    return a && (a.text || a.picked?.length);
  });
  const how = answered ? 'answered' : ev.how === 'chat' && ev.text ? 'chat' : ev.how === 'skipped' ? 'skipped' : 'aborted';
  card.dataset.state = how;
  const state = card.querySelector('.ask-state');
  if (state) state.textContent = t(`ask.done.${how}`);
  for (const n of [...card.children]) if (!n.classList.contains('ask-head') && !n.classList.contains('ask-title')) n.remove();
  if (how === 'aborted' || how === 'skipped') return showQuestions(card, qs);
  const list = el('div', 'ask-sum');
  if (how === 'chat') list.append(el('div', 'ask-line', ev.text));
  else {
    for (const q of qs) {
      const a = ev.answers && ev.answers[q.id];
      const line = el('div', 'ask-line');
      line.append(el('span', 'ask-lq', q.header || q.question), el('span', 'ask-arrow', '→'));
      const said = a ? [...(a.picked || []), ...(a.text ? [a.text === '(hidden)' ? t('ask.done.hidden') : a.text] : [])].join(', ') : '';
      line.append(el('span', a ? 'ask-la' : 'ask-la none', said || t('ask.done.none')));
      list.append(line);
    }
  }
  if (list.childNodes.length) card.append(list);
}
