// ── the composer's extras: attachments, the input's drafts, voice input, the composer at rest on a phone ──
// Moved from main.js (Issue #8, stage M3). What ran when main.js loaded (the attachments and the voice made, the
// listeners on the input, the file button, the drop and the paste, the slash menu) is in initComposerExtras(), which
// main.js calls where that code was, in the same order. main.js gives it the objects and functions it made; the
// moved code uses them by the same names. main.js reads attachments and voice from here.
import { $ } from './dom.js';
import { t } from './i18n.js';
import { C } from './theme.js';
import { ic } from './icons.js';
import { Attachments } from './attachments.js';
import { Voice } from './voice.js';
import { SlashMenu } from './slash.js';
import { toast } from './toast.js';
import { focusId, serverVision, queueEditId } from './app-state.js';

// main.js's objects and functions (initComposerExtras)
let drafts = null;
let sfx = null;
let fx = null;
let mobile = null;
let bar = null;
let paintInputHint = null;
let pushPrompt = null;
let hub = null;
let gmTodo = null;
let root = null;
let composer = null;
let arena = null;
let onSlashAction = null;
// made in initComposerExtras
export let attachments = null;
export let voice = null;
let composerEl = null; // the composer (.composer)

// main.js calls this once, where this code ran when it loaded (after the session tabs and GameMaster's TODO are made)
export function initComposerExtras(deps) {
  ({ drafts, sfx, fx, mobile, bar, paintInputHint, pushPrompt, hub, gmTodo, root, composer, arena, onSlashAction = null } = deps);
  // ── attachments ───────────────────────────────────────────────────────
  attachments = new Attachments({
    notify: (msg) => toast(msg, C.red),
    onAdded: (item) => {
      const r = $('chips').getBoundingClientRect();
      fx.burst(r.left + Math.min(r.width, 40), r.top + 10, { count: 26, colors: [C.lemon, C.cyan, '#fff'], speed: 300, life: 0.6 });
      const n = attachments.count;
      fx.text(r.left + 40 + n * 70, r.top - 8 - (n % 2) * 18, item.kind === 'image' ? 'PHOTO GET!' : item.kind === 'todo' ? 'QUEST SET!' : 'ITEM GET!', { color: C.lemon, size: 16 });
      if (item.kind === 'image') {
        sfx.shutter();
        const sv = hub.get(focusId);
        if (sv ? !sv.modelVision : !serverVision) toast(t('main.toast.noVision', { model: sv ? sv.modelLabel : t('main.toast.thisModel') }));
      } else sfx.pickup();
    },
    onChange: (items) => {
      const box = $('chips');
      box.innerHTML = '';
      items.forEach((it, i) => {
        const chip = document.createElement('span');
        chip.className = 'chip-att';
        if (it.kind === 'todo' || it.kind === 'reply') {
          const reply = it.kind === 'reply';
          const ask = reply || it.todoKind === 'ask';
          // GameMaster's TODO item (gm-todo.js): its mark, its words, TODO (or the question's ?), ×
          chip.classList.add('chip-todo');
          if (ask) chip.classList.add('ask');
          // (its words cut shorter than a file's name: two tags fit beside the buttons; the whole text is its tooltip)
          chip.innerHTML = `${ic(ask ? 'question' : 'scroll')}<span></span><small></small>`;
          chip.querySelector('span').textContent = reply || it.name.length <= 14 ? it.name : `${it.name.slice(0, 13)}…`;
          chip.querySelector('small').textContent = t(reply ? 'ask.card.replyChip' : ask ? 'gmaster.todo.tag.ask' : 'gmaster.todo.tag.later');
          chip.title = reply ? it.question + '\n' + it.name : it.name;
          if (reply) chip.classList.add('chip-reply');
          const x = document.createElement('button');
          x.type = 'button';
          x.textContent = '×';
          x.title = reply ? t('ask.card.removeReply', { answer: it.name }) : t('gmaster.todo.tag.remove');
          x.setAttribute('aria-label', x.title);
          x.addEventListener('click', () => attachments.remove(i));
          chip.appendChild(x);
          box.appendChild(chip);
          return;
        }
        if (it.kind === 'image') {
          const img = document.createElement('img');
          img.src = it.dataUrl;
          img.alt = '';
          chip.appendChild(img);
        } else chip.appendChild(document.createTextNode('📄'));
        const name = document.createElement('span');
        name.textContent = it.name.length > 22 ? `${it.name.slice(0, 21)}…` : it.name;
        chip.appendChild(name);
        const meta = document.createElement('small');
        meta.textContent = it.kind === 'image' ? `${it.w}×${it.h}` : `${it.lines}L`;
        chip.appendChild(meta);
        const x = document.createElement('button');
        x.textContent = '×';
        x.title = t('main.att.remove');
        x.addEventListener('click', () => attachments.remove(i));
        chip.appendChild(x);
        box.appendChild(chip);
      });
      gmTodo.sync({ draftChanged: true }); // Update selected rows together with their attachment chips.
      deps.syncReplies?.(items);
      // a phone's composer: a file wakes it; the last one taken off lets it rest (after the tap: composerRest)
      if (items.length) setTimeout(() => wakeComposer(), 0);
      else setTimeout(() => composerRest(), 650);
    },
  });
  $('btn-attach').addEventListener('click', () => !studioLocked() && $('file-input').click());
  $('file-input').addEventListener('change', (e) => {
    if (!studioLocked()) attachments.addFiles(e.target.files);
    e.target.value = '';
  });
  try {
    for (const [id, text] of Object.entries(JSON.parse(localStorage.getItem(DRAFTS_KEY) || '{}'))) if (typeof text === 'string' && text.trim()) drafts.set(id, { text, items: [] });
  } catch {
    /* none kept */
  }
  $('input').addEventListener('input', () => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => stashDraft(focusId), 400);
  });
  window.addEventListener('pagehide', () => stashDraft(focusId));
  composerEl = document.querySelector('.composer');
  composerEl.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files') || studioLocked()) return;
    e.preventDefault();
    dragDepth++;
    composerEl.classList.add('dragging');
  });
  composerEl.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    if (studioLocked()) e.dataTransfer.dropEffect = 'none'; // the studio: no drop here (and the browser opens nothing)
  });
  composerEl.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) composerEl.classList.remove('dragging');
  });
  composerEl.addEventListener('drop', (e) => {
    dragDepth = 0;
    composerEl.classList.remove('dragging');
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    if (!studioLocked()) attachments.addFiles(e.dataTransfer.files);
  });
  // pasted files / screenshots attach instead of triggering the text PASTE BOMB
  document.querySelector('.input-wrap').addEventListener(
    'paste',
    (e) => {
      const files = e.clipboardData && e.clipboardData.files;
      if (!files || !files.length) return;
      e.preventDefault();
      e.stopPropagation();
      if (!studioLocked()) attachments.addFiles(files);
    },
    true,
  );

  // ── voice input ───────────────────────────────────────────────────────
  voice = new Voice({
    onInterim: (text) => {
      const b = $('voice-bubble');
      b.hidden = !text;
      b.textContent = text ? `🎙 ${text}` : '';
    },
    onFinal: (text) => {
      if (!text) return;
      composer.voiceLine(text);
      const r = $('btn-voice').getBoundingClientRect();
      fx.burst(r.left + r.width / 2, r.top, { count: 30, colors: [C.mint, C.cyan, '#fff'], speed: 320, life: 0.6 });
    },
    onLevel: (level) => {
      $('btn-voice').style.setProperty('--lvl', level.toFixed(3));
      const now = performance.now();
      if (level > 0.18 && now - lastVoiceKick > 120) {
        lastVoiceKick = now;
        arena.kick(level * 0.6, false);
      }
    },
    onState: (state, detail) => {
      $('btn-voice').classList.toggle('live', state === 'on');
      // a phone's composer wakes while you speak, and rests again when nothing came of it (composerRest)
      if (state === 'on') wakeComposer();
      else setTimeout(() => composerRest(), 0);
      if (state === 'on' || state === 'off') sfx.voiceToggle(state === 'on');
      if (state === 'error') toast(detail === 'not-allowed' ? t('main.voice.denied') : t('main.voice.error', { error: detail }), C.red);
    },
  });
  if (!voice.supported) {
    $('btn-voice').disabled = true;
    $('btn-voice').title = t('main.voice.unsupported');
  }
  $('btn-voice').addEventListener('click', () => {
    sfx.init();
    if (!studioLocked() || voice.on) voice.toggle(); // the studio: the voice can be turned off, not on
  });

  // ── the composer at rest on a phone (style.css .composer.rest) ──────────
  composerEl.classList.toggle('voiceless', !voice.supported); // no voice input: SEND stays in its place
  $('input').addEventListener('pointerdown', () => (inputPressed = true));
  $('input').addEventListener('focus', () => {
    if (!inputPressed) wakeComposer();
  });
  $('input').addEventListener('click', () => {
    inputPressed = false;
    setTimeout(wakeComposer, 0);
  });
  document.addEventListener(
    'pointerup',
    () => {
      if (!inputPressed) return;
      // the finger slid away (no click on the input): wake when the input has the focus anyway
      setTimeout(() => {
        if (!inputPressed) return;
        inputPressed = false;
        if (document.activeElement === $('input')) wakeComposer();
      }, 120);
    },
    true,
  );
  $('input').addEventListener('input', () => $('input').value && wakeComposer());
  // "/" at the start of the input: built-in commands and the skills this session can call (slash.js; server/skills/command.js)
  new SlashMenu({
    input: $('input'),
    host: $('input').closest('.input-wrap'),
    session: () => focusId,
    model: () => {
      const sv = hub.get(focusId);
      return (sv && sv.modelRef) || '';
    },
    touch: () => mobile.touch,
    canWorkflow: () => {
      const sv = hub.get(focusId);
      return !!(sv && sv.kind !== 'gm' && sv.kind !== 'skill' && sv.kind !== 'character' && sv.kind !== 'review');
    },
    onAction: onSlashAction,
  });
  $('input').addEventListener('blur', () => {
    setTimeout(() => {
      if (performance.now() - composerTouchAt < 600) return; // a composer button was tapped: stay as it is
      composerRest();
    }, 250);
  });
  composerEl.addEventListener('pointerdown', () => (composerTouchAt = performance.now()), true);
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!mobile.touch || composerEl.contains(e.target)) return;
      setTimeout(() => composerRest(), 0); // after the input has lost its focus
    },
    true,
  );
  $('btn-mic').addEventListener('click', () => {
    sfx.init();
    if (!studioLocked() || voice.on) voice.toggle(); // the voice turns on: the composer wakes (voice onState)
  });
}

// the character studio (studio.js) and GM Audit/Review sessions (review-lock.js) lock the input box:
// no files, no drop, no voice while html.studio-mode or html.review-mode is on
export const studioLocked = () => root.classList.contains('studio-mode') || root.classList.contains('review-mode');
// the input's draft per session: what is typed (and the files attached) stays with its session, and a switch puts
// the other session's own draft in the box (focusSession). The text also stays over a reload (localStorage, the 30
// newest sessions); the files only on this page. Sending empties the session's draft.
const DRAFTS_KEY = 'crunch:drafts';
function keepDrafts() {
  while (drafts.size > 30) drafts.delete(drafts.keys().next().value);
  const keep = {};
  for (const [id, d] of drafts) if (d.text.trim()) keep[id] = d.text.slice(0, 20000);
  try {
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(keep));
  } catch {
    /* full or private mode: kept on this page only */
  }
}
// the box as it is now becomes session id's draft (an empty box: no draft)
export function stashDraft(id) {
  saveDraft(id, $('input').value, attachments.items);
}
function saveDraft(id, text, items) {
  if (!id) return;
  const had = drafts.has(id);
  drafts.delete(id); // a changed draft moves to the newest place
  if (text.trim() || items.length) drafts.set(id, { text, items: items.slice() });
  keepDrafts();
  if (had !== drafts.has(id)) bar.render(); // the pencil on the session's tab comes or goes
}
// A queue or steer response can arrive after a switch or another edit. Draft copies keep the same item objects.
export function finishBusyDraft(id, submitted, failedText = null) {
  const here = id === focusId;
  const draft = here ? { text: $('input').value, items: attachments.items } : drafts.get(id) || { text: '', items: [] };
  if (failedText !== null) {
    draft.text = [failedText, draft.text].filter(Boolean).join('\n');
    if (here) $('input').value = draft.text;
  } else {
    draft.items = draft.items.filter((item) => !submitted.includes(item));
    if (here) {
      attachments.items = draft.items;
      attachments.onChange(draft.items);
    }
  }
  saveDraft(id, draft.text, draft.items);
}
// session id's draft goes into the box (no draft: the box empties)
export function restoreDraft(id) {
  const d = drafts.get(id);
  $('input').value = d ? d.text : '';
  const items = d ? d.items.slice() : [];
  if (items.length || attachments.count) {
    attachments.items = items;
    attachments.onChange(items);
  }
}
export function dropDraft(id) {
  if (!id || !drafts.delete(id)) return;
  keepDrafts();
  bar.render();
}
let draftTimer = 0;
let dragDepth = 0;

let lastVoiceKick = 0;

// Until you tap the input, a phone's composer takes one line: the input is one line high, a mic stands where SEND
// is, and only the model is shown under it, so the LOG gets the room. It wakes when you tap the input, speak, or
// attach something, and stays awake while there is text, a file, or the voice is on. A tap outside the composer, or
// the input losing focus with nothing in it, puts it back to rest. A running turn still shows STOP.
// A tap on a composer button (FILE, the model…) never makes the buttons move under the finger: losing focus that way
// waits until the tap is over. (composerEl: the composer, declared with the file drop above)
let composerTouchAt = 0;
export function composerRest() {
  const rest = mobile.touch && document.activeElement !== $('input') && !$('input').value.trim() && !attachments.count && !voice.on && !queueEditId; // a queued prompt being fixed keeps it awake
  if (composerEl.classList.contains('rest') === rest) return;
  composerEl.classList.toggle('rest', rest);
  paintInputHint();
  pushPrompt(); // at rest the queued prompts show as their count only
}
const wakeComposer = () => {
  if (!composerEl.classList.contains('rest')) return;
  composerEl.classList.remove('rest');
  paintInputHint();
  pushPrompt();
};
// a tap on the input wakes the composer only after the finger is up: waking moves the input up, and the tap's click
// must not land on the button that comes under the finger (the model, PARTY…). Focus without a finger (a key, a
// script) wakes it at once
let inputPressed = false;
