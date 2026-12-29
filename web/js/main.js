import { toVar } from './theme.js';
import { Sfx } from './audio.js';
import { initMusic } from './music.js';
import { FX } from './fx.js';
import { Economy, cardLevel, streakMult, streakFloor } from './economy.js';
import { Composer } from './composer.js';
import { Arena } from './arena.js';
import { Transcript, flushText } from './transcript.js';
import { api, readSSE } from './api.js';
import { SessionHub, SessionBar, Switcher, STATES, isRunning } from './sessions.js';
import { GroupMenu } from './group-menu.js';
import { OptionsMenu } from './settings.js';
import { NewSessionDialog, ModelMenu } from './newsession.js';
import { GmUi, kidsLine, heldLine, noticeStatus } from './gm.js';
import { CrewMenu } from './crew.js';
import { Grimoire } from './grimoire.js';
import { Guild } from './guild.js';
import { UsagePanel, windowName as usageWindow, fmtWhen as usageWhen } from './usage.js';
import { PermissionMenu } from './permission.js';
import { replayTurn } from './replay.js';
import { thumbnail } from './attachments.js';
import './voice.js';
import { C, TIERS, fmt, fmtBig, fmtMult, estimateTokens, rarityOf, argsLabel, registerCard } from './theme.js';
import { EquipStore, EquipMenu, paintEquipChip } from './equipments.js';
import { t, applyStatic } from './i18n.js';
import { PartySelect, PARTY_DEMO } from './party.js';
import { showPopover, hidePopover, closeOnOutside, openPopover } from './popover.js';
import { OrchMenu, WorkerLog, SWARM, LAB, orchLevel } from './orch.js';
import { openLabSetup, openLabDetail, notifyLabEvent, downloadLabReport, adoptLabBranch } from './lab-ui.js';
import './radar.js';
import { startIconizer, plain, ic } from './icons.js';
import { Kujira } from './kujira.js';
import { Mobile } from './mobile.js';
import { DiffView } from './diffview.js';
import { startMarquee } from './marquee.js';
import { Heat } from './heat.js';
import { setLook, lookStage, stagesOff } from './look.js';
import { scoreOf, restoreAt, MAX_COLOR, gainOf } from './battle-core.js';
import { rankOf } from './progress-core.js';
import { startPushPresence, onNotificationOpen } from './push.js';
import { CutIn } from './cutin.js';
import { refusalText } from './relics.js';
import { SwarmBoard, swarmRecoveryCard } from './swarm.js';
import { LabBoard, buildLabDemoScript } from './lab-board.js';
import { onLogClick as onSavePointClick } from './savepoint.js';
import { openRewindModal, onRewindClick, rewindBanner, syncRewindBanners } from './rewind.js';
import { BtwPanel, parseBtwCommand, canBtwSession, toolPolicyForSession } from './btw.js';
import { openWorkflowPicker, parseWorkflowCommand } from './workflow-ui.js';
import { ReviewLockBar } from './review-lock.js';
import { lightbox } from './media.js';
import { Studio } from './studio.js';
import { castFor } from './faces.js';
import './hazard.js';
import { CrossBoss } from './xboss.js';
import { RulesReview } from './rules-review.js';
import { SkillSmithUI } from './skill-smith.js';
import { Casino } from './casino.js';
import './slash.js';
import { SetupGuide } from './setup.js';
import { GmCards } from './gm-cards.js';
import './gm-tool-names.js';
import { GmTodo, waitCount } from './gm-todo.js';
import { RestartUi } from './restart.js';
import { updateUi } from './update.js';
import { StorageBar } from './storage-bar.js';
import { TailnetPanel } from './tailnet.js';
import { BookmarksUi } from './bookmarks.js';
import { Splitter } from './split.js';
import { orchConfig, setOrchConfig, charList, setCharList, busy, setBusyState, focusId, setFocusId, streamCtl, setStreamCtl, abortCtl, setAbortCtl, model, setModel, setServerVision, turn, setTurn, settings, setSettings, appShake, setAppShake, setLastCelebration, logPage, setLogPage, recPage, setRecPage, setLastScore, queueEditId, setQueueEditId, catchingUp, setCatchingUpState } from './app-state.js';
import { $ } from './dom.js';
import { toast } from './toast.js';
import { initProgress, quest } from './quest-log.js';
import { initShopPanel, renderShop, refreshShopBadge, openShop } from './shop-panel.js';
import { initRecordsPanel, onGoal, goalsAway, goalNudge, renderRecords, openRecords } from './records-panel.js';
import { initComposerExtras, attachments, voice, studioLocked, stashDraft, restoreDraft, dropDraft, finishBusyDraft, composerRest } from './composer-extras.js';
import { initBossUi, encExplain, encMore, encounter, bossOf, toolShown, toolAndTarget, openEncounter, nativeModalOpen, closeEncounter, hazard, onExplain, hideEncounter } from './boss-ui.js';
import { initPartyUi, loadOrchConfig, updateOrchChip, pickOrch, toggleOrchMenu, openPartyGate, fetchPartyGate, openRulesReview, fetchRulesGate, tapPlanner, orchEvent, openWorkerFromMember, paintCrewSoon, openCrewMember } from './party-ui.js';
import { initKnobs, pickPermission, paintKnob, turnKnob, turnLever, dial } from './knobs.js';
import { initCelebrate, initDemo, celebrate, flyCoins, arenaCenter, demoBot, hudTarget, showBanner, pickStyles, payoutFinale, hud, hudInView, hudFrame, runDemo } from './celebrate.js';

// no emoji on screen: every one the UI writes is drawn as one of our pixel icons (icons.js)
startIconizer(document.body);

// fill the static markup (index.html data-i18n*) before anything reads or replaces it
applyStatic();

const root = document.documentElement;
const appEl = document.getElementById('app');

const sfx = new Sfx();
const fx = new FX($('fx'));
const econ = new Economy();
const transcript = new Transcript($('transcript'));
// an answer from a choice card in the LOG (web/js/question.js) → the session it belongs to (server/questions.js)
transcript.onQuestion = (sid, body) => api('POST', `/api/sessions/${sid}/question`, body);
transcript.replyDraft = () => {
  if (REPLAY || !focusId || studioLocked()) return null;
  const session = focusId;
  return {
    items: attachments.items,
    pick: (id, question, label) => {
      if (focusId === session && !studioLocked()) attachments.toggleReply(id, question, label);
    },
  };
};
// orchestrator mode: PARTY SELECT, the worker log drawer, and the global orchestrator config
const party = new PartySelect($('party'), {
  sfx,
  fx,
  toast: (msg) => toast(msg, C.lemon),
  onGuild: () => guild.open('heroes'),
  faceOf: (ref) => charList.find((c) => c.id === castFor(settings.cast, settings.mascot, ref)) || null,
  equipInfo: () => ({ list: equipStore.list, max: equipStore.max, session: (hub.get(focusId) || {}).equipments || [] }),
  onStarted: ({ tasks }) => {
    celebrate(3, 'RAID START!', { kind: 'raid', color: C.lemon, sub: t('party.start.sub', { n: tasks }) });
  },
});
// GUILD: hero stats and the orchestrator editors (profiles, policy, task types, workflows, settings)
// the installed equipment (GUILD → EQUIPMENTS) and the card looks it brings
const equipStore = new EquipStore();
const guild = new Guild($('guild'), {
  equipStore,
  // GUILD → WORKFLOWS → "Start a PARTY with this workflow": the lever on (a RAID) with that workflow picked; the next
  // instruction starts the RAID
  onUseWorkflow: async (id) => {
    guild.close();
    await pickOrch({ enabled: true, kind: 'raid', workflowId: id });
    $('input').focus();
  },
  onRunPipelineWorkflow: (wf) => {
    guild.close();
    if (wf && wf.id) launchWorkflowUi({ workflowId: wf.id, forceModal: true });
  },
  onOpenExtensions: () => {
    guild.close();
    options.open('extensions');
  },
  sfx,
  toast: (msg, color) => toast(msg, color || C.lemon),
  getSession: () => hub.get(focusId),
  getSessionHub: () => hub,
  openSession: (id) => focusSession(id),
  getMascot: () => settings.mascot || 'kujira',
  setMascot: (id) => setMascot(id),
  getHost: () => settings.tavernHost || 'kujira',
  setHost: setTavernHost,
  getCast: () => settings.cast || {},
  setCast: (key, id) => setCast(key, id),
  onChanged: (kind, value) => {
    if (kind === 'config' && value && typeof value === 'object') setOrchConfig({ ...orchConfig, ...value });
    if (kind === 'characters' && value && Array.isArray(value.characters)) setCharList(value.characters);
  },
});
const workerLog = new WorkerLog($('worker-log'), {
  sfx,
  viewEvent: (v, ev) => viewEvent(v, ev),
  createView: (body, label) => {
    const tr = new Transcript(body);
    tr.sid = focusId; // a worker's pictures come from the same session's folders
    tr.foldWork = false; // (a worker's steps are what its log is opened for: not folded under one line)
    tr.onOpenFile = (x) => diffView.showFile({ sid: tr.sid, ...x }); // (its text files too: the side panel's FILE view)
    tr.onScrollActivity = (active) => arena.noteScroll(active);
    return tr.startAssistant(label);
  },
});

const params = new URLSearchParams(location.search);
let tavern = null;
// dev: ?replay plays web/dev/replay.json; ?raid=demo plays a recorded orchestrator RAID (party arena)
const RAID_DEMO = params.get('raid');
const REPLAY = params.has('replay') || params.has('raid');
const REPLAY_URL = RAID_DEMO ? '/dev/raid-replay.json' : '/dev/replay.json';
econ.replay = REPLAY; // a replay's Cr stay on this page (nothing is sent to the server)
const drafts = new Map(); // session id → its draft in the input: { text, items } (see stashDraft)

// ── settings ──────────────────────────────────────────────────────────
const SETTINGS_KEY = 'adhd-herness:settings:v1'; // old app name kept on purpose: saved progress and settings carry over
const FX_LEVELS = [
  { label: 'FX: FULL', density: 1 },
  { label: 'FX: LITE', density: 0.35 },
  { label: 'FX: CALM', density: 0 },
];
// colorFix: OPTIONS → VISUAL's COLOR ('auto' or a stage 0 … 6), colorOff: the stages the screen does not show (1 … 6,
// look.js; set below, so that an older saved rainbowMax: false still counts)
try {
  setSettings({ ...settings, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') });
} catch {
  /* defaults */
}
// the older RAINBOW MAX switch (rainbowMax: false) becomes RAINBOW MAX turned off
settings.colorOff = stagesOff(settings);
delete settings.rainbowMax;
setLook(settings); // before anything shows a colour stage
const saveSettings = () => {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* non-persistent */
  }
};

// ── HUD, celebrations, demo: celebrate.js ─────────────────────────────
// (it finds the HUD's elements here, where its code was; the economy's events below stay here)
initCelebrate({ econ, fx, sfx, root });

// the server's record (server/progress.js) came: the first one is shown at once (no count-up from 0 on every page
// load); after that the HUD counts up to it as it does for any gain
let progressSeen = false;
econ.on('sync', () => {
  if (!progressSeen) {
    progressSeen = true;
    hud.shown = econ.dopa;
    importOldSave();
  }
  if (!document.hidden) goalsAway();
  refreshShopBadge();
  if (!$('shop').hidden) renderShop();
  if (!$('records').hidden) renderRecords();
});
// a page shown again: the GOALS reached meanwhile get their QUEST line now
document.addEventListener('visibilitychange', () => !document.hidden && econ.ready && goalsAway());

let lastBump = 0;
econ.on('gain', () => {
  const now = performance.now();
  if (now - lastBump < 90) return;
  lastBump = now;
  if (!(settings.fx === 2 && settings.cutin === false)) {
    hudInView().animate([{ transform: 'scale(1.08)' }, { transform: 'scale(1)' }], { duration: 160, easing: 'ease-out' });
  }
  refreshShopBadge();
});

econ.on('levelup', (lv) => {
  const t = hudTarget();
  cutin.show('win', { stage: Number(root.dataset.tier || 0), text: `LV ${lv}` });
  celebrate(lv % 5 === 0 ? 4 : 3, 'LEVEL UP!', { sub: `LV ${lv}`, color: C.mint, x: t.x + 120, y: t.y + 40, kind: 'level', award: 'level', receipt: `level:${lv}` });
  refreshShopBadge();
});

// The progress panel shares its tabs with GmTodo.
// (a background refresh of the LOG already on screen, for a session that does not run, is not a load: the MONITOR
// keeps its idle 0 instead of showing "waiting" for that moment after every turn)
const progress = initProgress({ openGrimoire, isLoading: () => focusLoading === focusId && !focusRefresh });
function clearProgress() {
  // A removal event can leave no open session. Do not keep its TODO tab on screen.
  gmTodo.sync();
  progress.session();
}

// ── arena / composer ──────────────────────────────────────────────────
const phaseEl = $('phase');
let casino = null; // shared by the ARENA and the tavern
const arena = new Arena($('arena'), {
  onCelebrate: (level, title, opts) => celebrate(level, title, opts),
  onPartyClick: () => party.reopen(),
  sfx,
  econ,
  // a tap paid (arena.tapStrike): stage = the TAP RUSH step, so a longer rush throws more coins at the counter
  onReward: (amount, x, y, crit, stage = 0) => {
    battleInput.tap(crit);
    econ.add(amount, 'click');
    if (tavern) tavern.reward(amount, crit);
    else flyCoins(Math.min(14, (crit ? 5 : 1) + stage * 2), { x, y });
  },
  onLoot: ({ amount, x, y, count, color }) => {
    battleInput.loot();
    const r = $('arena').getBoundingClientRect();
    econ.add(amount, 'loot');
    if (tavern) tavern.reward(amount, false);
    else flyCoins(Math.min(14, count), { x: r.left + x, y: r.top + y }, color);
  },
  onScene: (name, info) => {
    phaseEl.textContent = info.label;
    phaseEl.style.setProperty('--c', toVar(info.color));
    phaseEl.animate([{ transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 220, easing: 'cubic-bezier(.2,1.6,.4,1)' });
  },
  onPartyPayout: (total, tier) => payoutFinale(total, tier, undefined, arena.pm?.tally?.turnId),
});
transcript.onScrollActivity = (active) => arena.noteScroll(active);
// A table can cover the current scene while the session and its rewards keep running.
casino = new Casino({
  wrap: $('arena').closest('.arena-wrap'),
  econ,
  sfx,
  enabled: () => !REPLAY && (!!tavern || !settings.arenaOff),
  onPick: (mode) => {
    if (mode === 'tap' && casino.mode === 'tap' && arena.scene === 'clear') arena.setScene('idle');
  },
  onMode: (mode) => {
    arena.hintOver = mode === 'tap' ? null : { tap: `casino.hint.${mode}`, hold: null };
  },
  onTabs: (shown) => (arena.idleTop = shown ? 30 : 0),
  flyCoins: (n, from) => flyCoins(n, from),
  celebrate: (level, title, opts) => celebrate(level, title, { ...opts, table: true }),
  toast: (m) => toast(m, C.orange),
  // the dealer is the mascot (GUILD → CHARACTERS): its face at the table, its cut-ins at the big moments
  mascot: settings.mascot || 'kujira',
  tier: () => Number(root.dataset.tier || 0),
  cutin: (kind, text) => cutin && cutin.show(kind, { stage: Number(root.dataset.tier || 0), text }),
  say: (text) => kujiraSay(text),
  // the table behind the cards and the dealer's sprite are drawn by the arena (arena-idle.js drawCasino)
  scene: (state) => arena.setCasino(state),
  pose: (name) => arena.casinoPose(name),
  burst: (x, y, level) => arena.casinoBurst(x, y, level),
  hasSprite: () => !tavern && !!arena.dealerSprite(),
});
// a few words in a bubble over くじら next to the input (the dealer of the arena's games). Nothing when she is
// not on screen (a phone on another page)
function kujiraSay(text, ms = 2200) {
  const host = $('kujira');
  if (!host || host.hidden || !host.offsetParent || !text) return;
  const old = host.querySelector('.kj-bubble');
  if (old) old.remove();
  const b = document.createElement('div');
  b.className = 'kj-bubble say';
  b.setAttribute('role', 'status');
  b.textContent = text;
  host.appendChild(b);
  kujira.react('peak', ms / 1000);
  setTimeout(() => b.classList.add('out'), ms);
  setTimeout(() => b.remove(), ms + 400);
}

// the character studio at the top of a character session's LOG (studio.js)
const isReviewSession = (s) => !!(s && s.kind === 'review');
const reviewLock = new ReviewLockBar({
  input: $('input'),
  onStop: (id) => stopReviewTurn(id),
});
async function stopReviewTurn(id) {
  if (!id || REPLAY) return;
  try {
    await api('POST', `/api/sessions/${encodeURIComponent(id)}/stop`, {});
  } catch (err) {
    toast(t('main.toast.stopFailed', { error: err.message }), C.red);
  }
}
const studio = new Studio($('studio'), {
  input: $('input'),
  toast: (m) => toast(m, C.orange),
  getMascot: () => settings.mascot || 'kujira',
  onMascot: (id) => setMascot(id),
  getHost: () => settings.tavernHost || 'kujira',
  onHost: setTavernHost,
  previewHost: () => tavern?.previewHost(),
  // a studio action finished: its pictures may be new, so load that character again wherever it shows
  onUpdated: (id) => {
    delete guild.cache.characters;
    loadCharList();
    arena.spriteFor(id, { fresh: true });
    if (id === (settings.mascot || 'kujira')) {
      kujira.loadPortrait(id, { fresh: true });
      cutin.load(id, { fresh: true });
    }
  },
  // a studio action is this session's turn: show it in the LOG and follow it like a sent prompt
  onStarted: (id, turnId, label) => {
    if (id !== focusId || turn) return;
    transcript.el.querySelectorAll('.msg.sys.empty-hint').forEach((n) => n.remove());
    const info = { power: 0, mult: 1, lines: 0 };
    transcript.addUser(label, info, [], { at: Date.now() });
    setBusy(true);
    if (!tavern && !settings.arenaOff) mobile.turnStarted({ auto: !!settings.autoArena });
    attachRun(id, { turnId, startedAt: Date.now(), display: { text: label, info }, model: { label: 'STUDIO' } }, { own: true, info });
  },
  sfx,
});
// 夜汐くじら's cut-ins at the big moments (cutin.js) — or the mascot picked in GUILD → CHARACTERS
const cutin = new CutIn($('cutin'), { sfx, character: settings.mascot || 'kujira' });
// 夜汐くじら next to the input: her face follows what is going on (kujira.js)
const kujira = new Kujira($('kujira'), {
  mirror: $('m-face'),
  onChange: (mood) => {
    if (mood === 'you' || mood === 'done' || mood === 'fail' || mood === 'peak' || mood === 'look') mobile.popFace();
    if (mood === 'you') sfx.kujiraCall();
    if (mood === 'look') sfx.sparkle({ vol: 0.03 });
  },
});
// a mascot picked earlier (GUILD → CHARACTERS) replaces くじら's face and the arena heroes
if ((settings.mascot || 'kujira') !== 'kujira') {
  kujira.loadPortrait(settings.mascot);
  arena.loadHero(settings.mascot);
}
// heroes with their own character (GUILD → CHARACTERS → who plays whom)
arena.setCast(settings.cast || {});
loadCharList();
// a picture or a video appeared in the LOG (media.js): くじら says "look!" and holds it up in a bubble for a moment (a
// video: its first frame, silent, not playing)
let lookAt = 0;
window.addEventListener('crunch:log-image', (e) => {
  const now = performance.now();
  if (now - lookAt < 1500) return; // a burst of pictures gets one bubble
  lookAt = now;
  kujira.react('look', 2.8);
  const host = $('kujira');
  if (!host || host.hidden || !host.offsetParent) return;
  const old = host.querySelector('.kj-bubble');
  if (old) old.remove();
  const { url, name, video } = e.detail || {};
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'kj-bubble';
  b.title = `${name} · ${t(video ? 'main.media.play' : 'main.media.open')}`;
  const pic = document.createElement(video ? 'video' : 'img');
  if (video) {
    pic.muted = true;
    pic.playsInline = true;
    pic.setAttribute('playsinline', '');
    pic.preload = 'metadata';
    pic.src = `${url}#t=0.1`;
  } else {
    pic.src = url;
    pic.alt = name || '';
  }
  const cap = document.createElement('span');
  cap.textContent = t('main.kujira.look');
  b.append(pic, cap);
  b.addEventListener('click', () => lightbox(url, name));
  host.appendChild(b);
  setTimeout(() => b.classList.add('out'), 2700);
  setTimeout(() => b.remove(), 3100);
});
// the sound button: the icon, plus words where there is room for them (the phone menu)
function paintSound() {
  $('btn-sound').innerHTML = `${settings.muted ? '🔇' : '🔊'}<span class="snd-label"> ${t(settings.muted ? 'main.sound.off' : 'main.sound.on')}</span>`;
}
// phones (html.is-mobile): MENU ← LOG → STATUS; open foldables (html.is-duo): 2 panes + edge-swiped MENU (mobile.js)
const mobile = new Mobile({
  onLayout: () => {
    arena.resize();
    paintInputHint(); // phone / duo ↔ computer: the input's hint with or without the keys
    setTimeout(() => {
      composerRest(); // a phone's / duo's composer rests; the computer's never (after this file has run)
      pushPrompt(); // the queued prompts' list may have another height now
    }, 0);
  },
  onSwipeStart: () => arena.cancelHold && arena.cancelHold(),
});
// a computer: the splitter between the LOG and the right column, its width kept in this browser (web/js/split.js)
new Splitter(document.querySelector('#app > .grid'));
// the arena is not drawn while it is on another page; when the pages scroll it into view, the first frame draws it
if ($('m-pager')) $('m-pager').addEventListener('scroll', () => arena.checkSeen(), { passive: true });
// a file change's "± 差分" on a tool row (transcript.js): the DIFF panel in the side column's place, on a phone in
// the STATUS page's place (diffview.js). It closes for a BOSS (openEncounter) and for another session (focusSession)
const diffView = new DiffView({ mobile, arena });
transcript.onDiff = (x) => diffView.show({ sid: transcript.sid, ...x });
// a reply's link to a text file, a tool row's "開く": the same panel's FILE view (diffview.js showFile)
transcript.onOpenFile = (x) => diffView.showFile({ sid: transcript.sid, ...x });
// iPhone: tapping the arena fast must not zoom the page. touch-action: manipulation (style.css) is not enough
// there: WebKit still zooms on a double tap over an absolutely positioned element, which the arena canvas is. A
// second touchend within 350 ms is cancelled (the arena already took the tap on pointerdown). Two fingers (pinch)
// are never cancelled, and buttons, fields and the BOSS card keep their own taps.
function noDoubleTapZoom(el) {
  if (!el) return;
  let last = 0;
  el.addEventListener('touchend', (e) => {
    if (e.touches.length || e.changedTouches.length !== 1) return;
    if (e.target && e.target.closest && e.target.closest('button, a, input, textarea, select, .encounter')) return;
    const now = performance.now();
    if (now - last < 350) e.preventDefault();
    last = now;
  }, { passive: false });
}
noDoubleTapZoom(document.querySelector('.arena-panel'));
noDoubleTapZoom($('m-row'));
startMarquee(); // labels cut off with "…" slide to show the rest (phones only); text cut after a few lines scrolls up (every screen)
// phone notifications: tell the server while this device is looking (no push then), and open a tapped one
startPushPresence();
// a page the browser kept in its back/forward cache had its streams closed on the way out (api.js): show it fresh.
// A running turn reconnects by itself instead (linkRetry below), so the arena keeps where it was
window.addEventListener('pageshow', (e) => e.persisted && !(turn && turn.link) && location.reload());
onNotificationOpen((url) => {
  const hash = new URL(url, location.href).hash;
  if (hash && hash !== location.hash) location.hash = hash;
});

// the turn's score (input × battle × rank) and the screen's colour stage (heat.js). The battle is the server's,
// shared by every session (server/battle.js): this page shows it and sends its own taps and loot
const STAGE_TAG = ['', '4 COLOR', '16 COLOR', '256 COLOR', 'FULL COLOR', 'RAINBOW', 'RAINBOW MAX'];
const stageTag = (stage) => (stage > MAX_COLOR ? `${STAGE_TAG[MAX_COLOR]} +${stage - MAX_COLOR}` : STAGE_TAG[Math.max(0, stage)] || '');
const calmFx = () => settings.fx === 2 || matchMedia('(prefers-reduced-motion: reduce)').matches;
const heat = new Heat({
  root: document.documentElement,
  stageLabel: $('stage-name'),
  onStageUp: (stage, from, by) => colorUp(stage, { by }),
});
// a session's name for a line about it ("◇ title")
const sesName = (id) => {
  const s = hub.get(id);
  return s ? `${s.sigil} ${s.title}` : '';
};

// COLOR UP: the battle unlocked more colours. Its own sound (a chip run that grows with the stage), a band of
// the new palette sweeping the screen, the banner, the stage name flashing, and くじら from FULL COLOR up.
// by: the session whose work raised it ('you': a tap on this or another page). Raised by a session you are not
// looking at, it is quieter: half the sound, no くじら, no shaking, small sparks, and the band names that session.
function colorUp(stage, { by = null } = {}) {
  // A reconnect snapshot has no author. Heat still adopts its numbers.
  if (arena.tavernFx && (!by || catchingUp || heat.view?.restore)) return;
  const tag = stageTag(stage);
  const soft = !!by && by !== 'you' && by !== focusId;
  const who = soft ? sesName(by) : '';
  if (document.hidden) return;
  sfx.colorUp(stage, { soft });
  const name = $('stage-name');
  name.classList.remove('stage-pop');
  void name.offsetWidth;
  name.classList.add('stage-pop');
  if (arena.tavernFx) {
    const tier = lookStage(Math.min(MAX_COLOR, stage));
    const level = soft ? 1 : stage >= 5 ? 3 : 2;
    arena.tavernFx(level, 'combo', pickStyles('combo', level, tier), tier);
    const sub = `BATTLE ×${fmtMult(heat.battle)}${who ? ` · ${who}` : ''}`;
    if (!arena.tavernServe?.({ track: 'battle', stage, look: tier, title: tag, sub, soft }))
      showBanner(tag, { level, kind: 'combo', color: C.lemon, sub });
    return;
  }
  if (stage >= 4 && !soft) setTimeout(() => cutin.show('peak', { stage: Math.min(MAX_COLOR, stage), text: tag }), 380);
  if (calmFx()) {
    showBanner(tag, { level: soft ? 1 : 2, color: C.lemon, sub: `BATTLE ×${fmtMult(heat.battle)}${who ? ` · ${who}` : ''}`, kind: 'combo', entrance: 'slam' }); // CALM: sound + label
    return;
  }
  const shown = Math.min(MAX_COLOR, stage);
  const looks = lookStage(shown); // the colours of the bursts (OPTIONS → VISUAL: look.js); the words stay the stage's
  const level = soft ? 1 : shown >= 5 ? 3 : 2;
  fx.celebrate({ x: window.innerWidth / 2, y: window.innerHeight * 0.2, level, color: C.lemon, rainbow: looks >= 5, styles: pickStyles('combo', level, looks) });
  if (!soft) setAppShake(Math.max(appShake, [0, 3, 5, 7, 10, 14, 18][shown]));
  paintWash(shown, tag, `BATTLE ×${fmtMult(heat.battle)}${who ? ` · ${who}` : ''}`);
}

// the band of a colour stage's palette sweeping the screen, with its label. It carries its own label, so it never
// waits behind another banner (a NEW CARD, a JACKPOT)
const WASH_CELLS = [0, 4, 16, 24, 32, 40, 48];
function paintWash(stage, tag, sub, { long = false } = {}) {
  const wash = $('colorwash');
  if (!wash || stage <= 0) return;
  // the band in the colours the stage looks (OPTIONS → VISUAL: look.js; MONO fixed: white cells), its words the stage's
  stage = lookStage(stage);
  // the palette as cells: 4 / 16 hard colours, then more and more of the spectrum; RAINBOW keeps moving
  const n = WASH_CELLS[stage] || 4;
  const FIXED = stage <= 0 ? [C.ink] : [C.ink, C.cyan, C.pink, C.lemon];
  wash.innerHTML = Array.from({ length: n }, (_, i) => {
    const col = stage <= 1 ? FIXED[i % FIXED.length] : `hsl(${Math.round((i / n) * 360)} ${stage <= 2 ? 70 : 90}% ${stage <= 2 ? 55 : 60}%)`;
    return `<i style="background:${col};animation-delay:${Math.round((i / n) * 260)}ms"></i>`;
  }).join('') + `<b class="cw-label${long ? ' cw-long' : ''}">${escHtml(tag)}<small>${escHtml(sub)}</small></b>`;
  wash.dataset.stage = String(stage);
  wash.classList.remove('show');
  void wash.offsetWidth;
  wash.classList.add('show');
}

// dev: ?battle=<multiplier> (e.g. 123456789) shows a made-up battle that big on the HUD, to see that big numbers fit;
// the server's battle events are not shown meanwhile
let devBattle = false;

// The shared battle's event (/api/events → SessionHub.onBattle): the HUD's numbers, the tabs of the sessions whose
// work counted, a combo a failed turn broke, the end of the battle, and the BOSS DEFEAT BONUS
function onBattle(v) {
  if (REPLAY || devBattle) return;
  if (v.restore) playBonus(v.restore);
  goalNudge(v);
  heat.setBattle(v, v.upBy || null);
  if (v.hitsBy && !document.hidden && !calmFx()) for (const id of Object.keys(v.hitsBy)) if (id !== focusId) bar.hit(id);
  if (v.ended) {
    const e = v.ended;
    const sec = Math.round((e.ms || 0) / 1000);
    const time = `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
    const line = `PEAK ×${fmtMult(e.peak)} · COMBO ${fmt(e.maxCombo)} · ${fmt(e.turns)} TURNS · ${fmt(e.sessions)} SESSIONS · ${time}`;
    if (!document.hidden) {
      sfx.sparkle({ vol: 0.025 });
      // no RESULT on this page right now (the last turn to end was not the one shown here): a small band
      if (!turn && arena.scene !== 'clear') showBanner('BATTLE END', { level: 1, color: C.cyan, sub: line, kind: 'combo' });
    }
  }
  paintBonusGhost();
}

// BOSS DEFEAT BONUS: every running session had waited for you, and the numbers sagged meanwhile. The answer brought
// them back to where they were (the server did it). This page counts the HUD up from the low point to there: the
// colour climbs a stage at a time with a short run each, the tally ticks climb, then the banner lands. Answered in
// the session on screen: the full show (the PARRY's own effect plays first). Answered on a card or on another device:
// the count-up with half the sound, no banner.
function playBonus(r) {
  const here = r.sid === focusId;
  const title = r.decision === 'deny' ? 'DODGE BONUS!' : 'BOSS DEFEAT BONUS!';
  const sub = `×${fmtMult(r.from.mult)} → ×${fmtMult(r.to.mult)} · COMBO ${fmt(r.from.combo)} → ${fmt(r.to.combo)} · ${t('main.bonus.waited', { n: r.waited || 0 })}`;
  // Boss Bounty (SHOP): the server paid Cr for the stages that came back; the coins fly to the counter
  if (r.cr > 0 && !document.hidden) setTimeout(() => flyCoins(Math.min(14, 3 + Math.floor(Math.log2(r.cr + 1))), here ? arenaCenter() : hudTarget(), C.lemon), 600);
  if (document.hidden || (!arena.tavernFx && calmFx())) {
    if (!document.hidden) sfx.tally(8, 0.4, 0, here ? 1 : 0.5);
    if (here && !document.hidden) showBanner(title, { level: 2, color: C.lemon, sub, kind: 'combo' });
    return;
  }
  const stages = Math.max(0, r.to.stage - r.from.stage);
  const delay = here ? 0.3 : 0;
  const dur = heat.playRestore(r, delay);
  sfx.tally(10 + stages * 3, dur, delay, here ? 1 : 0.5);
  // one short run for each stage regained, at the moment the count-up reaches it
  for (let i = 1; i <= stages; i++) {
    let p = 0;
    while (p < 1 && restoreAt(r, p).stage < r.from.stage + i) p += 0.01;
    sfx.regainStep({ t: delay + p * dur, step: Math.min(MAX_COLOR, r.from.stage + i) + Math.max(0, r.from.stage + i - MAX_COLOR), soft: !here });
  }
  if (!here) return;
  setTimeout(() => {
    const level = stages >= 4 ? 4 : stages >= 2 ? 3 : 2;
    if (arena.tavernFx) return celebrate(level, title, { sub, color: C.lemon, kind: 'combo', tier: Math.min(MAX_COLOR, r.to.stage), award: stages && !params.has('bonus') ? 'restore' : undefined });
    if (stages >= 4) cutin.show('peak', { stage: Math.min(MAX_COLOR, r.to.stage), text: title });
    if (!stages) return celebrate(level, title, { sub, color: C.lemon, kind: 'combo' });
    // colour stages came back: the band of that stage's palette carries the title (one label on the screen, not a
    // banner on top of the band), with the celebration's sound and sparks
    setLastCelebration({ at: performance.now(), level });
    sfx.celebrate(level, 'combo', {});
    const looks = lookStage(Math.min(MAX_COLOR, r.to.stage)); // as the stage looks (look.js)
    fx.celebrate({ x: window.innerWidth / 2, y: window.innerHeight * 0.32, level, color: C.lemon, rainbow: looks >= 5, styles: pickStyles('combo', level, looks) });
    setAppShake(Math.max(appShake, [0, 3, 6, 10, 14, 20][level]));
    paintWash(Math.min(MAX_COLOR, r.to.stage), title, `${stageTag(r.to.stage)} · ×${fmtMult(r.from.mult)} → ×${fmtMult(r.to.mult)} · ${t('main.bonus.waited', { n: r.waited || 0 })}`, { long: true });
  }, (delay + dur) * 1000);
}

// ── GOALS, STATS, TOOL DEX and RECORDS: records-panel.js ────────────
// (it gets this page's objects here, where its code was: they are all made by now)
initRecordsPanel({ econ, celebrate, cutin, root, flyCoins, arenaCenter, sfx, focusInput });

// "BONUS ×48.0": while every running session waits for you, what an answer brings back (the HUD, the BOSS dialog,
// the card of another session)
let bonusShown = '';
function paintBonusGhost() {
  const h = heat.held;
  const text = h ? `BONUS ×${fmtMult(h.mult)}` : '';
  if (text === bonusShown) return;
  bonusShown = text;
  for (const id of ['bonus-ghost', 'enc-bonus']) {
    const el = $(id);
    if (!el) continue;
    el.textContent = text;
    el.hidden = !text;
  }
  xboss.setBonus(text);
}

// the taps and loot of this page's arena go to the shared battle, a quarter of a second at a time
const battleInput = {
  n: { taps: 0, crits: 0, loot: 0 },
  timer: 0,
  tap(crit) {
    if (REPLAY) return heat.localTap(crit);
    this.n.taps++;
    if (crit) this.n.crits++;
    this.later();
  },
  loot() {
    if (REPLAY) return;
    this.n.loot = Math.min(5, this.n.loot + 1);
    this.later();
  },
  later() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.send(), 250);
  },
  send() {
    this.timer = 0;
    const n = this.n;
    const body = { taps: Math.min(40, n.taps), crits: Math.min(40, n.crits, n.taps), loot: n.loot };
    this.n = { taps: 0, crits: 0, loot: 0 };
    if (!heat.live || (!body.taps && !body.loot)) return; // no turn runs anywhere: taps pay Cr, not the battle
    api('POST', '/api/battle/input', body).catch(() => {});
  },
};

// STREAK: clears in a row (economy.js). Shown under the screen stage while it lasts; it multiplies the SCORE.
let streakShown = '';
function renderStreak() {
  const n = econ.streakNow();
  const key = n ? `${n}` : '';
  if (key === streakShown) return;
  streakShown = key;
  heat.setFloor(streakFloor(n)); // a long streak keeps some colour on the screen
  const row = $('streak-row');
  if (!row) return;
  row.hidden = !n;
  if (!n) return;
  $('streak-n').textContent = String(n);
  $('streak-next').textContent = `×${streakMult(n + 1).toFixed(1)}`;
  const floor = streakFloor(n);
  row.title = t('main.streak.title', { n, next: streakMult(n + 1).toFixed(1) }) + (floor ? ` ${t('main.streak.floor', { stage: t(`main.stage.${floor}`) })}` : '');
  row.classList.toggle('has-floor', floor > 0);
}
const STREAK_MARKS = [3, 5, 10, 15, 20];

const composer = new Composer({
  el: $('input'),
  onStage: (stage) => heat.typing(stage),
  // SEND: the typing's POWER, MULT and colour stage go to the server with the prompt (display.info); the shared
  // battle starts from them there (server/battle.js). REPLAY keeps its battle on this page
  onLaunch: (info) => REPLAY && heat.localStart(info),
  sfx,
  fx,
  econ,
  ui: { combo: $('combo'), tier: $('tier'), mult: $('mult'), chain: $('chain-fill'), power: $('power'), box: $('combo-box'), stage: $('stage-name') },
  hudTarget,
  isBusy: () => busy,
  steerOnEnter: () => gmEnterMode(hub.get(focusId)) === 'tell',
  hasAttachments: () => attachments.count > 0,
  canSend: () => checkSendable(),
  onBeforeSend: (text, { hasAtt }) => interceptBtw(text, { hasAtt }),
  // the box is empty now: the session has no draft any more (a failed send puts the text back in the box)
  onSend: (text, info) => {
    dropDraft(focusId);
    return runTurn(text, info);
  },
  onSendBusy: (text, o) => {
    dropDraft(focusId);
    return sendWhileBusy(text, o);
  },
  onKick: (intensity, crit, key) => {
    arena.kick(intensity, crit, key);
    kujira.typing();
  },
  onLine: (combo) => arena.lineAttack(combo),
  onTierUp: ({ level, label, sub, color, rainbow, x, y, kind }) => {
    // the bursts in the colours the stage looks (OPTIONS → VISUAL: look.js), the words the stage's
    const tier = lookStage(level);
    const drink = arena.tavernServe && { track: kind, stage: level, look: tier, title: label, sub };
    celebrate(level, label, { sub, color, rainbow: rainbow && tier >= 5, x, y: y - 40, kind, tier, drink });
    if (level >= 5) cutin.show('peak', { stage: level });
  },
});

function applyFx() {
  const lvl = FX_LEVELS[settings.fx] || FX_LEVELS[0];
  fx.density = lvl.density;
  arena.density = Math.max(0.25, lvl.density);
  document.body.classList.toggle('calm', lvl.density === 0);
}

// ── turn ──────────────────────────────────────────────────────────────
function reward(amount, source, burst = false) {
  if (!turn || !(amount > 0)) return;
  econ.add(amount, source);
  turn.coinAcc += amount;
  const per = Math.max(3, econ.effect('dividend') * 4);
  let n = burst ? 3 : 0;
  while (turn.coinAcc >= per && n < 6) {
    turn.coinAcc -= per;
    n++;
  }
  if (n) flyCoins(n, arenaCenter(), source === 'think' ? C.grape : C.lemon);
}

// Partner events already render these notices in the chat.
const PARTNER_LINES = new Set(['srv.notice.partner.wait', 'srv.notice.partner.lost', 'srv.notice.partner.file']);

// transcript rendering of one event — shared by live turns and stored history
function viewEvent(v, ev) {
  switch (ev.type) {
    case 'thinking.start':
      v.thinkingStart(ev.t);
      break;
    case 'thinking.delta':
      v.thinking(ev.text, ev.t);
      break;
    case 'thinking.end':
      v.thinkingEnd(ev.t);
      break;
    case 'text.delta':
      v.text(ev.text, ev.t, ev.tEnd);
      break;
    case 'tool.call':
      if (ev.card) registerCard(ev.name, ev.card); // an equipment's tool: the look it brings (theme.js)
      v.tool(ev);
      break;
    case 'tool.result':
      v.toolResult(ev);
      break;
    case 'files.changed':
      v.filesChanged(ev);
      break;
    case 'workflow.start':
      v.workflow(ev.workflow);
      break;
    case 'workflow.update':
      v.workflowUpdate(ev);
      break;
    case 'workflow.end':
      v.workflowEnd(ev);
      break;
    case 'workflow.run.start':
    case 'workflow.run.update':
    case 'workflow.run.end':
      v.workflowRun(ev);
      break;
    case 'approval.request':
      v.approval(ev, bossOf(ev).name);
      break;
    case 'approval.resolved':
      v.approvalDone(ev.id, ev.decision, ev);
      break;
    case 'approval.auto':
      v.approvalAuto(ev, bossOf(ev).name);
      break;
    // an AI's choice card (server/questions.js): answered in the LOG
    case 'question.display': // Codex attached questions to a message without requesting a response
    case 'question.request':
      v.question(ev);
      break;
    case 'question.resolved':
      v.questionDone(ev);
      break;
    case 'approval.explain':
      onExplain(ev); // the BOSS's one line (a live turn, one joined late, or one shown again)
      break;
    // legacy partner LOG event: waiting line and elapsed time, or a file and its buttons
    case 'partner':
      v.partner(ev);
      break;
    case 'notice':
      if (PARTNER_LINES.has(ev.key)) break; // the 'partner' event right before it drew this line
      v.notice(ev.key ? t(ev.key, ev.vars) : ev.message);
      break;
    case 'limit':
      v.notice(limitText(ev));
      break;
    case 'context':
      v.context(ev);
      break;
    case 'error':
      v.error(ev.message);
      break;
    // orchestrator (RAID)
    case 'orch.start':
      v.orchStart(ev.run);
      break;
    case 'orch.plan':
      v.orchPlan(ev);
      break;
    case 'orch.task':
      v.orchTask(ev);
      break;
    // a worker's time, for the crew list (web/js/crew.js)
    case 'orch.dispatch.end':
      if (v.orchDispatchEnd) v.orchDispatchEnd(ev);
      break;
    case 'orch.party.request':
      v.partyGate(ev.gate);
      break;
    case 'orch.party.resolved':
      v.partyGateDone(ev);
      break;
    case 'orch.end':
      v.raidReport(ev);
      break;
    // the prohibition suggestions on a first prompt (server/rules-suggest.js)
    case 'rules.scan.start':
      v.rulesScan(ev);
      break;
    case 'rules.scan.progress':
      v.rulesProgress(ev);
      break;
    case 'rules.scan.end':
      v.rulesScanEnd(ev);
      break;
    case 'rules.scan.skip':
      v.rulesSkip(ev);
      break;
    case 'rules.review.request':
      v.rulesGate(ev.gate);
      break;
    case 'rules.review.resolved':
      v.rulesGateDone(ev);
      break;
    // a skill candidate found after the turn (server/skills/suggest.js): kept in the turn's record
    case 'skill.candidate':
      v.skillCandidate(ev);
      break;
    // a notice in GameMaster's chat that did not wake it (a skill candidate: server/gm/host.js onChild)
    case 'gm.notice':
      v.gmNotice(ev);
      break;
    // GameMaster's conversation started anew: its earlier one went in front of the prompt (server/gm/host.js carryFor)
    case 'gm.carry':
      v.gmCarry(ev);
      break;
    case 'conversation.carry':
      v.raidLine('↪', t('tr.ctx.carry', { n: ev.count }));
      break;
    // a prompt told to the running turn (TELL NOW), then read by the AI, or moved to the next turn when the turn
    // ended before the AI read it
    case 'steer':
      v.steer(ev);
      break;
    case 'steer.read':
      v.steerRead(ev.ids);
      break;
    case 'steer.queued':
      v.steerQueued(ev.ids);
      break;
    // the desk: a question to the session's own agent while a RAID works, and its answer (server/sessions.js askDesk)
    case 'desk.ask':
    case 'desk.delta':
    case 'desk.tool':
    case 'desk.end':
      v.desk(ev);
      break;
    // a turn from the queue failed without a word: the queue stopped sending by itself (server: s.queueHold)
    case 'queue.held':
      v.notice(t('main.queue.heldLog', { n: ev.n || 0 }));
      break;
    // an AGENT LOG of a Swarm: where each turn of the agent begins, and the notes it was handed
    case 'swarm.turn':
      v.swarmTurn(ev);
      break;
    case 'swarm.note':
      v.swarmNote(ev);
      break;
    default:
      // a Swarm's board (server/swarm/run.js): its card and one line per event
      if (ev.type.startsWith('swarm.')) v.swarm(ev);
      // a LAB run (server/lab/run.js): its card with the Cascade counts, and a line per event that matters
      else if (ev.type.startsWith('lab.')) {
        v.lab(ev);
        notifyLabEvent(ev);
      }
      // the SAVE POINT of a Swarm or a RAID (server/swarm/savepoint.js): its check, what it recorded, what went back
      else if (ev.type.startsWith('savepoint.')) v.savepoint(ev);
      break;
  }
}

// a live event: transcript + arena + economy
// the line under the arena on a phone (mobile.ticker): the reply's newest line as it is written, else
// what is going on (thinking, a tool, a BOSS). A heading mark or list bullet in front is dropped.
function lastLine(text) {
  const lines = String(text).split('\n').map((l) => l.replace(/^\s*(#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+)/, '').replace(/`+|\*\*|__/g, '').trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '';
}
function liveLine(T, ev) {
  if (!mobile.on) return;
  switch (ev.type) {
    case 'thinking.start':
    case 'thinking.delta':
      if (!T.lineText) mobile.ticker('◎', t('main.m.thinking'));
      break;
    case 'text.delta': {
      T.lineBuf = `${T.lineBuf || ''}${ev.text}`;
      // inside a code block: say so instead of showing code
      if ((T.lineBuf.match(/```/g) || []).length % 2) {
        mobile.ticker('⌨', t('main.m.coding'));
        break;
      }
      const line = lastLine(T.lineBuf.replace(/```[\s\S]*?```/g, '').slice(-800));
      if (line) {
        T.lineText = line;
        mobile.ticker('💬', line);
      }
      break;
    }
    case 'tool.call':
      T.lineBuf = '';
      T.lineText = '';
      mobile.ticker(rarityOf(ev.name).icon, `${ev.name} ${argsLabel(ev.args)}`.trim());
      break;
    case 'approval.request':
      mobile.ticker('⚔', `BOSS · ${toolAndTarget(ev)}`.trim());
      break;
    case 'question.display':
    case 'question.request':
      mobile.ticker('❓', ((ev.questions || [])[0] || {}).question || '');
      break;
    case 'workflow.start':
      mobile.ticker('⚑', `RAID · ${(ev.workflow && ev.workflow.title) || ''}`.trim());
      break;
    default:
  }
}

// The result panel measures time to first content from server timestamps, including after a rejoin.
function firstContent(T, ev) {
  if (T.prefillWall == null) return;
  if (T.firstWall == null) T.firstWall = ev.t || Date.now();
  if (T.firstAt == null) T.firstAt = performance.now();
}

function handle(ev) {
  const T = turn;
  if (!T) return;
  if (ev.type !== 'usage') T.lastEvAt = performance.now(); // the AI is not quiet (see the waiting check in loop)
  viewEvent(T.view, ev);
  liveLine(T, ev);
  // what an event is worth in the battle is counted by the server for every session (server/battle.js); REPLAY
  // has no server turn and counts it here
  if (REPLAY) heat.localEvent(ev);
  switch (ev.type) {
    case 'prefill.start': {
      T.prefillWall = ev.t || Date.now();
      arena.startPrefill(ev.segments, T.info.power);
      break;
    }
    case 'prefill.end':
      arena.prefillEnd();
      break;
    case 'thinking.start':
      // a thinking block began; its text may never come (Opus 5.5): the arena counts the seconds instead
      arena.request('think');
      arena.thinkStart();
      break;
    case 'thinking.delta': {
      arena.request('think');
      const tok = estimateTokens(ev.text);
      arena.thinkDelta(ev.text, tok);
      T.tokThink += tok;
      firstContent(T, ev);
      reward(tok * econ.effect('dividend') * econ.effect('insight') * 0.5, 'think');
      break;
    }
    case 'thinking.end':
      arena.thinkEnd();
      break;
    case 'text.delta': {
      arena.request('write');
      const tok = estimateTokens(ev.text);
      const dopa = tok * econ.effect('dividend');
      arena.textDelta(ev.text, tok, dopa);
      T.tokOut += tok;
      firstContent(T, ev);
      sfx.lootTick();
      reward(dopa, 'text');
      break;
    }
    case 'tool.call': {
      firstContent(T, ev);
      // the server counts every tool call once and says what the card became (server/progress.js); REPLAY counts here
      const card = ev.card || econ.cardUse(ev.name);
      T.toolNames[ev.id] = ev.name;
      (T.toolArgs || (T.toolArgs = {}))[ev.id] = ev.args;
      arena.request('tool');
      arena.toolCall(ev, card);
      T.tools++;
      break;
    }
    case 'tool.result':
      // loot for tools is paid by the arena when the card releases (charge / chain aware)
      arena.toolResult(ev); // the card's ✓ / ✗ and the TOOLS count are the server's (server/progress.js)
      if (!ev.ok && !/denied/.test(ev.summary || '')) {
        // the same call failing the same way again: the model is going round in circles
        const sig = `${T.toolNames[ev.id]}|${(T.toolArgs || {})[ev.id] || ''}`;
        const fails = T.fails || (T.fails = new Map());
        const n = (fails.get(sig) || 0) + 1;
        fails.set(sig, n);
        if (n >= 2) stuckFx(T.toolNames[ev.id], n);
      }
      break;
    case 'workflow.start':
      arena.workflowStart(ev.workflow);
      T.raid = true;
      (ev.workflow.phases || []).forEach((p) => (p.members || []).forEach((m) => (T.members[m.id] = m.label)));
      break;
    case 'workflow.update':
      arena.workflowUpdate(ev);
      if (ev.memberId && ev.status === 'done') {
        if (!arena.pm) reward(3 * econ.effect('dividend'), 'raid', true); // party mode: the loot drops from the lane
      }
      break;
    case 'workflow.end':
      arena.workflowEnd(ev);
      reward(20 * econ.effect('dividend'), 'raid', true);
      break;
    case 'approval.request':
      if (arena.pm) arena.orchEvent(ev); // party mode: the asking hero freezes on its lane
      openEncounter(ev);
      break;
    case 'approval.resolved':
      if (encounter.active && encounter.active.id === ev.id) closeEncounter(ev.decision, false);
      encounter.queue = encounter.queue.filter((q) => q.id !== ev.id);
      hazard.resolved(ev); // a prohibition's warning (web/js/hazard.js)
      if (arena.pm) arena.orchEvent(ev);
      break;
    case 'approval.auto':
      if (arena.pm) arena.orchEvent(ev);
      autoEncounter(ev);
      break;
    // A choice card in the chat can be answered in the input box.
    case 'question.request':
      sfx.tick();
      paintInputHint();
      break;
    case 'question.resolved':
      paintInputHint();
      break;
    case 'limit':
      limitFx(ev);
      break;
    case 'context':
      if (ev.instructions && ev.instructions.status !== 'cleared') sfx.scroll('equip');
      break;
    case 'usage':
      T.usage.push(ev);
      break;
    case 'error':
      T.failed = true;
      break;
    case 'dev.planner': // a replay carries the planner's transcript (live: tapPlanner)
      if (ev.ev) arena.plannerDelta(ev.ev.text);
      break;
    // the prohibition suggestions on a first prompt: the review opens over the page (web/js/rules-review.js)
    case 'rules.review.request':
      openRulesReview(ev.gate, T.sessionId);
      break;
    case 'rules.review.resolved':
      rulesReview.resolved(ev.gateId);
      break;
    default:
      if (ev.type.startsWith('orch.')) {
        arena.orchEvent(ev); // the party arena: WAR ROOM → RAID FIELD → JUDGEMENT → MERGE TITAN
        orchEvent(T, ev);
        if (ev.type === 'orch.end' && arena.pm && arena.pm.tally && arena.pm.tally.kind === 'win') {
          T.partyFinale = true;
          arena.pm.tally.turnId = T.turnId;
          T.holdFinale = Math.round(arena.pm.tally.span * 1000);
        }
      } else if (ev.type.startsWith('swarm.')) swarmEvent(T, ev);
      else if (ev.type.startsWith('lab.')) labEvent(T, ev);
      // the SAVE POINT check waits for the user (a folder with more to record than the limits; a Swarm or a RAID)
      else if (ev.type === 'savepoint.gate') {
        toast(t('main.sp.gate', { files: (ev.files || 0).toLocaleString() }), C.lemon);
      }
      break;
  }
}

// what the Swarm board (swarm.js) asks of the page: the kernel's rule in words, whether the page is catching up (no
// effects then), the cut-in when the goal is reached, and the payout finale after its count-up
const swarmHooks = (turnId = turn?.turnId, preview = false) => ({
  refusal: refusalText,
  quiet: () => catchingUp,
  onWin: () => cutin.show('win', { stage: Number(root.dataset.tier || 0), text: 'SWARM CLEAR' }),
  onPayout: (total, tier) => payoutFinale(total, tier, undefined, turnId, preview),
});

// A live Swarm turn uses the arena board and reports failures in the progress panel.
function swarmEvent(T, ev) {
  if (ev.type === 'swarm.start') {
    T.swarm = { id: ev.id, agents: (ev.agents || []).map((a) => a.id) };
    const board = new SwarmBoard(arena, swarmHooks());
    arena.swarmBoard = board;
    arena.setScene('swarm');
    T.swarmBoard = board;
    mobile.showStatus();
    cutin.show('go', { stage: Number(root.dataset.tier || 0), text: 'SWARM START' });
  }
  if (T.swarmBoard) {
    T.swarmBoard.onEvent(ev);
    // the board counts the goal's checklist up, then pays with its own finale: the RESULT and its finale wait
    if (ev.type === 'swarm.end' && T.swarmBoard.payoutDue) {
      T.swarmFinale = true;
      T.holdFinale = Math.round(T.swarmBoard.finale.span * 1000);
    }
  }
  switch (ev.type) {
    case 'swarm.msg':
      if (ev.to === 'you') toast(`${ev.from} → YOU: ${ev.text}`, C.lemon);
      break;
    case 'swarm.status':
      if (ev.status === 'met') {
        reward(3 * econ.effect('dividend'), 'raid', true);
      }
      break;
    default:
      break;
  }
}

// Convert a LAB branch's live/demo history (and optional server snapshot) into WorkerLog events.
function labBranchEvents(branch, snapBranch = null) {
  const events = [];
  const head = [
    `Branch: ${branch.id}`,
    `Lens: ${(branch.lens || 'leap').toUpperCase()} (${branch.tier === 'local' ? 'LOCAL' : 'FRONTIER'})`,
    branch.model ? `Model: ${branch.model}` : '',
    branch.score != null ? `Score: ${branch.score}` : '',
  ].filter(Boolean).join(' · ');
  events.push({ type: 'thinking.delta', text: `${head}\n` });
  let callN = 0;
  for (const item of branch.logs || []) {
    if (item.kind === 'tool') {
      const cid = `lb-${++callN}`;
      events.push({ type: 'tool.call', id: cid, name: item.tool || 'tool', args: {} });
      events.push({ type: 'tool.result', id: cid, ok: true, summary: item.text });
    } else if (item.kind === 'gate_ok' || item.kind === 'gate_fail') {
      const cid = `lb-${++callN}`;
      events.push({ type: 'tool.call', id: cid, name: `cascade_${item.stage || 'gate'}`, args: {} });
      events.push({ type: 'tool.result', id: cid, ok: item.kind === 'gate_ok', summary: item.text });
    } else {
      events.push({ type: 'text.delta', text: `- ${item.text}\n` });
    }
  }
  if (snapBranch) {
    if (snapBranch.title) events.push({ type: 'text.delta', text: `\nClaim: ${snapBranch.title}\n` });
    if (snapBranch.summary) events.push({ type: 'text.delta', text: `${snapBranch.summary}\n` });
    if (snapBranch.evidenceExcerpt) events.push({ type: 'text.delta', text: `\nEvidence:\n${snapBranch.evidenceExcerpt}\n` });
  }
  return events;
}

async function openLabBranchLog(branch, { demo = false, sessionId = null, runId = '' } = {}) {
  if (!branch) return;
  const label = `${branch.id} · ${(branch.lens || 'leap').toUpperCase()} · ${branch.tier === 'local' ? 'LOCAL' : 'FRONTIER'}`;
  const statusMap = { running: 'live', verified: 'done', failed: 'failed', blocked: 'failed', stopped: 'aborted' };
  const status = statusMap[branch.status] || 'live';
  let snapBranch = null;
  if (!demo && sessionId) {
    try {
      const qs = runId ? `?run=${encodeURIComponent(runId)}` : '';
      const d = await api('GET', `/api/sessions/${encodeURIComponent(sessionId)}/lab${qs}`);
      const list = d && d.lab && Array.isArray(d.lab.branches) ? d.lab.branches : [];
      snapBranch = list.find((x) => x.id === branch.id) || null;
    } catch {
      /* fall back to live event history kept on the board */
    }
  }
  sfx.init();
  workerLog.open({
    label,
    iconName: 'lab',
    taskId: branch.id,
    model: branch.model || '',
    status,
    events: labBranchEvents(branch, snapBranch),
  });
}

const labHooks = ({ demo = false, sessionId = null, runId = '', turnId = turn?.turnId, onDispose = null } = {}) => ({
  demo,
  sessionId,
  runId,
  quiet: () => catchingUp,
  onBranchClick: (branch) => openLabBranchLog(branch, { demo, sessionId, runId }),
  onWin: () => cutin.show('win', { stage: Number(root.dataset.tier || 0), text: 'LAB CLEAR' }),
  onPayout: (total, tier) => payoutFinale(total, tier, undefined, demo ? null : turnId, demo),
  onVisualCoins: (x, y, count, color) => {
    const r = $('arena').getBoundingClientRect();
    flyCoins(Math.min(14, count), { x: r.left + x, y: r.top + y }, color);
  },
  onDispose,
});

// Live LAB run on the 2D ARENA (same LabBoard as ?lab demo).
function labEvent(T, ev) {
  if (ev.type === 'lab.start' || !T.labBoard) {
    stopLabDemo(false);
    const runId = String(ev.id || ev.run || (T.lab && T.lab.id) || '');
    T.lab = { id: runId, track: ev.track === 'optimize' ? 'optimize' : 'audit' };
    const board = new LabBoard(arena, labHooks({ sessionId: T.sessionId, runId, turnId: T.turnId }));
    arena.labBoard = board;
    arena.setScene('lab');
    T.labBoard = board;
    mobile.showStatus();
  }
  if (T.labBoard) {
    T.labBoard.onEvent(ev);
    if (ev.type === 'lab.finding') reward(4 * econ.effect('dividend'), 'raid', true);
    if (ev.type === 'lab.end' && T.labBoard.payoutDue) {
      T.labFinale = true;
      T.holdFinale = Math.round(T.labBoard.finale.span * 1000);
    }
  }
}

// a SAVE POINT in the LOG (a Swarm's or a RAID's): the SAVE POINT check's buttons, "Undo the write-back" (savepoint.js)
// and /rewind turn buttons / 1-click Undo banners (rewind.js)
const canRewindSession = (meta) => !!meta && meta.kind !== 'gm' && meta.kind !== 'skill' && meta.kind !== 'character' && meta.kind !== 'review';
const afterRewind = (id) => {
  if (focusId === id) focusSession(id, { force: true, keepFocus: true, silent: true });
};
transcript.el.addEventListener('click', (e) => {
  if (focusId && onSavePointClick(e, { sessionId: focusId })) {
    sfx.init();
    return;
  }
  if (focusId && onRewindClick(e, { sessionId: focusId, onDone: () => afterRewind(focusId) })) sfx.init();
});

// an agent's name in a Swarm's LOG lines and card: its AGENT LOG (live while the Swarm runs, stored after)
transcript.el.addEventListener('click', (e) => {
  const b = e.target.closest('[data-swarm-agent]');
  if (!b || !transcript.el.contains(b)) return;
  const agent = b.dataset.swarmAgent;
  const runId = b.dataset.swarm || '';
  if (!agent || !runId || !focusId) return;
  const card = b.closest('.msg') && b.closest('.msg').querySelector(`.swarm-card[data-swarm="${runId}"]`);
  const chip = card ? card.querySelector(`.sw-chip[data-swarm-agent="${agent}"]`) : null;
  const live = !!(turn && turn.sessionId === focusId && turn.swarm && turn.swarm.id === runId && busy);
  sfx.init();
  workerLog.open({ sessionId: focusId, runId, agent, label: `🐝 ${agent}`, model: chip ? (chip.querySelector('small') || {}).textContent || '' : '', icon: '🐝', live, status: chip ? chip.dataset.state : 'idle' });
});

// LAB card actions in the LOG: open 4-tab detail, 1-click report export, 1-click optimize adopt
transcript.el.addEventListener('click', (e) => {
  const b = e.target.closest('[data-lab-act]');
  if (!b || !transcript.el.contains(b) || !focusId) return;
  const act = b.dataset.labAct;
  const runId = b.dataset.labRun || (b.closest('.lab-card') && b.closest('.lab-card').dataset.lab) || null;
  sfx.init();
  if (act === 'open') {
    openLabDetail({
      sessionId: focusId,
      runId,
      sfx,
      toast,
      onFixFinding: async (finding) => {
        const s = hub.get(focusId);
        if (s && orchLevel(s, orchConfig) === LAB.id) await pickOrch({ enabled: false });
        const lines = [
          t('party.lab.fix.promptHead', { id: finding.id || '-', title: finding.title || '' }),
          finding.severity ? `Severity: ${finding.severity}` : '',
          finding.summary ? `Summary: ${finding.summary}` : '',
          finding.reproPath ? `Repro: ${finding.reproPath}` : '',
          finding.evidenceExcerpt ? `Evidence:\n${finding.evidenceExcerpt}` : '',
        ].filter(Boolean);
        const inp = $('input');
        inp.value = lines.join('\n');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.focus();
        toast(t('party.lab.fix.ready', { id: finding.id || '-' }), C.mint);
      },
    });
  } else if (act === 'md' || act === 'json') {
    downloadLabReport(focusId, runId, act, toast);
  } else if (act === 'adopt') {
    adoptLabBranch(focusId, runId, b.dataset.labBranch || null, { toast, sfx });
  }
});

function newTurn({ view, info, startWall, turnId = null, sessionId = null, live = true }) {
  return {
    view,
    info: info || { power: 0, mult: 1, lines: 0 },
    start: performance.now(),
    startWall: startWall || Date.now(),
    firstAt: null,
    firstWall: null, // the first shown content's server time (the result screen's TTFT)
    prefillWall: null, // the server time of this step's prefill.start (null: no prefill seen yet)
    lastEvAt: performance.now(), // when the last event arrived (the waiting check in loop)
    tokThink: 0,
    tokOut: 0,
    tools: 0,
    raid: false,
    members: {},
    orch: null, // orchestrator run: { run, dispatches: { did: {tokens, ms, outcome} } }
    holdFinale: 0,
    toolNames: {},
    usage: [],
    coinAcc: 0,
    dopaStart: econ.lifetime,
    failed: false,
    aborted: false,
    turnId,
    sessionId,
    live,
  };
}

function setBusy(on) {
  const was = busy;
  setBusyState(on);
  progress.sync();
  document.body.classList.toggle('busy', on);
  // the battle has the HUD while the AI works; the typing numbers start again from 0 after the turn (composer.js)
  if (on && !was) composer.hold();
  paintSendBtn();
  paintInputHint();
  renderQueue();
}

async function runTurn(text, info) {
  if (!REPLAY && /^\s*\/rewind\s*$/i.test(String(text || '')) && !attachments.items.length) {
    if (focusId && canRewindSession(hub.get(focusId))) {
      openRewindModal({ sessionId: focusId, onDone: () => afterRewind(focusId) });
    }
    return;
  }
  const wfCmd = !REPLAY && !attachments.items.length ? parseWorkflowCommand(text) : null;
  if (wfCmd) {
    launchWorkflowUi({ workflowId: wfCmd.workflowId, objective: wfCmd.objective });
    return;
  }
  const curS = focusId ? hub.get(focusId) : null;
  if (!REPLAY && curS && orchLevel(curS, orchConfig) === LAB.id) {
    // Keep the typed goal in the input until the user confirms the Scope Contract card
    $('input').value = text;
    openLabSetup(curS, {
      initialGoal: text,
      sfx,
      toast,
      busy,
      onDemo: (track) => startLabDemo({ track }),
      onSaveOrch: (o) => pickOrch(o),
      onStarted: (res, goal) => {
        $('input').value = '';
        dropDraft(curS.id);
        attachments.clear();
        if (focusId === curS.id && res && res.turnId) {
          transcript.el.querySelectorAll('.msg.sys.empty-hint').forEach((n) => n.remove());
          transcript.addUser(goal, info, [], { at: Date.now() });
          setBusy(true);
          if (!turn || turn.turnId !== res.turnId) {
            attachRun(curS.id, { turnId: res.turnId, startedAt: Date.now(), display: { text: goal, info } }, { own: true, info });
          }
        }
      },
    });
    return;
  }
  sfx.send();
  const ir = $('input').getBoundingClientRect();
  fx.burst(ir.left + ir.width / 2, ir.top, { count: 70, colors: [C.pink, C.lemon, C.cyan], speed: 600, life: 0.9, angle: -Math.PI / 2, spread: 1.4, size: 3 });
  fx.ring(ir.left + ir.width / 2, ir.top + ir.height / 2, { color: C.pink, radius: 300, width: 8, life: 0.6 });
  const { sent, text: prompt } = attachments.promptWithReplies(text, { gm: hub.get(focusId)?.kind === 'gm' });
  text = prompt;
  const files = sent.filter((a) => a.kind !== 'todo').length; // (GameMaster's TODO tags give no ITEM BONUS)
  if (files) {
    info.power += files * 40;
  }
  if (REPLAY) return runReplay(text, info, sent);

  const id = focusId || (await ensureSession());
  if (!id) return;
  const content = attachments.buildContent(text);
  // A delayed history response must never replace or follow the new live turn.
  if (focusLoading === id || focusFailed) {
    cancelHistoryLoad();
    focusFailed = false;
    focusRetryCount = 0;
    const from = hub.get(id)?.turns;
    if (!logPage && from > 0) {
      setLogPage({ id, from });
      historyMore();
    }
  }
  // Clear the submitted draft before thumbnail generation can yield to a session switch.
  const display = { text, info, ...todoTagsOf(sent) };
  transcript.el.querySelectorAll('.msg.sys.empty-hint').forEach((n) => n.remove());
  transcript.addUser(userText(text, sent), info, sent, { at: Date.now() });
  attachments.clear();
  setBusy(true);
  if (!tavern && !settings.arenaOff) mobile.turnStarted({ auto: !!settings.autoArena }); // a phone points at the arena (or goes there)
  mobile.ticker('▶', text ? lastLine(text) || text : t('main.m.sent'));
  let r;
  sendingTo = id; // its "working" update may come before the answer: this page attaches its own turn below
  try {
    display.attachments = await displayAttachments(sent);
    r = await api('POST', `/api/sessions/${id}/turn`, { content, display });
  } catch (err) {
    sendingTo = null;
    if (focusId === id) {
      setBusy(false);
      transcript.addSystem(t('main.sys.sendFailed', { error: escHtml(err.message) }));
    } else toast(err.message, C.red);
    sfx.deny();
    return;
  }
  sendingTo = null;
  if (focusId !== id) return; // you already hopped elsewhere: it keeps running in the background
  tavern?.play('ticket');
  if (turn && turn.turnId === r.turnId) return; // already joined (it began elsewhere first: never, but safe)
  attachRun(id, { turnId: r.turnId, startedAt: Date.now(), display }, { own: true, info });
}

// A turn of the session on screen that began somewhere else (the phone, another tab or window): this page joins it
// as it would when you open the session, as soon as the session's update says it runs. Not while this page sends
// its own prompt (sendingTo) or opens the session (focusLoading: focusSession attaches a running turn itself).
let sendingTo = null;
let focusLoading = null;
let focusRefresh = false; // focusLoading is a silent refresh of the shown LOG of a session that does not run
let joiningId = null;
async function joinElsewhere(id) {
  if (joiningId === id) return;
  joiningId = id;
  const my = focusSeq;
  try {
    const d = await api('GET', `/api/sessions/${id}?last=1`, undefined, { timeout: 12000 });
    if (my !== focusSeq || focusId !== id || turn || sendingTo === id || focusLoading === id || !d.run) return;
    transcript.el.querySelectorAll('.msg.sys.empty-hint').forEach((n) => n.remove()); // a new session's welcome card
    attachRun(id, d.run);
  } catch {
    /* the next update tries again */
  } finally {
    if (joiningId === id) joiningId = null;
  }
}

// ── prompts sent while the AI works ───────────────────────────────────
// A: SEND while a turn runs queues the prompt on the server (POST /queue). When the turn ends (cleared
//    or failed; after a BOSS has been answered), the server sends the first one as the next turn by itself. The
//    queue is part of the session's meta (meta.queue), so a reload or another device shows the same list.
// B: TELL NOW (Ctrl+Shift+Enter) adds the prompt to the running turn, for the AI's next step (POST /steer). Only an
//    turn that can take a message in its middle does this (meta.canSteer: our own loop, Claude Code, Codex, the
//    mock). Without it the TELL NOW button is not shown, and the key still sends: the server queues it as A and
//    says so. During a RAID the same button is ASK (meta.steerKind 'desk'): the question goes to the session's own
//    agent, which answers while the party works (the desk: server/sessions.js askDesk).
// Neither touches the battle: no drill, no POWER carried, the HUD stays the battle's. A turn started from the
// queue goes on from the POWER and MULT of the session's last turn, in the shared battle as it is (server/battle.js
// lane), not from the typing; its SCORE counts only the multiplier it added.
const QUEUE_MAX = 3;
let resumeTurnId = null; // a turn this page started from the queue: it goes on from the last battle (attachRun)
// an AI's choice card waits in this session (server/questions.js): words sent now answer it, whichever button
const questionWaiting = (s) => !!s && s.state === 'blocked' && Array.isArray(s.pendings) && s.pendings.some((p) => p.kind === 'question');
const showSteer = (s) => busy && !REPLAY && !!s?.canSteer;
// Only GameMaster's own input changes shortcuts. A pending question already routes both buttons to its answer.
function gmEnterMode(s) {
  if (!busy || REPLAY || s?.kind !== 'gm') return '';
  if (questionWaiting(s)) return 'answer';
  return showSteer(s) && s.steerKind !== 'desk' && s.steerKind !== 'board' && s.steerKind !== 'lab' ? 'tell' : '';
}

async function sendWhileBusy(text, { steer = false } = {}) {
  const id = focusId;
  if (!id || REPLAY) return;
  const submitted = attachments.items.slice();
  const { sent, text: prompt } = attachments.promptWithReplies(text, { gm: hub.get(id)?.kind === 'gm' });
  const content = attachments.buildContent(prompt);
  const display = { text: prompt, info: { power: 0, mult: 1, lines: 0 }, attachments: await displayAttachments(sent), ...todoTagsOf(sent) };
  let r;
  try {
    // (the server's steer answers a waiting card with these words; the queue would only keep them for later)
    r = await api('POST', `/api/sessions/${id}/${steer || questionWaiting(hub.get(id)) ? 'steer' : 'queue'}`, { content, display });
  } catch (err) {
    finishBusyDraft(id, submitted, text);
    sfx.deny();
    if (focusId === id) queueNote(err.message);
    toast(err.message, C.red);
    return;
  }
  finishBusyDraft(id, submitted);
  sfx.scroll('equip');
  if (id === focusId) tavern?.play('ticket');
  // The chat shows messages delivered during a turn. Show a toast if the queue action changed.
  if (r.mode === 'queued') {
    localQueue(id, (q) => (q.some((x) => x.id === r.item.id) ? q : [...q, r.item]));
    if (focusId === id) renderQueue(hub.get(id), r.item);
    const n = queueOf(hub.get(id), r.item).filter((x) => !x.manualOnly).length;
    if (steer) toast(t('main.steer.queuedInstead', { n, max: QUEUE_MAX }), C.cyan);
  } else if (r.mode === 'started') {
    // the turn had already ended: the prompt started the next one (this page joins it when the session says it runs)
    resumeTurnId = r.turnId;
    toast(t('main.queue.startedNow'), C.cyan);
  }
}

// a turn that began from a queued prompt: it goes on from the session's last turn in the shared battle (the server's
// lane: its POWER and MULT), so the arena's drill uses those, not the typing's
function startFromQueue(T, lane) {
  if (resumeTurnId === T.turnId) resumeTurnId = null;
  if (lane && lane.resumed) T.info = { power: lane.power, mult: lane.mult, lines: 0 };
}

// the session's queued prompts (meta.queue), with one just queued here that the meta does not carry yet
function queueOf(s, extra = null) {
  const q = s && Array.isArray(s.queue) ? s.queue.slice() : [];
  if (extra && !q.some((x) => x.id === extra.id)) q.push(extra);
  return q;
}

// the queued prompts above the input: one line each (cut to one line; a phone slides a long one, marquee.js),
// with FIX (edit in place), CANCEL, and SEND NOW while no turn runs, or TELL NOW while the running turn can take it
// (the row leaves the queue and goes to that turn, POST /queue/:qid/steer). Drawn from the session's meta, so a change
// made on another device shows here too. A row being edited stays as it is while its prompt is still queued.
// Every row is shown, also past QUEUE_MAX (instructions nobody read go back to the front), so each can be cancelled.
// The meta comes every 0.4 s while a turn runs: the list is drawn again only when what it shows has changed
// (queueKey), so a tap on FIX / CANCEL lands on the row it was meant for and a phone's slide goes on.
let queueNoteText = '';
let queueKey = '';
const attachCount = (item) => Number(item.attachments) || 0;
function renderQueue(s = hub.get(focusId), extra = null) {
  const box = $('queue-list');
  if (!box) return;
  const q = queueOf(s, extra);
  if (queueEditId && !q.some((x) => x.id === queueEditId)) setQueueEditId(null);
  // held: a turn from the queue failed without a word, so the server stopped sending by itself (meta.queueHold)
  const held = s && s.queueHold && q.length ? s.queueHold : null;
  // while the running turn takes words mid-turn (meta.canSteer), each row can be told to it now, by the same way as
  // the TELL NOW button: TELL NOW, ASK during a RAID (the desk), TO BOARD during a Swarm (queueAct 'steer')
  const tell = busy && !REPLAY && s && s.canSteer ? (s.steerKind === 'desk' || s.steerKind === 'board' || s.steerKind === 'lab' ? s.steerKind : 'steer') : '';
  const key = JSON.stringify([busy, tell, queueNoteText, held && held.at, q.map((x) => [x.id, x.text || '', attachCount(x), !!x.manualOnly])]);
  if (key === queueKey) return;
  queueKey = key;
  if (!q.length && !queueNoteText) {
    if (!box.hidden) {
      box.hidden = true;
      box.replaceChildren();
      pushPrompt();
    }
    return;
  }
  const editing = queueEditId ? box.querySelector(`.ql-row[data-id="${CSS.escape(queueEditId)}"]`) : null;
  const head = document.createElement('div');
  head.className = 'ql-head';
  head.innerHTML = '<b></b><span></span>';
  const slotCount = q.filter((x) => !x.manualOnly).length;
  const manualCount = q.length - slotCount;
  head.querySelector('b').textContent = `⏭ ${manualCount ? t('main.queue.countManual', { n: slotCount, max: QUEUE_MAX, m: manualCount }) : t('main.queue.count', { n: slotCount, max: QUEUE_MAX })}`;
  head.querySelector('span').textContent = t(busy ? 'main.queue.headBusy' : held ? 'main.queue.headHeld' : 'main.queue.headIdle');
  const rows = q.map((item, i) => {
    if (editing && item.id === queueEditId) return editing;
    const row = document.createElement('div');
    row.className = 'ql-row';
    row.dataset.id = item.id;
    const att = attachCount(item); // the server sends the number (queueView)
    row.innerHTML = `<i class="ql-n">${i + 1}</i><span class="ql-text"></span>${item.manualOnly ? '<small class="ql-att ql-manual"></small>' : ''}${att ? `<small class="ql-att">📎${att}</small>` : ''}` +
      `<button type="button" class="ql-btn" data-act="edit"></button><button type="button" class="ql-btn" data-act="del"></button>` +
      (!busy ? '<button type="button" class="ql-btn go" data-act="send"></button>' : tell ? '<button type="button" class="ql-btn go" data-act="steer"></button>' : '');
    row.querySelector('.ql-text').textContent = String(item.text || '').replace(/\s+/g, ' ').trim() || t('main.queue.attachOnly');
    row.querySelector('.ql-text').title = item.text || '';
    const manual = row.querySelector('.ql-manual');
    if (manual) manual.textContent = t('main.queue.manualOnly');
    row.querySelector('[data-act="edit"]').textContent = t('main.queue.edit');
    row.querySelector('[data-act="del"]').textContent = t('main.queue.cancel');
    const go = row.querySelector('[data-act="send"]');
    if (go) go.textContent = t('main.queue.sendNow');
    const now = row.querySelector('[data-act="steer"]');
    if (now) {
      now.textContent = t(tell === 'desk' ? 'main.desk.btn' : tell === 'board' ? 'main.queue.toBoard' : tell === 'lab' ? 'main.lab.btn' : 'html.steer.label');
      now.title = t('main.queue.steerTitle');
    }
    return row;
  });
  const nodes = q.length ? [head, ...rows] : [];
  // why it stopped, in full (wrapped, also on a phone at rest): the most important line of the list then
  if (held) {
    const line = document.createElement('div');
    line.className = 'ql-held';
    const err = String(held.error || '').replace(/\s+/g, ' ').trim();
    line.textContent = `⏸ ${t('main.queue.held', { error: err.length > 120 ? `${err.slice(0, 119)}…` : err || '?' })}`;
    nodes.push(line);
  }
  if (queueNoteText) {
    const note = document.createElement('div');
    note.className = 'ql-note';
    note.textContent = `⚠ ${queueNoteText}`;
    nodes.push(note);
  }
  box.replaceChildren(...nodes);
  box.hidden = false;
  pushPrompt();
}

// a reason the queue could not take or send a prompt, under the list (gone after a while)
let queueNoteTimer = 0;
function queueNote(text) {
  queueNoteText = String(text || '');
  clearTimeout(queueNoteTimer);
  queueNoteTimer = setTimeout(() => {
    queueNoteText = '';
    renderQueue();
  }, 8000);
  renderQueue();
}

function promptRowHeight(el) {
  return el && !el.hidden ? el.offsetHeight + 6 : 0;
}

function gmLinesHeight() {
  return promptRowHeight($('gmaster-kids')) + promptRowHeight($('gmaster-held'));
}

// A width or font change can rewrap the same text without a session update.
let measuredGmHeight = 0;
const gmResize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
  if (gmLinesHeight() !== measuredGmHeight) pushPrompt();
});

// the input's ">" stays beside the input when the BTW card, the queued prompts list (and GameMaster's line of its
// sessions, or the line of a RAID's crew) stands above it
function pushPrompt() {
  const box = $('queue-list');
  measuredGmHeight = gmLinesHeight();
  const h = promptRowHeight($('btw-card')) + promptRowHeight(box) + measuredGmHeight + promptRowHeight($('crew-line'));
  box.parentElement.style.setProperty('--ql-push', `${h}px`);
}

// Ephemeral /btw side-question card (web/js/btw.js): kept in memory per session, never logged.
const btw = new BtwPanel({
  el: $('btw-card'),
  onLayout: () => pushPrompt(),
  onFocusInput: () => backToInput(),
});

function interceptBtw(text, { hasAtt = false } = {}) {
  const parsed = parseBtwCommand(text);
  if (!parsed) return false;
  if (REPLAY) {
    toast(t('main.btw.noReplay'), C.red);
    return true;
  }
  if (!parsed.question) {
    toast(t('main.btw.empty'), C.cyan);
    const inp = $('input');
    if (inp) {
      inp.value = '/btw ';
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
    return true;
  }
  runBtwQuestion(parsed.question, { hasAtt });
  return true;
}

async function runBtwQuestion(question, { hasAtt = false } = {}) {
  const id = focusId || (await ensureSession());
  if (!id) return;
  const s = hub.get(id);
  if (s && !canBtwSession(s)) {
    toast(t('main.btw.unsupported'), C.red);
    return;
  }
  if (s && !s.modelReady && s.modelReason !== 'checking') {
    const ok = await verifyModelSendable(s);
    if (!ok) return;
  }
  if (hasAtt) toast(t('main.btw.textOnly'), C.cyan);
  const inp = $('input');
  if (inp) inp.value = '';
  dropDraft(id);
  if (!busy) {
    composer.hold();
    composer.render();
  }
  const latest = hub.get(id) || s;
  btw.ask(id, question, { modelLabel: latest ? latest.modelLabel : '', toolPolicy: toolPolicyForSession(latest) });
}

function queueEditStart(row) {
  const s = hub.get(focusId);
  const item = queueOf(s).find((x) => x.id === row.dataset.id);
  if (!item) return;
  setQueueEditId(item.id);
  row.classList.add('editing');
  row.innerHTML = '<textarea class="ql-edit" rows="2" spellcheck="false"></textarea><button type="button" class="ql-btn go" data-act="save"></button><button type="button" class="ql-btn" data-act="stop"></button>';
  const ta = row.querySelector('textarea');
  ta.value = item.text || '';
  row.querySelector('[data-act="save"]').textContent = t('main.queue.save');
  row.querySelector('[data-act="stop"]').textContent = t('main.queue.keep');
  if (!mobile.touch) row.querySelector('[data-act="save"]').title = 'Ctrl + ⏎';
  ta.addEventListener('keydown', (e) => {
    // Its own keys never reach the composer or a BOSS (Enter).
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      queueEditEnd();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      queueSave(row);
    }
  });
  pushPrompt();
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

function queueEditEnd() {
  setQueueEditId(null);
  const box = $('queue-list');
  box.replaceChildren(); // drawn again from the meta, the edited row too
  queueKey = '';
  renderQueue();
}

async function queueSave(row) {
  const id = focusId;
  const qid = row.dataset.id;
  const text = row.querySelector('textarea').value.trim();
  if (!text) {
    sfx.deny();
    return;
  }
  try {
    await api('PATCH', `/api/sessions/${id}/queue/${encodeURIComponent(qid)}`, { text });
  } catch (err) {
    queueNote(err.message);
    return;
  }
  sfx.scroll('equip');
  localQueue(id, (q) => q.map((x) => (x.id === qid ? { ...x, text } : x)));
  queueEditEnd();
}

// a change made here is drawn at once; the session's next meta from the server draws the list again
function localQueue(id, fn) {
  const m = hub.get(id);
  if (m && Array.isArray(m.queue)) m.queue = fn(m.queue.slice());
}

async function queueAct(row, act) {
  const id = focusId;
  const qid = row.dataset.id;
  if (!id || !qid) return;
  try {
    if (act === 'del') {
      await api('DELETE', `/api/sessions/${id}/queue/${encodeURIComponent(qid)}`);
      localQueue(id, (q) => q.filter((x) => x.id !== qid));
      if (focusId === id) renderQueue();
      toast(t('main.queue.cancelled'), C.dim);
    } else if (act === 'send') {
      const r = await api('POST', `/api/sessions/${id}/queue/${encodeURIComponent(qid)}/send`, {});
      if (r && r.turnId) resumeTurnId = r.turnId;
      sfx.scroll('equip');
    } else if (act === 'steer') {
      // the row's buttons wait for the answer (a second tap would find the prompt gone)
      for (const b of row.querySelectorAll('.ql-btn')) b.disabled = true;
      await api('POST', `/api/sessions/${id}/queue/${encodeURIComponent(qid)}/steer`, {});
      localQueue(id, (q) => q.filter((x) => x.id !== qid));
      if (focusId === id) renderQueue();
      sfx.scroll('equip');
    }
  } catch (err) {
    // it stays queued (no turn, a turn that takes no words mid-turn, attachments the way cannot carry): the reason
    // under the list, the row drawn again with its buttons
    if (act === 'steer') {
      sfx.deny();
      queueKey = '';
    }
    queueNote(err.message);
  }
}

// dev: play web/dev/replay.json instead of talking to the server
async function runReplay(text, info, sent) {
  transcript.addUser(text || '(attachments)', info, sent, { at: Date.now() });
  attachments.clear();
  setBusy(true);
  arena.resetTurn();
  setTurn(newTurn({ view: transcript.startAssistant(model), info }));
  setAbortCtl(new AbortController());
  try {
    const seek = Number(params.get('seek')) || 0;
    const wasMuted = sfx.muted;
    if (seek) sfx.setMuted(true); // don't fire a burst of sounds while fast-forwarding
    await replayTurn({
      url: REPLAY_URL,
      signal: abortCtl.signal,
      onEvent: handle,
      speed: Number(params.get('replay')) || 1,
      seek,
      hold: params.has('hold'),
      onStep: (dt) => {
        demoBot.step(dt);
        arena.frame(dt);
        fx.frame(dt);
      },
      onSeeked: () => seek && sfx.setMuted(wasMuted),
    });
  } catch (err) {
    if (abortCtl.signal.aborted) turn.aborted = true;
    else {
      turn.failed = true;
      turn.view.error(err.message);
    }
  }
  finishTurn({ outcome: turn.aborted ? 'aborted' : turn.failed ? 'error' : 'ok' });
}

// Follow a session's running turn. Events that happened before we arrived (the backlog) are
// written into the log quietly; at the live edge the arena picks up whatever is still open
// (raid, casting tools, a pending approval) and the rest plays with full effects.
function attachRun(id, run, { own = false, info = null } = {}) {
  const d = run.display || {};
  const sm = hub.get(id);
  // a turn the server started from the queue (run / meta.running origin, or this page's own SEND NOW)
  const fromQueue = run.origin === 'queue' || (!!sm && !!sm.running && sm.running.turnId === run.turnId && sm.running.origin === 'queue') || (!!resumeTurnId && resumeTurnId === run.turnId);
  const userEl = own ? null : transcript.addUser(d.text || (d.todos && d.todos.length ? '' : (d.files || []).length ? '' : '(attachments)'), d.info || { power: 0, mult: 1, lines: 0 }, historyAttachments(d.attachments, d.todos), { queued: fromQueue, from: d.from || null, notices: d.notices || null, partner: d.partner || '', files: d.files || [], at: run.startedAt });
  arena.resetTurn();
  const T = newTurn({ view: transcript.startAssistant((run.model && run.model.label) || (sm && sm.modelLabel) || model), info: info || d.info, startWall: run.startedAt, turnId: run.turnId, sessionId: id, live: own });
  T.view.turnId = run.turnId;
  T.userEl = userEl;
  T.fromQueue = fromQueue;
  setTurn(T);
  setBusy(true);
  // the shared battle goes on as it is (the server's); a turn from the queue takes the last turn's POWER and MULT
  if (fromQueue) startFromQueue(T, run.lane || null);
  const ctl = new AbortController();
  setStreamCtl(ctl);
  // events: the turn so far, kept until the live edge and then drawn at once (drawBacklog)
  const back = { tools: new Map(), wf: null, appr: new Map(), last: null, events: [] };
  // the connection: every event carries its index (seq); after a cut we ask for the events after the last one
  // we got, so nothing is shown twice and nothing is missed
  T.lastSeq = -1;
  T.link = { cut: false, tries: 0, timer: 0, sub: null, chunkAt: performance.now(), chunkWall: Date.now(), connect: null };
  const connect = () => {
    const L = T.link;
    if (turn !== T || ctl.signal.aborted) return;
    clearTimeout(L.timer);
    if (L.sub) L.sub.abort(); // a connection still hanging is replaced
    const sub = new AbortController();
    L.sub = sub;
    // Local sends also start with T.live set. Only stream.live marks the end of buffered output.
    L.atLiveEdge = false;
    ctl.signal.addEventListener('abort', () => sub.abort(), { once: true });
    L.chunkAt = performance.now();
    L.chunkWall = Date.now();
    const again = L.cut; // a reconnect: what happened meanwhile is played without sounds or banners
    if (again) setCatchingUp(true);
    let end = null;
    // before the live edge the events only go into the LOG (backlog): lean, as for a session's stored turns. After
    // it (handle) they go whole
    // device: this page's id. The first page on a turn's stream is its owner: only its coins from the AI's events
    // count (server/progress.js), so the same turn on the PC and the phone is not paid twice (T.owner)
    readSSE(`/api/sessions/${id}/stream?from=${T.lastSeq + 1}${T.live ? '' : '&lean=1'}${REPLAY ? '' : `&device=${econ.device}`}`, {
      signal: sub.signal,
      onChunk: () => {
        L.chunkAt = performance.now();
        L.chunkWall = Date.now();
      },
      onEvent: (ev) => {
        if (turn !== T || sub !== L.sub) return;
        if (ev.seq != null) {
          if (ev.seq <= T.lastSeq) return;
          T.lastSeq = ev.seq;
        }
        if (ev.type === 'stream.owner') {
          T.owner = !ev.device || ev.device === econ.device;
          return;
        }
        if (ev.type === 'stream.live') {
          T.owner = !ev.owner || ev.owner === econ.device;
          // the server says only now that this turn came from the queue: it goes on from the session's last turn
          if (ev.origin === 'queue' && !T.fromQueue) {
            T.fromQueue = true;
            if (T.userEl) transcript.markQueued(T.userEl);
            startFromQueue(T, ev.lane || null);
          } else if (T.fromQueue && ev.lane && ev.lane.resumed) T.info = { power: ev.lane.power, mult: ev.lane.mult, lines: 0 };
          linkUp(T);
          if (!T.live) {
            T.live = true;
            drawBacklog(T, back);
            catchUp(back);
          }
          L.atLiveEdge = true;
          progress.live(T);
          progress.sync();
          return;
        }
        if (ev.type === 'stream.end' || ev.type === 'stream.idle') {
          end = ev;
          return;
        }
        progress.event(T, ev);
        if (T.live) handle(ev);
        else backlog(T, back, ev);
      },
    })
      .then(() => {
        if (turn !== T || sub !== L.sub) return;
        setCatchingUp(false);
        if (!T.live) drawBacklog(T, back); // the stream stopped before its live edge: what came is drawn
        if (end && end.type === 'stream.end') return finishTurn(end); // the server says how it ended
        if (end && end.type === 'stream.idle') {
          if (T.lastSeq < 0 && !again) {
            // it finished between loading the session and connecting: just show the stored result
            detachTurn();
            focusSession(id, { force: true });
          } else endedWhileAway(T, id);
          return;
        }
        linkLost(T); // the stream closed without saying the turn ended: the turn goes on, connect again
      })
      .catch(() => {
        if (ctl.signal.aborted || turn !== T || sub !== L.sub) return;
        setCatchingUp(false);
        if (!T.live) drawBacklog(T, back);
        linkLost(T);
      });
  };
  T.link.connect = connect;
  connect();
}

// ── the turn's connection: lost → reconnect ───────────────────────────
// A phone that puts the app away, a page hidden (pagehide closes every stream) or a network that drops cuts
// the stream while the turn goes on on the server. That is not a failure: the ARENA and the LOG say the
// connection was lost and that it is reconnecting, and it reconnects by itself (now, when the page is shown
// again, when the network is back, else after 0.5 / 1 / 2 / 4 / 8 / 15 s). After LINK_TRIES failed tries it
// says so and offers a button. TURN FAILED only comes from the server's own end of the turn.
const LINK_TRIES = 6;
const LINK_WAIT = [500, 1000, 2000, 4000, 8000, 15000];
const LINK_STALE = 45000; // the server sends a heartbeat every 15 s: this long without a byte = a dead connection
function setCatchingUp(on) {
  if (catchingUp === on) return;
  setCatchingUpState(on);
  sfx.setMuted(on || !!settings.muted);
}

function linkLost(T) {
  const L = T.link;
  if (!L || turn !== T) return;
  L.cut = true;
  L.tries++;
  clearTimeout(L.timer);
  showLink(L.tries > LINK_TRIES ? 'failed' : 'retry', L.tries);
  if (L.tries <= LINK_TRIES) L.timer = setTimeout(() => L.connect(), LINK_WAIT[Math.min(L.tries - 1, LINK_WAIT.length - 1)]);
}

function linkUp(T) {
  const L = T.link;
  if (!L) return;
  clearTimeout(L.timer);
  setCatchingUp(false);
  L.cut = false;
  L.tries = 0;
  showLink(null);
}

// try again at once (the page came back, the network came back, or the button)
// Uses wall-clock Date.now() alongside performance.now() because mobile OS sleep pauses monotonic clocks.
let pageHiddenAt = 0;
function linkStaleMs(L) {
  return Math.max(performance.now() - L.chunkAt, Date.now() - (L.chunkWall || Date.now()));
}
function linkRetry(fresh = true, { force = false } = {}) {
  const T = turn;
  if (!T || !T.link) return;
  const L = T.link;
  if (L.cut) {
    if (fresh) L.tries = Math.min(L.tries, LINK_TRIES - 1);
    showLink('retry', L.tries + 1);
    L.connect();
  } else if ((force || linkStaleMs(L) > 18000) && L.sub) L.sub.abort(); // dead/suspended socket: replace it
}

// the turn ended while we were away: how it ended comes from the stored turn
async function endedWhileAway(T, id) {
  showLink(null);
  let outcome = 'ok';
  let battle = null; // the shared battle at its end, kept with the stored turn (its SCORE)
  try {
    const d = await api('GET', `/api/sessions/${id}?last=1`, undefined, { timeout: 12000 });
    const rec = (d.turns || []).find((r) => r.id === T.turnId);
    if (rec && turn === T) progress.recover(id, [rec]);
    outcome = rec ? (rec.outcome === 'ok' ? 'ok' : rec.outcome === 'aborted' ? 'aborted' : 'error') : d.session && d.session.lastOutcome === 'error' ? 'error' : 'ok';
    battle = (rec && rec.battle) || null;
  } catch {
    /* the outcome stays unknown: shown as cleared, the stored turn below says the rest */
  }
  if (turn !== T) return;
  toast(t('main.link.endedAway'), C.cyan);
  finishTurn({ outcome, battle });
  if (focusId === id) focusSession(id, { force: true, keepFocus: true, silent: true }); // the LOG gets the whole stored turn
}

// the box in the ARENA and the line in the LOG: null hides both
function showLink(state, n = 1, historyError = '') {
  const failed = state === 'failed';
  let title = failed ? t('main.link.failedTitle') : t('main.link.lost');
  if (historyError) title = failed ? t('main.history.failed') : t('main.history.retrying', { n, max: LINK_TRIES });
  for (const id of ['arena-conn', 'log-conn']) {
    const el = $(id);
    if (!el) continue;
    if (!state) {
      el.hidden = true;
      continue;
    }
    el.hidden = false;
    el.classList.toggle('failed', failed);
    el.querySelector('b').textContent = title;
    el.querySelector('span').textContent = historyError || (failed ? t('main.link.failed', { n: LINK_TRIES }) : t('main.link.retrying', { n }));
    const button = el.querySelector('button');
    button.textContent = historyError ? t('main.history.reload') : t('html.conn.retry');
    button.hidden = !failed && !historyError;
  }
  if (state && mobile.on) mobile.ticker('⚠', title);
  progress.sync();
}
for (const id of ['arena-conn', 'log-conn']) {
  const b = $(id) && $(id).querySelector('button');
  if (b)
    b.addEventListener('click', () => {
      if (focusFailed && focusId && !turn) {
        if (sendingTo !== focusId) focusSession(focusId, { force: true, keepFocus: true, silent: true });
        return;
      }
      hub.reconnect({ force: true });
      if (turn && turn.link) linkRetry(true, { force: true });
      else if (focusId) focusSession(focusId, { force: true, keepFocus: true, silent: !focusFailed });
    });
}
function onResume(kind) {
  const awayMs = pageHiddenAt ? Date.now() - pageHiddenAt : 0;
  pageHiddenAt = 0;
  const force = kind === 'online' || kind === 'pageshow' || awayMs >= 3000;
  bootRetryNow();
  linkRetry(true, { force });
  syncFocused({ force: focusFailed });
}
window.addEventListener('online', () => onResume('online'));
window.addEventListener('pageshow', (e) => onResume(e.persisted ? 'pageshow' : 'show'));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    pageHiddenAt = Date.now();
    return;
  }
  if (document.visibilityState === 'visible') onResume('visible');
});
// a connection that went silent (no heartbeat) is replaced
setInterval(() => {
  const L = turn && turn.link;
  if (L && !L.cut && L.sub && linkStaleMs(L) > LINK_STALE) L.sub.abort();
}, 5000);

// The running turn's events before the live edge (a page joining it): kept in back.events and drawn at once at the
// edge (drawBacklog). Drawn one by one, a long turn built every block it ever made (thousands of rows), only to fold
// all but the newest TURN_SHOW away
function backlog(T, back, ev) {
  back.events.push(ev);
  // Match firstContent() when reconstructing the result panel's timing.
  if (ev.type === 'prefill.start') {
    T.prefillWall = ev.t || Date.now();
  } else if ((ev.type === 'thinking.delta' || ev.type === 'text.delta' || ev.type === 'tool.call') && T.prefillWall != null) {
    if (T.firstWall == null) T.firstWall = ev.t;
  }
  switch (ev.type) {
    case 'tool.call':
      T.tools++;
      T.toolNames[ev.id] = ev.name;
      back.tools.set(ev.id, ev);
      break;
    case 'tool.result':
      back.tools.delete(ev.id);
      break;
    case 'workflow.start':
      back.wf = { wf: ev.workflow, updates: [] };
      T.raid = true;
      (ev.workflow.phases || []).forEach((p) => (p.members || []).forEach((m) => (T.members[m.id] = m.label)));
      break;
    case 'workflow.update':
      if (back.wf) back.wf.updates.push(ev);
      break;
    case 'workflow.end':
      back.wf = null;
      break;
    case 'approval.request':
      back.appr.set(ev.id, ev);
      break;
    case 'approval.resolved':
      back.appr.delete(ev.id);
      break;
    case 'orch.start':
      T.orch = { run: ev.run || {}, dispatches: {} };
      back.orch = [];
      break;
    case 'orch.party.request':
      back.gate = ev.gate;
      break;
    case 'orch.party.resolved':
      if (back.gate && back.gate.gateId === ev.gateId) back.gate = null;
      break;
    case 'rules.review.request':
      back.rulesGate = ev.gate;
      break;
    case 'rules.review.resolved':
      if (back.rulesGate && back.rulesGate.gateId === ev.gateId) back.rulesGate = null;
      break;
    case 'orch.dispatch.end':
      if (T.orch) T.orch.dispatches[ev.dispatchId] = ev;
      break;
    case 'thinking.start':
      back.think = { at: ev.t || Date.now(), text: false };
      break;
    case 'thinking.delta':
      T.tokThink += estimateTokens(ev.text);
      if (back.think) back.think.text = true;
      break;
    case 'thinking.end':
      back.think = null;
      break;
    case 'text.delta':
      T.tokOut += estimateTokens(ev.text);
      break;
    case 'usage':
      T.usage.push(ev);
      break;
    case 'error':
      T.failed = true;
      break;
    default:
      break;
  }
  // a RAID in progress: the party arena is rebuilt from these at the live edge
  if (back.orch && /^(orch|workflow|approval)\./.test(ev.type)) back.orch.push(ev);
  // a Swarm in progress: its board on the arena, the same way
  if (ev.type === 'swarm.start') back.swarm = [];
  if (back.swarm && ev.type.startsWith('swarm.')) back.swarm.push(ev);
  // a LAB run in progress: its Verification Cascade board on the arena
  if (ev.type === 'lab.start') back.lab = [];
  if (back.lab && ev.type.startsWith('lab.')) back.lab.push(ev);
  if (ev.type !== 'usage') back.last = ev.type;
}

// the turn so far, drawn: the first time as a stored turn is (only the blocks the LOG shows are built, the older
// ones wait behind "＋ 作業過程を表示": AssistantView.drawStored); what comes after a lost connection, before the
// edge, event by event onto what is there
function drawBacklog(T, back) {
  const evs = back.events;
  if (!evs.length) return;
  back.events = [];
  if (!back.drawn) {
    back.drawn = true;
    T.view.drawStored(evs, viewEvent);
  } else for (const ev of evs) viewEvent(T.view, ev);
}

function catchUp(back) {
  // a Swarm in progress: its board takes the arena with what happened so far
  if (back.swarm && back.swarm.length && turn) {
    const start = back.swarm[0];
    turn.swarm = { id: start.id, agents: (start.agents || []).map((a) => a.id) };
    const board = new SwarmBoard(arena, swarmHooks());
    board.quiet = true;
    for (const ev of back.swarm) board.onEvent(ev);
    board.quiet = false;
    arena.swarmBoard = board;
    arena.setScene('swarm');
    turn.swarmBoard = board;
  }
  // a LAB run in progress: restore its board quietly from the replayed lab.* events
  if (back.lab && back.lab.length && turn) {
    const start = back.lab[0];
    const runId = String(start.id || start.run || '');
    turn.lab = { id: runId, track: start.track === 'optimize' ? 'optimize' : 'audit' };
    const board = new LabBoard(arena, labHooks({ sessionId: turn.sessionId, runId, turnId: turn.turnId }));
    board.quiet = true;
    for (const ev of back.lab) board.onEvent(ev);
    board.quiet = false;
    arena.labBoard = board;
    arena.setScene('lab');
    turn.labBoard = board;
  }
  // a RAID in progress opens on its party arena stage (WAR ROOM, AWAITING ORDERS, RAID FIELD…)
  const partyOn = !!(back.orch && arena.orchRestore(back.orch));
  if (partyOn && turn && arena.pm && arena.pm.stage === 'plan') tapPlanner(turn);
  if (back.wf && !partyOn) {
    arena.workflowStart(back.wf.wf);
    back.wf.updates.forEach((u) => arena.workflowUpdate(u));
  }
  for (const ev of back.tools.values()) {
    arena.request('tool');
    arena.toolCall(ev, { level: cardLevel((econ.cards[ev.name] || {}).uses || 0) });
  }
  if (!back.wf && !back.tools.size) {
    if (back.think) {
      // a thinking block still open: the THINK scene counts from when it began (and says if no text came)
      arena.request('think');
      arena.thinkStart({ since: Math.min(3600, Math.max(0, (Date.now() - back.think.at) / 1000)), text: back.think.text });
    } else if (back.last === 'thinking.delta') arena.request('think');
    else if (back.last === 'text.delta') arena.request('write');
  }
  if (turn) turn.lastEvAt = performance.now(); // joined just now: the waiting count starts here
  for (const ev of back.appr.values()) openEncounter(ev);
  // a PARTY SELECT gate or a review of the prohibition suggestions still waiting: open it (from the replayed event,
  // else ask the server)
  const T = turn;
  if (back.gate) openPartyGate(back.gate, T && T.sessionId);
  else if (back.rulesGate) openRulesReview(back.rulesGate, T && T.sessionId);
  else if (T && T.sessionId) {
    const s = hub.get(T.sessionId);
    if (s && s.pending && s.pending.kind === 'party') fetchPartyGate(T.sessionId);
    else if (s && s.pending && s.pending.kind === 'rules') fetchRulesGate(T.sessionId);
  }
}

// leave a running turn without finishing it (you switched tabs; it keeps running on the server)
function detachTurn() {
  if (streamCtl) {
    streamCtl.abort();
    setStreamCtl(null);
  }
  party.close();
  if (rulesReview.pendingGate) rulesReview.close(); // it opens again when you come back (catchUp)
  workerLog.close();
  if (!turn) return;
  if (turn.link) clearTimeout(turn.link.timer);
  showLink(null);
  setCatchingUp(false);
  setTurn(null);
  demoBot.on = false;
  hideEncounter();
  setBusy(false);
  mobile.hideHints();
  // the shared battle goes on: the turn still runs on the server and counts there (server/battle.js)
}

function stopTurn() {
  if (REPLAY) {
    if (abortCtl) abortCtl.abort();
    return;
  }
  if (focusId && busy) {
    const endpoint = isReviewSession(hub.get(focusId)) ? 'stop' : 'abort';
    api('POST', `/api/sessions/${focusId}/${endpoint}`, {}).catch((err) => toast(t('main.toast.stopFailed', { error: err.message }), C.red));
  }
}

function finishTurn(end = {}) {
  const T = turn;
  if (!T) return;
  if (T.link) {
    clearTimeout(T.link.timer);
    if (T.link.sub) T.link.sub = null; // a late answer of the old connection is not this turn's any more
  }
  showLink(null);
  setCatchingUp(false);
  if (T.sessionId) refreshCtxChip(T.sessionId);
  setStreamCtl(null);
  demoBot.on = false;
  if (encounter.active) closeEncounter('deny', false);
  encounter.queue = [];
  hazard.closeAll();
  if (party.pendingGate || party.mode === 'replanning') party.close();
  if (rulesReview.pendingGate) rulesReview.close();
  setBusy(false);
  mobile.turnEnded({ auto: !!settings.autoArena });
  if (T.lineText || end.outcome) mobile.ticker((end.outcome || 'ok') === 'ok' ? '✓' : '✗', T.lineText || t((end.outcome || 'ok') === 'ok' ? 'main.m.cleared' : 'main.m.stopped'), { done: true });
  setAbortCtl(null);
  const outcome = end.outcome || 'ok';
  if (outcome === 'ok' && T.sessionId === focusId) tavern?.play('report');
  kujira.react(outcome === 'ok' ? 'done' : 'fail', outcome === 'ok' ? 2.6 : 2.4);
  if (outcome === 'aborted') {
    T.aborted = true;
    T.view.error('aborted');
  } else if (outcome !== 'ok') T.failed = true;

  const time = (Date.now() - T.startWall) / 1000;
  const ttft = T.firstWall ? (T.firstWall - T.startWall) / 1000 : T.firstAt ? (T.firstAt - T.start) / 1000 : null;
  const promptSum = T.usage.reduce((a, u) => a + (u.prompt || 0), 0);
  const cacheKnown = T.usage.filter((u) => u.cacheHit != null);
  const cacheSum = cacheKnown.reduce((a, u) => a + u.cacheHit, 0);
  const promptKnown = cacheKnown.reduce((a, u) => a + (u.prompt || 0), 0);
  // the shared battle at the turn's end comes from the server with stream.end (end.battle: the multiplier, the
  // turn's POWER and MULT; a queued turn's added multiplier). REPLAY's comes from this page's own battle
  const battleAtEnd = end.battle || (REPLAY ? heat.localEnd(outcome) : null);
  // the turn keeps the colour it ended at (without the server's battle: the screen's own stage now)
  T.view.palette(battleAtEnd && battleAtEnd.color != null ? battleAtEnd.color : Number(root.dataset.tier || 0));
  // (at: when it ended, the server's time of stream.end: its time in the AGENT row's bottom right corner)
  const base = { time, ttft, tokIn: promptSum, tokOut: T.tokOut, tokThink: T.tokThink, cacheRate: promptKnown ? cacheSum / promptKnown : null, tools: T.tools, raid: T.raid, failed: T.failed, aborted: T.aborted, at: Number(end.t) || Date.now() };
  const guess = localResult(T, battleAtEnd);
  if (T.sessionId && T.sessionId === focusId) {
    const prev = loadedState && loadedState.id === focusId ? loadedState : null;
    const m = hub.get(focusId);
    loadedState = {
      id: focusId,
      turns: Math.max(prev ? prev.turns + 1 : 1, (m && m.turns) || 0),
      lastTurnId: T.turnId || (prev && prev.lastTurnId) || null,
      updatedAt: Number(end.t) || Date.now(),
      state: outcome === 'error' ? 'error' : 'idle',
    };
  }
  setTurn(null);
  // The result (rank, STREAK, SCORE and the Cr it pays) is the server's, once per turn whatever page asks
  // (server/progress.js): this page sends the Cr it just earned first, then shows what comes back. Without the
  // server it shows its own guess (the server still pays the turn, a little later)
  if (REPLAY || !T.turnId) showTurnResult(T, base, guess, { ttft });
  else econ.result(T.turnId).then((res) => showTurnResult(T, base, res || guess, { ttft }));
}

// this page's own idea of a turn's result: REPLAY, or the server out of reach. Nothing is paid by it
function localResult(T, b) {
  const cleared = !T.failed && !T.aborted;
  const earned = Math.max(0, Math.round(econ.lifetime - T.dopaStart));
  const { rank, ratio } = rankOf(earned, econ.level);
  const streak = cleared ? econ.streakNow(T.startWall || Date.now()) + 1 : 0;
  const score = scoreOf(b, { rank, ok: cleared, streak, streakMult: streakMult(streak) });
  return { rank: cleared ? rank : '✗', ratio, earned, cleared, failed: !!T.failed, aborted: !!T.aborted, streak, lostStreak: 0, bestBefore: (econ.streak && econ.streak.best) || 0, score, scoreBonus: 0, guess: true };
}

// the RESULT screen, the LOG footer, the payout and STREAK lines, from a turn's result
function showTurnResult(T, base, res, { ttft = null } = {}) {
  const cleared = !!res.cleared;
  const rank = res.rank === '✗' ? 'C' : res.rank;
  const dopa = res.earned || 0;
  const ratio = res.ratio || 0;
  const score = res.score || null;
  const scoreBonus = res.scoreBonus || 0;
  const { streak = 0, lostStreak = 0 } = res;
  heat.result({ rank, ok: cleared });
  const stats = { ...base, score, scoreBonus, dopa, rank };
  if (!turn) {
    arena.showResult({ ...stats, cleared });
    tavern?.settleGlasses();
  }
  T.view.finish(stats);
  const loot = arena.wr ? { jackpots: arena.wr.jackpots, cashouts: arena.wr.cashouts } : { jackpots: 0, cashouts: 0 };
  let finale = 0;
  // a Swarm, LAB or RAID that reached its goal already ran its payout finale on the arena: no second one here
  if (cleared && !T.swarmFinale && !T.partyFinale && !T.labFinale) {
    if (loot.jackpots >= 3 || ratio >= 0.6 || (rank === 'S' && loot.jackpots >= 1)) finale = 3;
    else if (loot.jackpots >= 2 || loot.cashouts >= 1 || ratio >= 0.3) finale = 2;
    else if (loot.jackpots >= 1 || ratio >= 0.15) finale = 1;
  }
  if (!cleared) sfx.fail();
  else if (finale) {
    setTimeout(() => payoutFinale(dopa, finale, rank, T.turnId), 600 + (T.holdFinale || 0)); // let a RAID rank-up banner finish first
  } else if (!T.swarmFinale && !T.partyFinale && !T.labFinale) {
    sfx.clear(rank);
    if (rank === 'S') celebrate(4, 'S RANK!!', { sub: `+${fmt(dopa)} ◆`, color: C.lemon, kind: 'rank', award: 'result', turnId: T.turnId });
    else if (rank === 'A') celebrate(2, 'A RANK!', { sub: `+${fmt(dopa)} ◆`, color: C.pink, kind: 'rank', award: 'result', turnId: T.turnId });
    else if (arena.tavernServe) showBanner(`RANK ${rank}`, { kind: 'rank', sub: `+${fmt(dopa)} ◆` });
  }
  if (score && score.score) {
    setLastScore(score.score);
    if (scoreBonus) setTimeout(() => flyCoins(Math.min(14, 3 + Math.floor(Math.log2(scoreBonus + 1))), arenaCenter(), C.lemon), 1900);
  }
  if (streak >= 2) {
    setTimeout(() => sfx.streakUp(streak), 1500);
    if (STREAK_MARKS.includes(streak)) setTimeout(() => celebrate(streak >= 10 ? 3 : 2, `STREAK ${streak}!`, { sub: `SCORE ×${streakMult(streak).toFixed(1)}${streakFloor(streak) > streakFloor(streak - 1) ? ` · FLOOR ${STAGE_TAG[streakFloor(streak)]}` : ''}`, color: C.orange, kind: 'rank', award: 'streak', turnId: T.turnId }), 2600 + (T.holdFinale || 0));
  }
  if (lostStreak >= 2) {
    setTimeout(() => sfx.streakBreak(), 700);
  }
  renderStreak();
  refreshShopBadge();
  if (T.sessionId && !REPLAY) {
    const body = { turnStats: { turnId: T.turnId, rank: res.rank, dopa: Math.round(dopa), ttft } };
    if (!document.hidden) body.seen = true;
    api('PATCH', `/api/sessions/${T.sessionId}`, body)
      .then((m) => hub.upsert(m))
      .catch(() => {});
  }
}

// ── sessions ──────────────────────────────────────────────────────────
const LAST_FOCUS_KEY = 'adhd-herness:focus'; // old app name kept on purpose: saved progress and settings carry over
let focusSeq = 0;
const hueColor = (s) => (s ? `hsl(${s.hue} 90% 66%)` : C.ink);
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
let readyHtml = '';

// a prompt's attachments for its LOG row; todos: GameMaster's TODO items put on it (display.todos), as tags after them
function historyAttachments(list = [], todos = []) {
  return [...(list || []).map((a) => ({ ...a, dataUrl: a.thumb || '' })), ...(Array.isArray(todos) ? todos : []).map((x) => ({ kind: 'todo', id: x.id, todoKind: x.kind, name: x.text || '' }))];
}

// (the files and images: GameMaster's TODO tags go as display.todos, todoTagsOf)
async function displayAttachments(sent) {
  return Promise.all(
    sent
      .filter((a) => a.kind !== 'todo')
      .map(async (a) => (a.kind === 'image' ? { kind: 'image', name: a.name, w: a.w, h: a.h, thumb: await thumbnail(a.dataUrl, 220).catch(() => '') } : { kind: 'file', name: a.name, lines: a.lines })),
  );
}
// GameMaster's TODO tags of a prompt → { todos } for its display (nothing when there are none)
function todoTagsOf(sent) {
  const todos = attachments.todoTags(sent);
  return todos.length ? { todos } : {};
}
// the words of a prompt's LOG row: what was typed; "(attachments)" for files alone; nothing for TODO tags alone
const userText = (text, list = []) => text || (list.some((a) => a.kind === 'todo') ? '' : '(attachments)');

function turnStats(t) {
  const usage = t.events.filter((e) => e.type === 'usage');
  const promptSum = usage.reduce((a, u) => a + (u.prompt || 0), 0);
  const cacheKnown = usage.filter((u) => u.cacheHit != null);
  const promptKnown = cacheKnown.reduce((a, u) => a + (u.prompt || 0), 0);
  // TTFT uses the first content that could be shown after prefill.
  const pi = t.events.findIndex((e) => e.type === 'prefill.start');
  const pe = pi < 0 ? null : t.events.slice(pi).find((e) => e.type === 'thinking.delta' || e.type === 'text.delta' || e.type === 'tool.call');
  const cs = t.clientStats || {};
  const st = t.stats || {};
  return {
    time: ((t.endedAt || t.startedAt) - t.startedAt) / 1000,
    ttft: cs.ttft != null ? cs.ttft : pe ? (pe.t - t.startedAt) / 1000 : null,
    tokIn: promptSum,
    tokOut: st.tokOut || 0,
    cacheRate: promptKnown ? cacheKnown.reduce((a, u) => a + u.cacheHit, 0) / promptKnown : null,
    tools: st.tools || 0,
    rank: cs.rank || ({ ok: '·', aborted: '■' }[t.outcome] || '✗'),
    dopa: cs.dopa || 0,
  };
}

function renderHistory(d) {
  const s = d.session;
  if (!d.turns.length && !d.run && s.kind === 'character') {
    transcript.addSystem(escHtml(t('studio.empty'))).classList.add('empty-hint');
    return;
  }
  if (!d.turns.length && !d.run) {
    const div = transcript.addSystem(
      `<img class="welcome-logo" src="/assets/branding/logo/crunch-logo.png" alt="Crunch Code" width="420" height="140">` +
        `${t('main.empty.intro', { name: `${escHtml(s.sigil)} ${escHtml(s.title)}` })}<br>` +
        `<span class="setup-line">📁 <code title="${escHtml(s.workspace || '')}">${escHtml(s.workspace || t('main.folder.unset'))}</code> <button class="chip mini" data-act="setup">${t('main.empty.changeSetup')}</button></span>` +
        `<span class="setup-line">🤖 <b>${escHtml(s.modelLabel)}</b>${s.modelReady ? '' : ` <span class="c-red">${t(isRetiredModelRef(s.modelRef) ? 'main.empty.retired' : 'main.empty.noKey')}</span>`} <button class="chip mini" data-act="model">${t('main.empty.swap')}</button> <button class="chip mini" data-act="models">${t('main.empty.addModels')}</button></span><br>${readyHtml}`,
    );
    div.classList.add('empty-hint');
    return;
  }
  const quiet = transcript.quiet;
  transcript.quiet = true; // old turns: their pictures don't make くじら call out, and nothing is measured
  try {
    drawTurns(d.turns, canRewindSession(s), d.turnsFrom || 0);
    for (const rw of Array.isArray(s.rewinds) ? s.rewinds : []) {
      transcript.addRewindBanner(rewindBanner(rw));
    }
    flushText(); // the turns' text drawn now: the LOG is laid out once, with it, for the scroll below
  } finally {
    transcript.quiet = quiet;
  }
  setLogPage({ id: s.id, from: d.turnsFrom || 0 });
  historyMore();
  transcript.scroll(true);
  // pictures and formulas may still change the height: go to the bottom again on the next frame
  requestAnimationFrame(() => transcript.scroll(true));
}

function drawTurns(turns, canRewind = false, startIndex = 0) {
  turns.forEach((rec, i) => {
    const turnId = rec.id || `idx:${startIndex + i}`;
    const disp = rec.display || {};
    transcript.addUser(disp.text || (disp.todos && disp.todos.length ? '' : (disp.files || []).length ? '' : '(attachments)'), disp.info || { power: 0, mult: 1, lines: 0 }, historyAttachments(disp.attachments, disp.todos), { queued: rec.origin === 'queue', from: disp.from || null, notices: disp.notices || null, partner: disp.partner || '', files: disp.files || [], at: rec.startedAt, turnId: rec.id, canRewind });
    const v = transcript.startAssistant(rec.model ? `${rec.model.label}${rec.effort ? ` · ◎${rec.effort}` : ''}` : model);
    v.turnId = turnId; // a tool output left out (lean) and bookmarks use it (deterministic fallback for legacy turns)
    v.stored = true; // a turn that ended: a partner's waiting time is not counted on (transcript.js partner)
    v.drawStored(rec.events, viewEvent); // only the blocks it shows are built (transcript.js)
    if (rec.outcome === 'interrupted' && rec.kind === 'swarm') {
      v.crew = null;
      v.push(swarmRecoveryCard(transcript.sid, rec.id), 'swarm');
    } else if (rec.outcome === 'interrupted') v.error(t('main.err.interrupted'));
    else if (rec.outcome === 'aborted') v.error('aborted');
    v.palette(rec.battle ? rec.battle.color : 0); // the colour stage kept with the stored turn (older turns: the lowest colour stage)
    v.finish({ ...turnStats(rec), at: rec.endedAt, outcome: rec.outcome }); // (at: its time in the row's bottom right corner)
  });
}

// A long session opens with only its newest turns; the older ones come a page at a time as you scroll up
// (a line at the top of the LOG loads the next page when it comes near, or on a click). 3, not 6: opening a
// session lays out every row of the turns it draws, and on a phone six long turns took about 1.4 s, three 0.85 s
const HISTORY_PAGE = 3;
let moreObserver = null;
let loadingOlder = null;

function historyMore() {
  const el = $('transcript');
  let row = el.querySelector(':scope > .history-more');
  if (!logPage || !logPage.from) {
    if (row) row.remove();
    return;
  }
  if (!row) {
    row = document.createElement('button');
    row.type = 'button';
    row.className = 'history-more';
    row.addEventListener('click', loadOlder);
    el.insertBefore(row, el.firstChild);
    if (moreObserver) moreObserver.disconnect();
    if ('IntersectionObserver' in window) {
      moreObserver = new IntersectionObserver((list) => list.some((e) => e.isIntersecting) && loadOlder(), { root: el, rootMargin: '400px 0px 0px 0px' });
      moreObserver.observe(row);
    }
  }
  row.textContent = t('main.history.more', { n: logPage.from });
}

async function loadOlder() {
  const page = logPage;
  if (!page?.from || loadingOlder === page) return;
  const { id, from } = page;
  loadingOlder = page;
  const row = $('transcript').querySelector(':scope > .history-more');
  if (row) row.textContent = t('main.history.loading');
  let more = false;
  try {
    const d = await api('GET', `/api/sessions/${id}/turns?before=${from}&limit=${HISTORY_PAGE}&lean=1`);
    if (logPage !== page || focusId !== id) return;
    if (!Array.isArray(d?.turns)) throw new Error(t('main.history.incomplete'));
    transcript.prepend(() => drawTurns(d.turns, canRewindSession(hub.get(id)), d.from || 0));
    logPage.from = d.from;
    // a short page may leave the line still in view (no new intersection to wake the observer): go on
    const r = $('transcript').querySelector(':scope > .history-more');
    more = !!(r && logPage.from && r.getBoundingClientRect().bottom > $('transcript').getBoundingClientRect().top - 400);
  } catch (err) {
    if (logPage === page) toast(err.message, C.red);
  } finally {
    if (loadingOlder === page) loadingOlder = null;
    if (logPage === page) historyMore();
  }
  if (more && logPage === page) loadOlder();
}

// the mascot (GUILD → CHARACTERS): its cut-ins, its face next to the input, the arena heroes
function setMascot(id) {
  settings.mascot = id;
  saveSettings();
  cutin.load(id);
  kujira.loadPortrait(id);
  arena.loadHero(id);
  casino.setMascot(tavern ? 'kujira' : id);
}

// The tavern host and the 2D mascot can be different characters on this device.
function setTavernHost(character) {
  settings.tavernHost = character.id;
  saveSettings();
  tavern?.setHost(character);
}

// the characters (for their faces in PARTY SELECT): a summary list, loaded at start and after changes
function loadCharList() {
  api('GET', '/api/characters')
    .then((d) => {
      setCharList((d && d.characters) || []);
      tavern?.setHost(charList.find((c) => c.id === settings.tavernHost));
    })
    .catch(() => {});
}

// who plays whom in the arena: key = a model ref ("codex/gpt-5.1-codex") or a provider ("codex");
// id = a character, or '' to go back to the default (the provider's character, then the mascot)
function setCast(key, id) {
  const cast = { ...(settings.cast || {}) };
  if (id) cast[key] = id;
  else delete cast[key];
  settings.cast = cast;
  saveSettings();
  arena.setCast(cast);
}

let identityId = null; // the session the phone ticker speaks about
function applySessionIdentity(s) {
  studio.sync(s);
  reviewLock.sync(s);
  if (isReviewSession(s) && openPopover()) openPopover().close();
  if ((s && s.id) !== identityId) {
    identityId = s && s.id;
    mobile.ticker(null); // another session: its own line comes with its next turn
  }
  const tag = $('log-session');
  if (!s) {
    tag.hidden = true;
    renderQueue(null);
    return;
  }
  tag.hidden = false;
  tag.textContent = `${s.sigil} ${s.title} · 📁 ${s.folder}`;
  tag.title = `${s.workspace || ''}${s.branch ? `  ⎇ ${s.branch}` : ''}\n🤖 ${s.modelLabel}`;
  root.style.setProperty('--s-hue', s.hue);
  updateComposerMeta(s);
  updateBadge();
  paintGmKids();
  paintGmButton();
  paintCrewSoon();
}

// ── GRIMOIRE: what the model reads besides the conversation ─────────────
function openGrimoire(focus) {
  const s = hub.get(focusId);
  if (!s) {
    toast(t('main.toast.grimoireNoSession'), C.dim);
    return;
  }
  modelMenu.close();
  grimoire.open(s, { focus });
}

// the 📜 chip: how many AGENTS.md files this session's folder gives the model
let ctxSeq = 0;
async function refreshCtxChip(id) {
  const b = $('btn-ctx');
  if (!id || REPLAY) {
    b.textContent = '📜 —';
    return;
  }
  const my = ++ctxSeq;
  let d;
  try {
    d = await api('GET', `/api/sessions/${id}/context`);
  } catch {
    if (my === ctxSeq) b.textContent = '📜 ?';
    return;
  }
  if (my !== ctxSeq || id !== focusId) return;
  const used = d.instructions.files.filter((f) => !f.omitted);
  b.innerHTML = `📜 <span>${used.length ? `AGENTS ×${used.length}` : t('main.ctx.none')}</span>${d.instructions.pending && used.length ? ' <small>⟳</small>' : ''}`;
  b.classList.toggle('has', used.length > 0);
  const lines = used.length ? used.map((f) => t(f.scope === 'global' ? 'main.ctx.fileGlobal' : 'main.ctx.fileFolder', { path: f.path })) : [t('main.ctx.noneHint')];
  if (d.instructions.pending && used.length) lines.push(t('main.ctx.pending'));
  b.title = [t('main.ctx.title'), ...lines].join('\n');
}

const isRetiredModelRef = (ref) => /^crunchserver\//i.test(String(ref || '').trim());

// the folder + model chips under the chat input
function updateComposerMeta(s) {
  const ws = $('btn-ws');
  const mb = $('btn-model');
  if (!s) return;
  const retired = isRetiredModelRef(s.modelRef);
  ws.textContent = `📁 ${s.folder}${s.branch ? ` ⎇ ${s.branch}` : ''}`;
  ws.title = `${s.workspace || t('main.folder.unset')}\n${s.turns ? t('main.ws.locked') : t('main.ws.clickToChange')}`;
  ws.classList.toggle('warn', !!s.wsMissing);
  mb.innerHTML = `🤖 <span></span>${!retired && s.effort ? ` <small>◎${s.effort}</small>` : ''} ▾`;
  mb.querySelector('span').textContent = retired ? t('main.model.choose') : s.modelHarness ? `${s.modelHarness} · ${s.modelLabel}` : s.modelLabel;
  mb.classList.toggle('harness', !retired && !!s.modelHarness);
  mb.classList.toggle('retired', retired);
  paintKnob(s);
  mb.title = retired
    ? `${s.modelRef} ${t('main.empty.retired')}\n${t('main.model.clickToSwap')}`
    : `${s.modelRef}${s.modelVision ? t('main.model.vision') : ''}\n${t('main.model.clickToSwap')}`;
  mb.classList.toggle('warn', !s.modelReady);
  updateOrchChip(s);
  paintEquipChip($('btn-equip'), s, equipStore, s.equipWorks === false);
}

function checkSendable() {
  if (REPLAY) return true;
  const s = hub.get(focusId);
  if (!s) return true; // a session is created with the defaults on send
  if (isReviewSession(s)) return false;
  if (s.wsMissing) {
    toast(t('main.toast.wsMissing'), C.red);
    setupSession();
    return false;
  }
  if (s.modelReady) return true;
  return verifyModelSendable(s);
}

async function verifyModelSendable(cached) {
  let s = cached;
  try {
    const r = await api('GET', '/api/sessions');
    if (r && Array.isArray(r.sessions)) {
      for (const m of r.sessions) hub.upsert(m);
      const fresh = hub.get(cached.id);
      if (fresh) s = fresh;
    }
  } catch {
    /* keep cached state if server is unreachable */
  }
  if (focusId !== cached.id) return false;
  if (s.modelReady) return true;
  // A harness probe is still running right after server boot: let POST /turn wait for it
  // instead of blocking locally with an "API key not set" toast.
  if (s.modelReason === 'checking') return true;
  toast(isRetiredModelRef(s.modelRef) ? t('main.toast.modelRetired') : t('main.toast.modelNoKey', { model: s.modelLabel }), C.red);
  modelMenu.open(s);
  return false;
}

function switchFx(s) {
  const r = $('transcript').getBoundingClientRect();
  $('transcript').animate([{ opacity: 0.2, transform: 'translateX(18px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,1,.3,1)' });
  fx.ring(r.left + 60, r.top + 10, { color: hueColor(s), radius: 160, width: 5, life: 0.4 });
}

// Track what is currently drawn in the LOG so reconnects / background resumes can detect stale views.
let focusAbortCtl = null;
let focusRetryTimer = 0;
let focusRetryCount = 0;
let focusFailed = false;
let loadedState = null;

function recordLoadedState(session, turns) {
  if (!session) return;
  const lastRec = Array.isArray(turns) && turns.length ? turns[turns.length - 1] : null;
  loadedState = {
    id: session.id,
    turns: session.turns || (Array.isArray(turns) ? turns.length : 0),
    lastTurnId: (session.lastTurn && session.lastTurn.id) || (lastRec && lastRec.id) || null,
    updatedAt: session.updatedAt || 0,
    rewindSeq: session.rewindSeq || 0,
    state: session.state || 'idle',
  };
}

function isFocusedStale(meta) {
  if (!meta || meta.id !== focusId) return false;
  if (REPLAY || turn || sendingTo === focusId || focusLoading === focusId) return false;
  if (focusFailed || !loadedState || loadedState.id !== meta.id || !transcript.el.childElementCount) return true;
  if (isRunning(meta)) return true;
  if ((meta.turns || 0) !== loadedState.turns) return true;
  if ((meta.rewindSeq || 0) !== loadedState.rewindSeq) return true;
  if (meta.lastTurn && meta.lastTurn.id && meta.lastTurn.id !== loadedState.lastTurnId) return true;
  if ((loadedState.state === 'working' || loadedState.state === 'blocked') && meta.state !== loadedState.state) return true;
  return false;
}

function syncFocused({ force = false } = {}) {
  if (REPLAY || !focusId || focusLoading === focusId || sendingTo === focusId || turn) return;
  if (focusFailed && !force) return; // history retries have their own timer
  const m = hub.get(focusId);
  if (force || (m && isFocusedStale(m))) {
    focusSession(focusId, { force: true, keepFocus: true, silent: true });
  }
}

function resetSessionLog(id) {
  setLogPage(null);
  moreObserver?.disconnect();
  transcript.clear();
  transcript.sid = id;
  arena.resetTurn();
  arena.encounterDismiss();
}

function cancelHistoryLoad() {
  focusSeq++;
  clearTimeout(focusRetryTimer);
  focusRetryTimer = 0;
  focusAbortCtl?.abort();
  focusAbortCtl = null;
  focusLoading = null;
  transcript.pendingHistory?.remove();
  if (focusFailed) showLink(null);
}

// keepFocus: the focus stays where it is (the model menu stays open while its levels are picked: newsession.js)
// silent: background refresh of the same session; keeps existing LOG visible until fresh data arrives
async function focusSession(id, { force = false, keepFocus = false, silent = false } = {}) {
  if (!id) return;
  const same = id === focusId;
  if (!silent) tavern?.open(!same);
  if (same && !force && !focusFailed && !isFocusedStale(hub.get(id))) return;
  const retrying = same && (focusFailed || focusLoading === id);
  cancelHistoryLoad();
  const my = focusSeq;
  const prevId = focusId;
  const reqCtl = (focusAbortCtl = new AbortController());
  const keepView = silent && same && loadedState && loadedState.id === id;
  // the input's draft stays with the session it was typed for; this session's own draft comes into the box
  if (!same) {
    stashDraft(prevId);
    restoreDraft(id);
    diffView.close({ quiet: true });
    focusRetryCount = 0;
    focusFailed = false;
    loadedState = null;
  }
  detachTurn();
  setFocusId(id);
  btw.showSession(id);
  try {
    localStorage.setItem(LAST_FOCUS_KEY, id);
  } catch {
    /* non-persistent */
  }
  // the URL names the session, so a reload (or a bookmark) comes back to it
  if (location.hash.slice(1) !== id) history.replaceState(null, '', `${location.pathname}${location.search}#${id}`);
  const meta = hub.get(id);
  applySessionIdentity(meta);
  if (!same) tavern?.updateBoard();
  refreshCtxChip(id);
  bar.render();
  xboss.sync({ quiet: !prevId || silent }); // this session's items leave the cards; the one you left joins them
  gmTodo.sync(); // mark the items on this session's draft
  let d;
  let pending;
  let drawing = false;
  focusLoading = id;
  focusRefresh = keepView && !isRunning(meta);
  progress.session(meta?.seq);
  try {
    if (!keepView) {
      resetSessionLog(id);
      pending = transcript.opening(() => {
        if (my === focusSeq && id === focusId && !turn && sendingTo !== id) {
          focusSession(id, { force: true, keepFocus: true, silent: true });
        }
      });
    }
    if (!silent && prevId && !same) {
      try {
        sfx.sessionSwitch(meta ? meta.hue : 0);
        switchFx(meta);
      } catch {
        // A suspended audio context or unavailable animation must not block the LOG.
      }
    }
    // On a weak connection get the latest turn first. historyMore still offers all older turns.
    const last = retrying ? 1 : HISTORY_PAGE;
    d = await api('GET', `/api/sessions/${id}?last=${last}&lean=1`, undefined, { signal: reqCtl.signal, timeout: 12000 });
    if (my !== focusSeq || id !== focusId) return;
    // A successful HTTP status does not mean the body made it to the phone.
    if (d?.session?.id !== id || !Array.isArray(d.turns)) throw new Error(t('main.history.incomplete'));
    drawing = true;
    pending?.remove();
    hub.upsert(d.session);
    if (keepView) resetSessionLog(id);
    renderHistory(d);
    progress.recover(id, d.turns);
    recordLoadedState(d.session, d.turns);
  } catch (err) {
    if (my !== focusSeq || id !== focusId) return;
    pending?.remove();
    focusFailed = true;
    focusRetryCount++;
    const reason = drawing ? t('main.history.drawFailed') : (err?.status && err.message) || t('main.history.incomplete');
    showLink(focusRetryCount > LINK_TRIES ? 'failed' : 'retry', focusRetryCount, reason);
    if (drawing && !turn && sendingTo !== id) {
      loadedState = null;
      setLogPage(null);
      moreObserver?.disconnect();
      transcript.clear();
    }
    if (focusRetryCount <= LINK_TRIES) {
      const wait = LINK_WAIT[Math.min(focusRetryCount - 1, LINK_WAIT.length - 1)];
      focusRetryTimer = setTimeout(() => {
        focusRetryTimer = 0;
        if (my === focusSeq && focusId === id && focusFailed && !turn && sendingTo !== id) {
          focusSession(id, { force: true, keepFocus: true, silent: true });
        }
      }, wait);
    }
    return;
  } finally {
    // A cancelled request for A may finish after A → B → A. Only the latest
    // request owns the loading flag, even if the two session IDs are equal.
    if (focusAbortCtl === reqCtl) {
      focusAbortCtl = null;
      focusLoading = null;
    }
    pending?.remove();
  }
  focusFailed = false;
  focusRetryCount = 0;
  showLink(null);
  if (d.session.archived && !(d.session.kind === 'review' && d.session.review && d.session.review.state === 'closed')) {
    api('PATCH', `/api/sessions/${id}`, { archived: false }).then((m) => hub.upsert(m)).catch(() => {});
  }
  paintCrewSoon(); // its newest turn a RAID or a Swarm: the line of its crew
  restoreWorkflowRuns(id, my);
  gmCards.sync({ quiet: true }); // GameMaster's chat: the cards of what its sessions wait for, under its LOG
  gmTodo.sync();
  if (d.run) attachRun(id, d.run);
  // a turn that began while this page was loading the session: its update came before the history (joined now)
  else if (isRunning(hub.get(id))) joinElsewhere(id);
  else if (d.session.unseen && !document.hidden) collect(d.session);
  if (!encounter.active && !keepFocus && !silent) focusInput();
}

// a finished background turn pays out when you come to look at it (done → seen)
// The server pays it (server/progress.js collect): 6 tenths of what watching would have paid, and Loot Link's share
// for every colour stage the shared battle had when the turn ended. Once, whatever page opens it first
function collect(meta) {
  api('PATCH', `/api/sessions/${meta.id}`, { seen: true })
    .then((m) => {
      const loot = m && m.loot;
      if (m) delete m.loot;
      if (m && loadedState && loadedState.id === m.id) {
        loadedState.state = m.state || loadedState.state;
        loadedState.updatedAt = Math.max(loadedState.updatedAt || 0, m.updatedAt || 0);
      }
      hub.upsert(m);
      if (!loot) return;
      if (loot.failed) return sfx.fail();
      if (!(loot.amount > 0)) return;
      lootEffect([{ meta, loot }], bar.rect(meta.id));
    })
    .catch(() => {});
}

// Collecting one or more sessions' loot plays one celebration for the total.
function lootEffect(list, from) {
  const paid = list.filter((x) => x && x.loot && x.loot.amount > 0);
  if (!paid.length) return;
  const total = paid.reduce((k, x) => k + x.loot.amount, 0);
  const stageOf = (loot) => (loot.stage > 0 ? ` · STAGE ${loot.stage} +${Math.round((loot.bonus || 0) * 100)}%` : '');
  flyCoins(Math.min(28, 14 * paid.length), from ? { x: from.left + from.width / 2, y: from.top + from.height / 2 } : arenaCenter(), C.cyan);
  sfx.chestOpen();
  const sub = paid.length === 1 ? t('main.loot.idleSub', { amount: fmtBig(total) }) + stageOf(paid[0].loot) : t('gmaster.loot.allSub', { amount: fmtBig(total), n: paid.length });
  const ids = paid.map(({ meta }) => meta?.lastTurn?.id);
  const receipt = ids.every(Boolean) ? 'loot:' + ids.sort().join(',') : undefined;
  celebrate(2, 'LOOT COLLECTED!', { kind: 'money', award: 'loot', receipt, color: C.cyan, sub });
}

async function createSession() {
  const m = await api('POST', '/api/sessions', {});
  hub.upsert(m);
  return m;
}

// reuse an empty tab instead of piling up blank ones
async function ensureSession() {
  const empty = hub.open().find((s) => !s.turns && !isRunning(s));
  try {
    const target = empty || (await createSession());
    await focusSession(target.id);
    return target.id;
  } catch (err) {
    toast(t('main.toast.createFailed', { error: err.message }), C.red);
    return null;
  }
}

async function newSession({ group } = {}) {
  sfx.init();
  const res = await newDialog.open({ mode: 'new', group });
  if (!res) return;
  const cur = hub.get(focusId);
  try {
    let meta;
    // Creating from the board must never move the last focused session
    // (which could be empty and belong to a different group).
    if (group === undefined && cur && !cur.turns && !isRunning(cur)) {
      const body = { workspace: res.workspace, modelRef: res.modelRef, effort: res.effort, permission: res.permission, orch: res.orch };
      if (res.title) body.title = res.title;
      if (res.groupName) body.groupName = res.groupName;
      else if (res.group) body.group = res.group;
      meta = await api('PATCH', `/api/sessions/${cur.id}`, body);
      if (res.groupName) {
        const gr = await api('GET', '/api/groups').catch(() => null);
        if (gr && Array.isArray(gr.groups)) hub.setGroups(gr.groups);
      }
      hub.upsert(meta);
      await focusSession(cur.id, { force: true });
    } else {
      meta = await api('POST', '/api/sessions', res);
      if (res.groupName) {
        const gr = await api('GET', '/api/groups').catch(() => null);
        if (gr && Array.isArray(gr.groups)) hub.setGroups(gr.groups);
      }
      hub.upsert(meta);
      await focusSession(meta.id);
    }
    sfx.sessionNew();
    bar.ping(meta.id);
    focusInput();
  } catch (err) {
    toast(err.message, C.red);
  }
}

// change folder (only while the session is empty, or if its folder vanished) and model
async function setupSession() {
  const cur = hub.get(focusId);
  if (!cur) return newSession();
  const res = await newDialog.open({ mode: 'setup', session: cur, error: cur.wsMissing ? t('main.setup.wsMissing', { path: cur.workspace || t('main.setup.unset') }) : '' });
  if (!res) return;
  const body = { modelRef: res.modelRef, effort: res.effort, permission: res.permission, orch: res.orch };
  if ((!cur.turns && !isRunning(cur)) || cur.wsMissing) body.workspace = res.workspace; // a running first turn already uses its folder
  else if (res.workspace !== cur.workspace) toast(t('main.toast.wsFixed'), C.dim);
  try {
    hub.upsert(await api('PATCH', `/api/sessions/${cur.id}`, body));
    if (!cur.turns) focusSession(cur.id, { force: true });
    sfx.equip();
  } catch (err) {
    toast(err.message, C.red);
  }
}

// Defer the toast while the menu is open so it does not cover the level buttons on phones.
let quietEquip = null;

// stay: the model menu is still open (its levels are open under the row that was pressed): the focus stays in it
async function pickModel(ref, effort, { stay = false } = {}) {
  const id = focusId;
  if (!id) return;
  if (!stay) quietEquip = null; // this pick is told itself
  const req = api('PATCH', `/api/sessions/${id}`, { modelRef: ref, effort });
  if (stay) quietEquip = req;
  try {
    const meta = await req;
    hub.upsert(meta);
    sfx.equip();
    const r = $('btn-model').getBoundingClientRect();
    fx.burst(r.left + r.width / 2, r.top, { count: 26, colors: [C.mint, C.cyan, '#fff'], speed: 320, life: 0.6 });
    if (!stay) tellEquip(meta);
    if (!meta.turns) focusSession(id, { force: true, keepFocus: stay });
  } catch (err) {
    if (quietEquip === req) quietEquip = null;
    toast(err.message, C.red);
  }
}

function tellEquip(meta) {
  toast(t(busy ? 'main.toast.equipNextTurn' : 'main.toast.equipNextSend', { model: `${meta.modelLabel}${meta.effort ? ` · ◎${meta.effort}` : ''}` }), C.mint);
}

// the model menu closed after a switch made while it was open: tell that switch now (once)
async function settleEquip() {
  const req = quietEquip;
  quietEquip = null;
  if (!req) return;
  try {
    tellEquip(await req);
  } catch {
    // pickModel already showed the error
  }
}

// ── permissions ──────────────────────────────────────────────────────────
// (choosing the mode: knobs.js pickPermission)

// a request the permission mode (or "always") decided by itself: the boss still shows up for a
// moment and is parried (or dodged) on its own, without opening the dialog
function autoEncounter(ev) {
  const boss = bossOf(ev);
  const deny = ev.decision === 'deny';
  const label = deny ? 'AUTO-DODGE' : ev.reason === 'always' ? 'TRUSTED PARRY' : 'AUTO-PARRY';
  if (encounter.active) return; // a real decision is on screen: don't cover it
  arena.encounterStart({ tool: ev.tool, name: boss.name, color: ev.risk === 'high' ? '#ff3b5c' : boss.color, risk: ev.risk, target: ev.target, auto: true, worker: ev.worker || null, id: ev.id, equip: ev.equip || null });
  setTimeout(() => {
    arena.encounterResolve(deny ? 'deny' : 'allow', { auto: true, label: `${label}!` });
    if (deny) sfx.dodge();
    else sfx.parry();
  }, 300);
}

// after picking from a chip menu you go on typing: focus goes back to the chat input
const backToInput = () => $('input').focus({ preventScroll: true });
// back to the composer after something closed. Never on a phone: focusing would turn the page to the LOG (the
// pager scrolls to show it) and could open the keyboard while you are watching the arena.
function focusInput() {
  if (mobile.touch) return;
  $('input').focus({ preventScroll: true });
}

// chip menus open next to their chip (popover.js); opening one closes the others
// 🎒 what this session wears (from its next turn; the AI is told what changed)
const equipMenu = new EquipMenu($('equip-menu'), {
  anchor: $('btn-equip'),
  store: equipStore,
  onPick: (ids, change) => {
    if (!focusId) return;
    const before = (hub.get(focusId) || {}).equipWeight || 0;
    if (change) equipFx(change); // at once, before the server answers: the click is the moment
    api('PATCH', `/api/sessions/${focusId}`, { equipments: ids })
      .then((m) => {
        hub.upsert(m);
        updateComposerMeta(m);
        countWeight(before, m.equipWeight || 0);
      })
      .catch((err) => toast(err.message, C.red));
  },
  onManage: () => guild.open('equipments'),
});
// EQUIP: the chip punches out and back, sparks in the equipment's colour, "EQUIP!" over it, a latch clack and
// three notes climbing; taking it off is a grey puff and a clunk going down
function equipFx({ id, on }) {
  const e = equipStore.byId(id);
  const btn = $('btn-equip');
  const r = btn.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const col = (e && e.color) || C.orange;
  if (on) {
    sfx.equipOn();
    btn.animate([{ transform: 'scale(1.45) rotate(-4deg)' }, { transform: 'scale(0.9)' }, { transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.2,1.6,.4,1)' });
    if (settings.fx !== 2) {
      fx.burst(x, y, { count: 36, colors: [col, '#ffffff', C.lemon], speed: 440, life: 0.5 });
      setAppShake(Math.max(appShake, 4));
    }
    fx.text(x, r.top - 12, `EQUIP! ${e ? e.name : ''}`.trim(), { color: col, size: 16 }); // canvas text: no emoji
  } else {
    sfx.equipOff();
    btn.animate([{ transform: 'scale(0.8)' }, { transform: 'scale(1.06)' }, { transform: 'none' }], { duration: 240, easing: 'ease-out' });
    if (settings.fx !== 2) fx.burst(x, y, { count: 14, colors: [C.dim, '#5a5a5a'], speed: 170, life: 0.4 });
    fx.text(x, r.top - 12, 'UNEQUIP', { color: C.dim, size: 13 });
  }
}

// A usage warning is shown in the arena and a toast that opens the usage panel.
function limitText(ev) {
  const win = usageWindow({ minutes: ev.minutes, scope: ev.scope, label: '' });
  const when = ev.resetsAt ? t('main.limit.resets', { when: usageWhen(ev.resetsAt) }) : '';
  if (ev.level === 'reached') return t('main.limit.reached', { name: ev.label, win, when });
  return t('main.limit.warning', { name: ev.label, win, pct: ev.usedPercent == null ? '?' : ev.usedPercent, when });
}
function limitFx(ev) {
  const text = limitText(ev);
  const reached = ev.level === 'reached';
  if (reached) sfx.stuck();
  else sfx.tick();
  arena.limit(reached ? 'LIMIT!' : `LIMIT ${ev.usedPercent == null ? '' : `${Math.round(ev.usedPercent)}%`}`.trim(), reached);
  toast(text, reached ? C.red : C.orange, () => usage.open());
  if (mobile.on) mobile.ticker('◔', text);
  usage.refreshBadge(true);
}

// repeating a failing call is visible at once (our own loop also tells the model, server/agent.js)
function stuckFx(name, n) {
  sfx.stuck();
  arena.stuck(n);
  progress.warn(t('main.monitor.stuck', { n, tool: name }));
  // the third time: the mascot cuts in and says to try another way
  if (n === 3) setTimeout(() => cutin.show('oops', { stage: Number(root.dataset.tier || 0), text: t('arena.stuckCutin') }), 260);
}

// the chip's weight counts to its new value in a few quick, crunchy ticks
function countWeight(from, to) {
  const small = $('btn-equip').querySelector('small');
  if (!small || from === to) return;
  const t0 = performance.now();
  const dur = 320;
  let ticks = 0;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    const v = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3)));
    small.textContent = t('guild.eq.weight', { w: fmt(v) });
    if (k * 6 >= ticks + 1) sfx.theaterTick('rummage', ticks++);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

$('btn-equip').addEventListener('click', () => {
  const s = hub.get(focusId);
  if (isReviewSession(s)) return;
  equipMenu.toggle(s, { harness: !!(s && s.equipWorks === false) });
});
equipStore.onChange(() => {
  const s = hub.get(focusId);
  if (s) paintEquipChip($('btn-equip'), s, equipStore, s.equipWorks === false);
});
equipStore.load();
const permMenu = new PermissionMenu($('perm-menu'), {
  anchor: $('btn-perm'),
  onPick: (mode) => {
    backToInput();
    pickPermission(mode);
  },
});
// ── the permission knob and the PARTY lever: knobs.js ────────────────────
// (the knob, the lever and their dial are there; the dial is put on the knob here, when the page loads)
dial($('btn-perm'), turnKnob, () => {
  const s = hub.get(focusId);
  if (!isReviewSession(s)) permMenu.toggle(s);
});

const newDialog = new NewSessionDialog($('newsession'), { onManageModels: () => options.open('models'), tick: () => sfx.tick() });
const modelMenu = new ModelMenu($('model-menu'), {
  anchor: $('btn-model'),
  // stay: the menu stays open (a model's levels are open under its row): no going back to the input yet.
  // same: nothing to change (the level kept is the one picked): the switch made on the row press is told, then
  // back to the input. The pick runs before backToInput: moving the focus out closes the menu (onClose)
  onPick: (ref, effort, { stay = false, same = false } = {}) => {
    if (!same) pickModel(ref, effort, { stay });
    else settleEquip();
    if (!stay) backToInput();
  },
  // Esc, a press outside, the chip pressed again: the switch made on the row press (if any) is told
  onClose: () => settleEquip(),
  onManage: () => options.open('models'),
});
$('btn-model').addEventListener('click', () => {
  const s = hub.get(focusId);
  if (isReviewSession(s)) return;
  sfx.init();
  modelMenu.toggle(s);
});

// 📁 chip: before the first message it opens the folder setup; after that the folder is fixed,
// so a small card next to the chip shows the path and offers a new session elsewhere
class FolderMenu {
  constructor(root, anchor) {
    Object.assign(this, { root, anchor });
    closeOnOutside(this);
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open(s) {
    this.root.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'mm-head';
    head.innerHTML = '<b>📁 FOLDER</b><small></small>';
    head.querySelector('small').textContent = t('main.ws.sub');
    const where = document.createElement('div');
    where.className = 'ws-where';
    where.innerHTML = '<code></code><small></small>';
    where.querySelector('code').textContent = s.workspace || '';
    where.querySelector('small').textContent = s.branch ? `⎇ ${s.branch}` : '';
    const acts = document.createElement('div');
    acts.className = 'ws-acts';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'mm-manage ws-copy';
    copy.textContent = t('main.ws.copy');
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(s.workspace || '');
        copy.textContent = t('main.ws.copied');
        sfx.tick();
      } catch {
        getSelection().selectAllChildren(where.querySelector('code')); // copy by hand
      }
    });
    const fresh = document.createElement('button');
    fresh.type = 'button';
    fresh.className = 'pm-row ws-new';
    fresh.innerHTML = '<span class="mm-check"></span><i class="pm-icon">＋</i><span class="pm-text"><b></b><small>Alt + N</small></span>';
    fresh.querySelector('b').textContent = t('main.ws.new');
    fresh.addEventListener('click', () => {
      this.close();
      newSession();
    });
    acts.append(fresh, copy);
    this.root.append(head, where, acts);
    showPopover(this, this.anchor);
    fresh.focus();
  }

  close(refocus = false) {
    hidePopover(this, refocus);
  }

  toggle(s) {
    if (this.isOpen) this.close();
    else this.open(s);
  }
}
const folderMenuEl = document.createElement('div');
folderMenuEl.className = 'model-menu perm-menu ws-menu';
folderMenuEl.hidden = true;
folderMenuEl.setAttribute('role', 'menu');
folderMenuEl.setAttribute('aria-label', 'FOLDER');
document.body.appendChild(folderMenuEl);
const folderMenu = new FolderMenu(folderMenuEl, $('btn-ws'));
$('btn-ws').addEventListener('click', () => {
  const s = hub.get(focusId);
  if (isReviewSession(s)) return;
  if (!s || s.wsMissing || (!s.turns && !isRunning(s))) setupSession();
  else folderMenu.toggle(s);
});
$('transcript').addEventListener('click', (e) => {
  const m = e.target.closest('.wf-m[data-did]');
  if (m) {
    openWorkerFromMember(m);
    return;
  }
  const a = e.target.closest('[data-act]');
  if (!a) return;
  if (a.dataset.act === 'setup') setupSession();
  else if (a.dataset.act === 'model') modelMenu.toggle(hub.get(focusId), { anchor: a }); // opens next to the button that was clicked
  else if (a.dataset.act === 'models') options.open('models');
  else if (a.dataset.act === 'party' && !party.reopen()) toast(t('party.toast.gateGone'), C.dim);
  else if (a.dataset.act === 'rules' && focusId) fetchRulesGate(focusId, true);
});
$('transcript').addEventListener('keydown', (e) => {
  const m = e.target.closest && e.target.closest('.wf-m[data-did]');
  if (!m || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  openWorkerFromMember(m);
});

// ── orchestrator: ⚔ PARTY chip · PARTY SELECT · RAID events · worker log ───
// (their functions: party-ui.js. What runs when this page loads stays here: the PARTY menu made and its dial, the crew
// menu. The SEND button and the input's hint below are the composer's)

// SEND says what pressing it does now: SEND / RAID ▶, or, while the AI works, QUEUE (the prompt waits for the
// next turn). TELL NOW stands beside it only while the AI works and the session's agent can take a message in the
// middle of a turn (meta.canSteer); otherwise it is not shown (see sendWhileBusy).
function paintSendBtn() {
  const send = $('btn-send');
  const s = hub.get(focusId);
  const mode = gmEnterMode(s);
  const tell = mode === 'tell';
  const lv = Number(send.dataset.raid || 0);
  const key = mode || (busy ? 'busy' : `idle:${lv}`);
  const changed = send.dataset.shown !== key;
  if (changed) {
    send.dataset.shown = key;
    const label = busy ? '<span></span>' : lv === LAB.id ? 'LAB ▶' : lv === SWARM.id ? 'SWARM ▶' : 'SEND';
    send.innerHTML = tell ? label : `${label}<small class="kb-only">Ctrl + ⏎</small>`;
    if (busy) send.querySelector('span').textContent = t('main.queue.btn');
    send.title = busy ? t(mode === 'answer' ? 'ask.input.hint' : tell ? 'main.queue.gmTitle' : 'main.queue.btnTitle') : '';
    send.classList.toggle('queue', busy);
    send.classList.toggle('raid', !busy && !!lv);
  }
  const steer = $('btn-steer');
  const show = showSteer(s);
  if (steer.hidden === show) steer.hidden = !show;
  // the agent has answered and only its background work runs (meta.phase 'bg': a long test, training a model): STOP
  // says what it stops. Nothing stops it by time (OPTIONS → MODELS can set a limit)
  const stop = $('btn-stop');
  const bgOnly = !!(s && s.phase === 'bg');
  if (stop.dataset.bg !== String(bgOnly)) {
    stop.dataset.bg = String(bgOnly);
    stop.firstChild.textContent = bgOnly ? t('main.bg.stop') : 'STOP';
    stop.title = bgOnly ? t('main.bg.stopTitle') : '';
    stop.classList.toggle('bg', bgOnly);
  }
  // during a RAID the button is ASK (desk); during a Swarm it is WRITE ON BOARD (board); during a LAB it is TELL LAB (lab)
  const kind = s && (s.steerKind === 'desk' || s.steerKind === 'board' || s.steerKind === 'lab') ? s.steerKind : 'steer';
  if (changed || steer.dataset.kind !== kind) {
    steer.dataset.kind = kind;
    steer.querySelector('span').textContent = t(kind === 'desk' ? 'main.desk.btn' : kind === 'board' ? 'main.board.btn' : kind === 'lab' ? 'main.lab.btn' : 'html.steer.label');
    steer.querySelector('small').textContent = tell ? 'Ctrl + ⏎' : 'Ctrl + ⇧ + ⏎';
    const title = kind === 'desk' ? 'main.desk.btnTitle' : kind === 'board' ? 'main.board.btnTitle' : kind === 'lab' ? 'main.lab.btnTitle' : 'html.steer.title';
    steer.title = t(mode === 'answer' ? 'ask.input.hint' : tell ? 'main.steer.gmTitle' : title);
  }
}

// the input's hint: a computer gets the keys, a phone (html.is-mobile) only what is done by tapping. Painted on
// every session change (a character session's studio puts its own back on leaving) and when the layout changes.
// While the AI works it says that a prompt written now is queued (or told now, where the agent can take it)
function paintInputHint() {
  if (root.classList.contains('studio-mode') || root.classList.contains('review-mode')) return; // studio.js / review-lock.js show their own
  const raid = Number($('btn-send').dataset.raid || 0) > 0;
  const phone = mobile.touch;
  // the composer at rest on a phone has one line: a short hint (composerRest)
  const rest = phone && document.querySelector('.composer').classList.contains('rest');
  const kind = rest ? 'Rest' : phone ? 'Touch' : '';
  if (busy) {
    const s = hub.get(focusId);
    // a choice card waits: what is sent now answers it
    if (questionWaiting(s)) {
      $('input').placeholder = t(phone ? 'ask.input.hintTouch' : 'ask.input.hint');
      return;
    }
    if (!phone && gmEnterMode(s) === 'tell') {
      $('input').placeholder = t('main.input.busyGm');
      return;
    }
    $('input').placeholder = t(`main.input.busy${kind}${!rest && s && s.canSteer ? (s.steerKind === 'desk' ? 'Desk' : s.steerKind === 'board' ? 'Board' : s.steerKind === 'lab' ? 'Lab' : 'Steer') : ''}`);
    return;
  }
  const fs0 = hub.get(focusId);
  const lvNow = Number($('btn-send').dataset.raid || 0);
  if (fs0 && fs0.kind === 'gm') $('input').placeholder = t(phone ? 'gmaster.input.hintTouch' : 'gmaster.input.hint');
  else if (lvNow === LAB.id) $('input').placeholder = t(`party.input.lab${kind}`);
  else if (lvNow === SWARM.id) $('input').placeholder = t(`party.input.swarm${kind}`);
  else $('input').placeholder = t(`${raid ? 'party' : 'html'}.input.placeholder${kind}`);
}

const orchMenuEl = document.createElement('div');
orchMenuEl.className = 'model-menu perm-menu orch-menu';
orchMenuEl.id = 'orch-menu';
orchMenuEl.hidden = true;
orchMenuEl.setAttribute('role', 'menu');
orchMenuEl.setAttribute('aria-label', 'PARTY MODE');
$('perm-menu').after(orchMenuEl);
const orchMenu = new OrchMenu(orchMenuEl, {
  anchor: $('btn-orch'),
  onPick: (o) => {
    backToInput();
    pickOrch(o);
  },
  onWorkflow: (wf) => pickOrch({ workflowId: wf }),
  loadWorkflows: (s) => api('GET', `/api/orchestrator/workflows?workspace=${encodeURIComponent((s && s.workspace) || '')}`).then((d) => d.workflows || []),
  // the Swarm's agents and their models: saved, then the menu is drawn again with them
  onSwarm: async (sw) => {
    await pickOrch({ swarm: sw });
    if (orchMenu.isOpen) orchMenu.open(hub.get(focusId), orchConfig);
  },
  onLab: async (lb) => {
    await pickOrch({ lab: lb });
    if (orchMenu.isOpen) orchMenu.open(hub.get(focusId), orchConfig);
  },
  onLabConfigure: (s) => {
    const target = s || hub.get(focusId);
    if (!target) return;
    openLabSetup(target, {
      initialGoal: $('input').value.trim(),
      sfx,
      toast,
      busy,
      onDemo: (track) => startLabDemo({ track }),
      onSaveOrch: (o) => pickOrch(o),
      onStarted: (res, goal) => {
        $('input').value = '';
        dropDraft(target.id);
        attachments.clear();
        if (focusId === target.id && res && res.turnId) {
          transcript.el.querySelectorAll('.msg.sys.empty-hint').forEach((n) => n.remove());
          transcript.addUser(goal, { power: 0, mult: 1, lines: 0 }, [], { at: Date.now() });
          setBusy(true);
          if (!turn || turn.turnId !== res.turnId) {
            attachRun(target.id, { turnId: res.turnId, startedAt: Date.now(), display: { text: goal, info: { power: 0, mult: 1, lines: 0 } } }, { own: true });
          }
        }
      },
    });
  },
  onLabDemo: (track) => startLabDemo({ track }),
  isBusy: () => busy,
  loadModels: () => api('GET', '/api/models').then((d) => d.models || []),
});
dial($('btn-orch'), turnLever, () => {
  if (!isReviewSession(hub.get(focusId))) toggleOrchMenu();
});

async function closeSession(id) {
  const s = hub.get(id);
  if (!s) return;
  if (isRunning(s)) {
    toast(t('main.toast.closeBusy'), C.red);
    bar.ping(id);
    sfx.deny();
    return;
  }
  const open = hub.open();
  const i = open.findIndex((x) => x.id === id);
  try {
    if (!s.turns) await api('DELETE', `/api/sessions/${id}`);
    else hub.upsert(await api('PATCH', `/api/sessions/${id}`, { archived: true }));
  } catch (err) {
    toast(err.message, C.red);
    return;
  }
  if (!s.turns) {
    hub.map.delete(id);
    bar.render();
    tavern?.updateBoard();
  } else toast(t('main.toast.archived', { title: s.title }), C.dim);
  sfx.tick();
  if (id === focusId) {
    const next = open[i + 1] || open[i - 1];
    if (next && next.id !== id) focusSession(next.id);
    else {
      setFocusId(null);
      clearProgress();
      ensureSession();
    }
  }
}

async function renameSession(id, title) {
  try {
    hub.upsert(await api('PATCH', `/api/sessions/${id}`, { title }));
    sfx.tick();
  } catch (err) {
    toast(err.message, C.red);
  }
}

async function setSessionGroup(id, groupId) {
  try {
    const meta = await api('PATCH', `/api/sessions/${id}`, { group: groupId || null });
    hub.upsert(meta);
    sfx.tick();
    const gName = groupId ? hub.groupName(groupId) : null;
    toast(gName ? t('grp.toast.added', { name: gName }) : t('grp.toast.removed'), C.mint);
  } catch (err) {
    toast(err.message, C.red);
  }
}

async function archiveSession(id, archived) {
  if (archived) return closeSession(id);
  try {
    hub.upsert(await api('PATCH', `/api/sessions/${id}`, { archived: false }));
    bar.ping(id);
  } catch (err) {
    toast(err.message, C.red);
  }
}

async function deleteSession(id) {
  try {
    await api('DELETE', `/api/sessions/${id}`);
  } catch (err) {
    toast(err.message, C.red);
    return;
  }
  hub.map.delete(id);
  bar.render();
  switcher.refresh();
  tavern?.updateBoard();
  if (id === focusId) {
    setFocusId(null);
    clearProgress();
    const next = hub.open()[0];
    if (next) focusSession(next.id);
    else ensureSession();
  }
}

// Alt+J: blocked first, then failed, then finished — oldest first
function jumpAttention() {
  const list = hub.attention().filter((s) => s.id !== focusId);
  if (!list.length) {
    toast(t('main.toast.noAttention'), C.mint);
    return;
  }
  focusSession(list[0].id);
}

function cycleSession(dir) {
  const open = hub.open();
  if (open.length < 2) return;
  const i = open.findIndex((s) => s.id === focusId);
  focusSession(open[(i + dir + open.length) % open.length].id);
}

function sessionAlert(kind, meta) {
  const st = STATES[kind];
  bar.ping(meta.id);
  const msg = {
    blocked:
      meta.pending && meta.pending.kind === 'party'
        ? t('party.alert.gate', { name: `${meta.sigil} ${meta.title}` })
        : meta.pending && meta.pending.kind === 'rules'
          ? t('rules.alert.gate', { name: `${meta.sigil} ${meta.title}` })
          : meta.pending && meta.pending.kind === 'skill'
            ? t('skills.smith.alert', { name: `${meta.sigil} ${meta.title}` })
            : t('main.alert.blocked', { name: `${meta.sigil} ${meta.title}`, tool: (meta.pending && meta.pending.tool) || '' }),
    done: t('main.alert.done', { name: `${meta.sigil} ${meta.title}` }),
    error: t('main.alert.error', { name: `${meta.sigil} ${meta.title}` }),
  }[kind];
  // a card for this session's waiting item is on screen (xboss.js): it has its own, quieter sound
  const carded = kind === 'blocked' && xboss.covers(meta.id);
  if (settings.alertToast && !carded) toast(t('main.alert.toast', { msg }), st.color, () => focusSession(meta.id));
  if (settings.alertSound && !carded) sfx.sessionAlert(kind);
  if (settings.alertOS && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(plain(msg), { body: plain(meta.activity || ''), tag: `crunch-${meta.id}` });
      n.onclick = () => {
        window.focus();
        focusSession(meta.id);
        n.close();
      };
    } catch {
      /* notifications unavailable */
    }
  }
}

function boardEntryChanged(meta, prev) {
  return !prev || ['state', 'title', 'group', 'archived', 'seq', 'folder', 'gmWatched', 'kind', 'permission', 'runKind'].some(key => prev[key] !== meta[key])
    || !!prev.gmBy !== !!meta.gmBy
    || ['round', 'maxRounds', 'state', 'verdict'].some(key => prev.review?.[key] !== meta.review?.[key])
    || prev.gm?.shown !== meta.gm?.shown;
}

function refreshSessionViews({ boardChanged, initial = false, meta, prev }) {
  bar.render();
  switcher.refresh();
  if (boardChanged) tavern?.updateBoard();
  // applySessionIdentity also paints these when the change includes the focused session.
  if (!meta || meta.id !== focusId) {
    updateBadge();
    paintGmKids();
    paintGmButton();
  }
  xboss.sync({ quiet: initial }); // before the alert below: a card takes the place of its toast and sound
  gmCards.sync({ quiet: initial }); // GameMaster's chat on screen: its sessions' waiting items as cards there
  gmTodo.sync(); // its TODO tab: what waits, what runs, what is put off
  if (!meta) return;
  if (meta.id === focusId) {
    syncRewindBanners(transcript.el, meta.rewinds);
    applySessionIdentity(meta);
  }
  if (meta.id === focusId) smithUI.sync(meta); // a skill session waiting on "install it?"
  if (meta.id === focusId) paintGmNote(); // GameMaster's lines on this session's BOSS (boss_note)
  // the model changed: the skill candidates' "made by" line follows, and an empty session's hint clears any stale no-key warning
  if (meta.id === focusId && prev && (prev.modelLabel !== meta.modelLabel || prev.effort !== meta.effort)) transcript.repaintSkillCandidates();
  if (meta.id === focusId && prev && !meta.turns && (prev.modelReady !== meta.modelReady || prev.modelLabel !== meta.modelLabel)) {
    const hint = transcript.el.querySelector('.msg.sys.empty-hint');
    const ml = hint && hint.querySelectorAll('.setup-line')[1];
    if (ml) ml.innerHTML = `🤖 <b>${escHtml(meta.modelLabel)}</b>${meta.modelReady ? '' : ` <span class="c-red">${t(isRetiredModelRef(meta.modelRef) ? 'main.empty.retired' : 'main.empty.noKey')}</span>`} <button class="chip mini" data-act="model">${t('main.empty.swap')}</button> <button class="chip mini" data-act="models">${t('main.empty.addModels')}</button>`;
  }
  // the session on screen runs a turn this page does not follow, or finished turns while this page was away
  if (meta.id === focusId && !REPLAY && !turn && sendingTo !== meta.id && focusLoading !== meta.id && !focusFailed) {
    if (isRunning(meta)) joinElsewhere(meta.id);
    else if (isFocusedStale(meta)) focusSession(meta.id, { force: true, keepFocus: true, silent: true });
  }
  if (initial || !prev || prev.state === meta.state) return;
  if (meta.id === focusId && !document.hidden) return; // you're looking right at it
  if (meta.state === 'blocked' && !gmCards.inChat(meta)) sessionAlert('blocked', meta); // (in GameMaster's chat: its card came with a sound)
  // (a LOOT card in GameMaster's chat came with its own sound: no second alert for it)
  else if ((meta.state === 'done' || meta.state === 'error') && isRunning(prev) && !(meta.lootDue && gmCards.inChat(meta))) sessionAlert(meta.state, meta);
}

// GameMaster on screen: one line above its input, how the sessions it made or watches are doing ("子 3: 作業中 1 ·
// 待ち 1"); pressing it opens SESSION SELECT. Elsewhere the line is not there
function paintGmKids() {
  const heldChanged = paintGmHeld();
  const s = hub.get(focusId);
  let el = $('gmaster-kids');
  const text = s && s.kind === 'gm' ? kidsLine(hub) : '';
  if (!text) {
    const hide = el && !el.hidden;
    if (hide) {
      el.hidden = true;
      el.classList.remove('has-notice');
    }
    if (hide || heldChanged) pushPrompt();
    return;
  }
  if (!el) {
    el = document.createElement('button');
    el.type = 'button';
    el.id = 'gmaster-kids';
    el.className = 'gmaster-kids';
    el.innerHTML = `${ic('gm')}<span></span>`;
    el.addEventListener('click', () => switcher.open({ focusSearch: false }));
    const q = $('queue-list');
    if (q && q.parentNode) q.parentNode.insertBefore(el, q);
    else return;
    gmResize?.observe(el);
  }
  const label = el.querySelector('span');
  const notice = !!noticeStatus(s);
  if (!el.hidden && label.textContent === text && el.classList.contains('has-notice') === notice) {
    if (heldChanged) pushPrompt();
    return;
  }
  el.hidden = false;
  if (label.textContent !== text) label.textContent = text;
  // Measure the new text with its final wrapping in this same paint.
  el.classList.toggle('has-notice', notice);
  pushPrompt();
}

// GameMaster on screen while its waking is held and notices wait: one line above its input (above the line of its
// sessions), "起こすのを止めています（理由: 使用量 91%）。届いた報告 3 件 [今読ませる]" (gm.js heldLine). The button
// starts its turn with the notices now (gmUi.wakeNow)
function paintGmHeld() {
  const s = hub.get(focusId);
  let el = $('gmaster-held');
  const text = s && s.kind === 'gm' ? heldLine(s) : '';
  if (!text) {
    if (!el || el.hidden) return false;
    el.hidden = true;
    return true;
  }
  if (!el) {
    el = document.createElement('div');
    el.id = 'gmaster-held';
    el.className = 'gmaster-held';
    el.setAttribute('role', 'status');
    el.innerHTML = `${ic('pause')}<span class="gmaster-held-txt"></span><button type="button" class="gmaster-held-on"></button><button type="button" class="gmaster-held-now"></button>`;
    const go = el.querySelector('.gmaster-held-now');
    go.addEventListener('click', async () => {
      sfx.init();
      go.disabled = true;
      await gmUi.wakeNow();
      go.disabled = false;
    });
    // held for usage: "Turn on" sets "wake even near the usage limit" (the menu's item) from here
    const on = el.querySelector('.gmaster-held-on');
    on.addEventListener('click', async () => {
      sfx.init();
      on.disabled = true;
      await gmUi.overUsage(true);
      on.disabled = false;
    });
    // (above the line of its sessions, which goes right above the queue's list)
    const q = $('gmaster-kids') || $('queue-list');
    if (q && q.parentNode) q.parentNode.insertBefore(el, q);
    else return false;
    gmResize?.observe(el);
  }
  const go = el.querySelector('.gmaster-held-now');
  const on = el.querySelector('.gmaster-held-on');
  const hideOn = s.gm?.held !== 'usage';
  if (!el.hidden && el.title === text && on.hidden === hideOn
    && go.textContent === t('gmaster.held.now') && on.textContent === t('gmaster.held.turnOn')) return false;
  el.hidden = false;
  el.querySelector('.gmaster-held-txt').textContent = text;
  el.title = text;
  go.textContent = t('gmaster.held.now');
  go.title = t('gmaster.held.nowTitle');
  on.hidden = hideOn;
  on.textContent = t('gmaster.held.turnOn');
  on.title = t('gmaster.held.turnOnTitle');
  return true;
}

// The crew of the LOG's newest turn (a RAID's workers, a Swarm's agents): its line and its list. The line is drawn by
// party-ui.js paintCrew; its list (web/js/crew.js) is made here, when the page loads
const crewMenu = new CrewMenu({ onOpen: (m, c) => openCrewMember(m, c) });
transcript.crewChanged = (v) => {
  if (v === transcript.view) paintCrewSoon();
};
// the phone's top bar: the GameMaster button, only while GameMaster needs you (it waits, it is done, it failed) and
// another session is on screen. Always there, it left no room for the session's title; the MENU page has its tab
function paintGmButton() {
  const b = $('m-gm');
  if (!b) return;
  const g = hub.gm();
  // (also while something waits for you: its count on the button, as on its tab)
  const waits = g ? waitCount(hub) : 0;
  const needs = !!g && g.id !== focusId && (['blocked', 'done', 'error'].includes(g.state) || waits > 0) && !(g.gm && g.gm.shown === false);
  b.hidden = !needs;
  b.dataset.state = g ? g.state : 'none';
  b.dataset.n = waits ? String(waits) : '';
}

// browser tab title + favicon carry the counts while you're elsewhere. The tab shows the official icon
// (index.html's <link rel="icon">s); with a count, the icon is redrawn with the count in a corner block.
const faviconLinks = (() => {
  const ls = [...document.querySelectorAll('link[rel="icon"]')];
  if (!ls.length) {
    const l = document.createElement('link');
    l.rel = 'icon';
    l.href = '/icons/favicon.ico';
    document.head.appendChild(l);
    ls.push(l);
  }
  return ls.map((l) => ({ l, href: l.getAttribute('href') }));
})();
const faviconArt = new Image();
faviconArt.onload = () => {
  lastBadge = '';
  updateBadge();
};
faviconArt.src = '/assets/branding/icon/icon-64.png';
let lastBadge = '';
function updateBadge() {
  const att = hub.attention();
  const b = att.filter((s) => s.state === 'blocked').length;
  const d = att.length - b;
  const on = settings.titleBadge !== false;
  const cur = hub.get(focusId);
  document.title = on && (b || d) ? `${b ? `!${b} ` : ''}${d ? `✓${d} ` : ''}· Crunch Code` : cur && cur.turns ? `${plain(`${cur.sigil} ${cur.title}`)} · Crunch Code` : 'Crunch Code';
  const key = on ? `${b}:${d}` : '0:0';
  if (key === lastBadge) return;
  lastBadge = key;
  if (!(on && (b || d))) {
    for (const { l, href } of faviconLinks) l.href = href; // nothing to count: the official icon files
    return;
  }
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  if (faviconArt.complete && faviconArt.naturalWidth) g.drawImage(faviconArt, 0, 0, 64, 64); // its edge stays transparent, like the icon file
  else {
    g.fillStyle = '#101015'; // Abyss Ink until the icon has loaded
    g.fillRect(0, 0, 64, 64);
  }
  {
    // the count in a corner block: an inverse block when a session is waiting for you, an outline when one is done
    g.fillStyle = b ? '#f1f1ea' : '#08090a';
    g.fillRect(30, 0, 34, 34);
    g.strokeStyle = '#f1f1ea';
    g.lineWidth = 4;
    g.strokeRect(32, 2, 30, 30);
    g.fillStyle = b ? '#08090a' : '#f1f1ea';
    g.font = 'bold 26px monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(Math.min(9, b || d)), 47, 18);
  }
  const url = c.toDataURL('image/png');
  for (const { l } of faviconLinks) l.href = url;
}

async function exportSession(id) {
  if (!id) return;
  let d;
  try {
    d = await api('GET', `/api/sessions/${id}`);
  } catch (err) {
    toast(err.message, C.red);
    return;
  }
  const s = d.session;
  let md = `# ${s.sigil} ${s.title}\n\n- created: ${new Date(s.createdAt).toLocaleString()}\n- turns: ${d.turns.length}\n`;
  for (const rec of d.turns) {
    const disp = rec.display || {};
    md += `\n---\n\n## YOU · ${new Date(rec.startedAt).toLocaleString()}\n\n${disp.text || '(attachments)'}\n`;
    if ((disp.attachments || []).length) md += `\n${disp.attachments.map((a) => `- 📎 ${a.name}`).join('\n')}\n`;
    if ((disp.todos || []).length) md += `\n${disp.todos.map((x) => `- TODO: ${x.text}`).join('\n')}\n`;
    md += '\n## AGENT\n\n';
    for (const ev of rec.events) {
      if (ev.type === 'text.delta') md += ev.text;
      else if (ev.type === 'tool.call') md += `\n\n> ✦ \`${ev.name}\` ${argsLabel(ev.args)}\n`;
      else if (ev.type === 'tool.result') md += `> ${ev.ok ? '✓' : '✗'} ${ev.summary || ''}\n\n`;
      else if (ev.type === 'approval.resolved') md += `> ${ev.decision === 'deny' ? t('main.export.denied') : t('main.export.allowed')}: ${toolShown(ev.tool)}\n`;
      else if (ev.type === 'error') md += `\n\n> ✗ ${ev.message}\n\n`;
    }
    md += `\n\n_${rec.outcome} · ${(((rec.endedAt || rec.startedAt) - rec.startedAt) / 1000).toFixed(1)}s_\n`;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
  a.download = `${s.title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'session'}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(t('main.toast.exported', { file: a.download }), C.mint);
}

function replaceRemovedFocus() {
  setFocusId(null);
  progress.session(); // refreshSessionViews already cleared the missing session's TODO.
  const next = hub.open()[0];
  if (next) focusSession(next.id);
}

const hub = new SessionHub({
  onChange: (meta, prev, initial) => {
    if (initial) return; // onSync sees the entire replacement map, including removals.
    guild.activity?.refresh(meta, prev);
    refreshSessionViews({ boardChanged: boardEntryChanged(meta, prev), meta, prev });
  },
  onSync: (sessions, previous) => {
    guild.activity?.refresh();
    const active = hub.get(focusId);
    const boardChanged = previous.size !== sessions.length || sessions.some(s => boardEntryChanged(s, previous.get(s.id)));
    refreshSessionViews({ boardChanged, initial: true, meta: active, prev: previous.get(focusId) });
    if (!active && previous.has(focusId)) replaceRemovedFocus();
    syncFocused();
  },
  onGroups: () => {
    bar.render();
    switcher.refresh();
    tavern?.updateBoard();
  },
  onBattle: (v) => onBattle(v),
  onRemove: (id, initial) => {
    if (initial) return;
    guild.activity?.refresh();
    refreshSessionViews({ boardChanged: true });
    if (id === focusId) replaceRemovedFocus();
  },
  onStatus: (online) => {
    guild.activity?.refresh();
    bar.setOnline(online);
    // the server out of reach: the battle numbers stop where they were (dimmed, OFFLINE); taps still pay Cr here and
    // are sent when it is back (economy.js); the SHOP cannot buy meanwhile
    $('combo-box').classList.toggle('offline', !online);
    if (!$('shop').hidden) renderShop();
  },
  onProgress: (v) => econ.apply(v),
  onGoal: (g) => onGoal(g),
  // a skill candidate for a turn that just ended: drawn under it when that turn is the newest one on screen
  onNote: (ev) => {
    const m = hub.get(ev.sessionId);
    if (ev.type === 'queue.error') {
      // a queued prompt could not be sent as the next turn: the reason under the list and in the LOG (this session),
      // else a toast that names the session
      const msg = t('main.queue.error', { error: ev.message || '?' });
      if (ev.sessionId === focusId) {
        queueNote(ev.message || '?');
        transcript.addSystem(escHtml(`⚠ ${msg}`));
      } else toast(`${m ? `${m.sigil} ${m.title} · ` : ''}${msg}`, C.red);
      return;
    }
    // GameMaster's chat on screen: a candidate found or changed somewhere may be one of its cards (web/js/gm-cards.js)
    if (ev.type === 'skill.candidate' || ev.type === 'skill.candidate.state') gmCards.skillEvent();
    // a candidate's state changed (being made, made, not needed): its cards on screen follow; a skill was installed
    // (from a card in GameMaster's chat: NEW CARD plays here, and the page stays where it is)
    if (ev.type === 'skill.candidate.state') return transcript.updateSkillCandidate(ev.candidate);
    if (ev.type === 'skill.installed') return smithUI.installed(ev, gmCards.installedHere(ev.sessionId) ? ev.parent || ev.sessionId : focusId);
    // this server's restart: waiting, starting, restarting, failed (web/js/restart.js)
    if (ev.type === 'server.restart') return restartUi.state(ev.restart);
    // a new version of Crunch Code, or "don't tell me about this version" from another page (web/js/update.js)
    if (ev.type === 'update') return updates.state(ev.update);
    // a drive's free space went under the line of OPTIONS → DATA, or back over it (web/js/storage-bar.js)
    if (ev.type === 'storage') return storageBar.state(ev.storage);
    // On-demand Tailnet door changed (another PC tab toggled it): sync HUD dot and modal
    if (ev.type === 'tailnet') return tailnetPanel.onFeed(ev);
    // a notice line in GameMaster's chat while it does not run (a skill candidate): drawn now when its LOG is on screen
    if (ev.type === 'gm.notice') {
      if (ev.sessionId === focusId && !focusLoading) transcript.addGmNotice(ev);
      return;
    }
    // pipeline workflow live run events when no turn is streaming (idle or empty session)
    if (ev.type === 'workflow.run.start' || ev.type === 'workflow.run.update' || ev.type === 'workflow.run.end') {
      if (ev.sessionId === focusId && !focusLoading) transcript.upsertWorkflowRun(ev);
      return;
    }
    if (ev.type !== 'skill.candidate' || ev.sessionId !== focusId || !m || m.state === 'working' || m.state === 'blocked' || !m.lastTurn || m.lastTurn.id !== ev.turnId) return;
    transcript.addSkillCandidate(ev);
  },
});
// GameMaster (web/js/gm.js): its tab at the left end, Alt+0, its row in SESSION SELECT, its menu, the phone's button
const gmUi = new GmUi({ hub, newDialog, focusSession: (id) => focusSession(id), toast, colors: C, tick: () => sfx.tick() });
if ($('m-gm')) {
  $('m-gm').innerHTML = ic('gm');
  $('m-gm').addEventListener('click', () => gmUi.open());
}
const groupMenu = new GroupMenu({
  hub,
  onRenameSession: (id) => bar.rename(id),
  onCloseSession: (id) => closeSession(id),
  onAfterChange: () => {
    bar.render();
    switcher.refresh();
    tavern?.updateBoard();
  },
  toast,
  colors: C,
  tick: () => sfx.tick(),
});
const bar = new SessionBar($('sessions'), {
  hub,
  focused: () => focusId,
  onSelect: (id) => {
    if (mobile.on) mobile.go(1);
    else if (mobile.duo) mobile.closeDuoMenu();
    focusSession(id);
  },
  onNew: () => newSession(),
  onClose: (id) => closeSession(id),
  onRename: (id, title) => renameSession(id, title),
  onSwitcher: () => switcher.open(),
  onJump: () => jumpAttention(),
  hasDraft: (id) => drafts.has(id),
  onGm: () => gmUi.open(),
  onGmMenu: (anchor) => gmUi.menu(anchor),
  onSessionMenu: (id, anchor) => groupMenu.openSession(id, anchor),
  onGroupMenu: (gid, anchor) => groupMenu.openGroup(gid, anchor),
  onSetGroup: (id, gid) => setSessionGroup(id, gid),
});
// (on a phone a pick turns to the LOG page, as a pick in the MENU does: mobile.js. GameMaster's row too, once it
// exists; before, it opens its start screen and stays, as "+ NEW" does)
const switcher = new Switcher($('switcher'), {
  hub,
  focused: () => focusId,
  onSelect: (id) => {
    if (mobile.on) mobile.go(1);
    else if (mobile.duo) mobile.closeDuoMenu();
    focusSession(id);
  },
  onRename: (id, title) => renameSession(id, title),
  onArchive: (id, archived) => archiveSession(id, archived),
  onDelete: (id) => deleteSession(id),
  onNew: () => newSession(),
  hasDraft: (id) => drafts.has(id),
  onGm: () => {
    if (mobile.on && hub.gm()) mobile.go(1);
    else if (mobile.duo && hub.gm()) mobile.closeDuoMenu();
    gmUi.open();
  },
});
// the sound naps after 10 s of silence (audio.js NAP_AFTER), but not while an AI works in some session: its events
// make sounds without a tap, and on an iPhone a resume() that is not inside a tap can come late
sfx.napOk = () => !busy && !hub.open().some((s) => isRunning(s));
// GameMaster's chat: what the sessions it made or watches wait for, as cards there, answered there (gm-cards.js)
const gmCards = new GmCards({
  hub,
  transcript,
  focused: () => focusId,
  ready: () => focusLoading !== focusId,
  open: (id) => {
    if (mobile.on) mobile.go(1, false); // its BOSS then opens on the STATUS page and comes back to the LOG
    else if (mobile.duo) mobile.closeDuoMenu(false);
    focusSession(id);
  },
  bossOf: (ev) => bossOf(ev),
  toolShown: (tool) => toolShown(tool),
  ruleText: (h) => (h.builtin ? t(`rules.builtin.${String(h.id).replace('builtin:', '')}`) : h.text),
  sfx,
  toast: (text) => toast(text, C.red),
  // a LOOT card opened in the chat: the same LOOT COLLECTED as opening that session
  lootFx: (list, from) => lootEffect(list, from),
  // its skill candidates read again: the TODO lists them
  onCands: () => gmTodo.sync(),
});
// GameMaster's shared TODO in the right column (gm-todo.js)
const canPickTodo = () => !!focusId && !studioLocked() && !composer.locked();
const gmTodo = new GmTodo({
  hub,
  focused: () => focusId,
  open: (id) => {
    if (mobile.on) mobile.go(1, false);
    else if (mobile.duo) mobile.closeDuoMenu(false);
    focusSession(id);
  },
  cards: gmCards,
  bossOf: (ev) => bossOf(ev),
  toolShown: (tool) => toolShown(tool),
  toLog: () => root.hasAttribute('data-tavern-status') ? tavern?.open(false) : mobile.on && mobile.go(1, false),
  toast: (text) => toast(text, C.red),
  wakeNow: () => gmUi.wakeNow(),
  canPick: canPickTodo,
  pickTodo: (x) => {
    if (!canPickTodo()) return;
    const r = attachments.toggleTodo(x);
    if (r === 'removed') toast(t('gmaster.todo.tag.removed'), C.cyan);
    else if (r === 'full') toast(t('gmaster.todo.tag.full'), C.red);
    else if (r === 'added') {
      // Keep the tavern's progress panel or TODO page open for more picks.
      if (!root.hasAttribute('data-tavern-status')) {
        gmTodo.toLog();
        backToInput();
      }
      const chips = $('chips');
      chips.scrollLeft = chips.scrollWidth;
    }
  },
  picked: () => new Set(attachments.todoTags().map((x) => x.id)),
});
// another session waits for an answer: its card, and the BOSS QUEUE behind the "!" (xboss.js). An item already on a
// card in GameMaster's chat on screen gets no card of its own here (the BOSS QUEUE still lists it)
const xboss = new CrossBoss({
  hub,
  focused: () => focusId,
  inChat: (s) => gmCards.inChat(s),
  open: (id) => {
    if (mobile.on) mobile.go(1, false); // its BOSS then opens on the STATUS page and comes back to the LOG
    else if (mobile.duo) mobile.closeDuoMenu(false);
    focusSession(id);
  },
  sfx,
  quest: (glyph, text, color) => quest(glyph, text, color),
  toast: (text, color) => toast(text, color),
  calm: () => settings.fx === 2 || matchMedia('(prefers-reduced-motion: reduce)').matches,
  sound: () => settings.alertSound !== false,
  bossOf: (ev) => bossOf(ev),
  toolShown: (tool) => toolShown(tool),
  phone: () => mobile.on,
  cards: () => settings.crossCard !== false,
  off: REPLAY,
});
window.addEventListener('hashchange', () => {
  const id = location.hash.slice(1);
  if (id && id !== focusId && hub.get(id)) focusSession(id);
});
document.addEventListener('visibilitychange', () => {
  updateBadge();
  if (document.hidden) return;
  const s = hub.get(focusId);
  if (s && s.unseen && !isRunning(s) && !turn) collect(s);
});

// ── SHOP and its held buy button: shop-panel.js ──────────────────────
// (it gets this page's objects here, where its code was: the session hub is made by now)
initShopPanel({ econ, sfx, fx, hub, calmFx, params, focusInput });

// this browser's record from before it moved to the server: sent once (choice A: the larger record is used), and
// kept where it was (economy.js importOld)
async function importOldSave() {
  const r = await econ.importOld();
  if (!r) return;
  toast(t(r.used ? 'main.progress.imported' : 'main.progress.notUsed', { lv: r.level || 1, cr: fmtBig(r.dopa || 0) }), r.used ? C.lemon : C.dim);
}

// ── demo / attract mode: celebrate.js ─────────────────────────────────
// (it gets the arena and the composer here, where its code was)
initDemo({ arena, composer, params });

// ── attachments, the input's drafts, voice input, the composer at rest on a phone: composer-extras.js ──
// (made here, where their code was: the session tabs and GameMaster's TODO are made by now)
initComposerExtras({
  syncReplies: (items) => transcript.syncReplies(items),
  drafts,
  sfx,
  fx,
  mobile,
  bar,
  paintInputHint,
  pushPrompt,
  hub,
  gmTodo,
  root,
  composer,
  arena,
  onSlashAction: (cmd) => {
    if (cmd === 'rewind' && focusId && canRewindSession(hub.get(focusId))) {
      openRewindModal({ sessionId: focusId, onDone: () => afterRewind(focusId) });
      return true;
    }
    if (cmd === 'workflow' && focusId && canWorkflowSession(hub.get(focusId))) {
      launchWorkflowUi();
      return true;
    }
    return false;
  },
});

// ── approval: BOSS ENCOUNTER: boss-ui.js ──────────────────────────────
// (made here, where its code was: the arena, the DIFF panel and the phone layout are made by now)
initBossUi({ sfx, celebrate, arena, REPLAY, mobile, diffView, focusInput, paintGmNote });
// GameMaster's lines on this BOSS (its tool boss_note; the item's gmNote in meta.pendings): under the one line above
const encGmNote = document.createElement('div');
encGmNote.className = 'enc-gmnote';
encGmNote.hidden = true;
encExplain.after(encGmNote);
function paintGmNote() {
  const ev = encounter.active;
  const s = ev ? hub.get(focusId) : null;
  const p = s && Array.isArray(s.pendings) ? s.pendings.find((x) => x.id === ev.id) : null;
  const note = (p && p.gmNote) || '';
  if (encGmNote.dataset.note === note && encGmNote.hidden === !note) return;
  encGmNote.dataset.note = note;
  encGmNote.hidden = !note;
  encGmNote.textContent = note ? `${t('gmaster.card.note')}: ${note.replace(/\n/g, ' / ')}` : '';
  if (note) requestAnimationFrame(encMore);
}
// the review of the prohibition suggestions from CLAUDE.md / AGENTS.md (web/js/rules-review.js): a first prompt's gate
const rulesReview = new RulesReview({ sfx, quest, toast });
// a skill session's "install it?" (web/js/skill-smith.js, server/skills/smith.js)
const smithUI = new SkillSmithUI({ openSession: (id) => focusSession(id), celebrate, quest, toast, sfx, off: REPLAY });
// the PARTY / RAID screen (party-ui.js): it gets this page's objects here, once the session hub and the rules review
// are made; none of its functions runs before (they run from events, from the stream and from boot)
initPartyUi({ sfx, arena, party, hub, REPLAY, cutin, root, workerLog, transcript, fx, reward, econ, celebrate: (level, title, opts) => celebrate(level, title, { ...opts, award: opts.kind === 'rank' ? 'hero' : 'merge' }), pushPrompt, updateComposerMeta, paintSendBtn, paintInputHint, renderQueue, backToInput, params, rulesReview, orchMenu, crewMenu });
// the permission knob and the PARTY lever (knobs.js): the same, once the session hub is made
initKnobs({ sfx, fx, hub });

// Alt+V toggles the microphone
window.addEventListener('keydown', (e) => {
  if (e.altKey && (e.key === 'v' || e.key === 'V') && !nativeModalOpen()) {
    e.preventDefault();
    if (voice.supported && (!studioLocked() || voice.on)) {
      sfx.init();
      voice.toggle();
    }
  }
});

// ── wiring ────────────────────────────────────────────────────────────
// audio opens on a gesture; iPhone counts touchend / click (not pointerdown), so all of them are listened to.
// Back on screen, a paused or interrupted context is resumed as soon as it can be (sfx.init on the next tap).
['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'].forEach((t) => window.addEventListener(t, () => sfx.init(), { passive: true, capture: true }));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && sfx.ctx && sfx.ctx.state !== 'running') sfx.ctx.resume().catch(() => {});
});
$('btn-send').addEventListener('click', () => {
  if (isReviewSession(hub.get(focusId))) return;
  sfx.init();
  composer.send();
});
// TELL NOW: shown only while the AI works and its agent can take a message in the middle of a turn (paintSendBtn)
$('btn-steer').addEventListener('click', () => {
  if (isReviewSession(hub.get(focusId))) return;
  sfx.init();
  composer.send({ steer: true });
});
// the queued prompts above the input (renderQueue): FIX / CANCEL / SEND NOW or TELL NOW, and SAVE / KEEP while fixing one
$('queue-list').addEventListener('click', (e) => {
  const b = e.target.closest('.ql-btn');
  const row = b && b.closest('.ql-row');
  if (!row) return;
  sfx.init();
  const act = b.dataset.act;
  if (act === 'edit') queueEditStart(row);
  else if (act === 'save') queueSave(row);
  else if (act === 'stop') queueEditEnd();
  else queueAct(row, act);
});
$('btn-stop').addEventListener('click', () => stopTurn());
$('btn-shop').addEventListener('click', () => openShop(true));
$('shop-close').addEventListener('click', () => openShop(false));
$('shop').addEventListener('pointerdown', (e) => {
  if (e.target === $('shop')) openShop(false);
});
$('btn-records').addEventListener('click', () => openRecords(true));
$('records-close').addEventListener('click', () => openRecords(false));
$('records').addEventListener('pointerdown', (e) => {
  if (e.target === $('records')) openRecords(false);
});
for (const b of document.querySelectorAll('#records .rec-tab')) {
  b.addEventListener('click', () => {
    if (recPage === b.dataset.page) return;
    setRecPage(b.dataset.page);
    sfx.tick();
    renderRecords();
  });
}
$('btn-sound').addEventListener('click', () => {
  sfx.init();
  settings.muted = !settings.muted;
  sfx.setMuted(settings.muted);
  paintSound();
  saveSettings();
});
function applyMusic() {
  sfx.musicOff = !settings.music;
  if (!settings.music) sfx.musicStop(false);
}
function applyCutin() {
  cutin.enabled = settings.cutin !== false;
}
function applyArenaOff() {
  const off = !tavern && !!settings.arenaOff;
  root.classList.toggle('arena-off', off);
  arena.setEnabled(!off);
  // (checkSeen: back from the 3D room or ARENA OFF, drawing does not wait for the IntersectionObserver)
  if (!off) {
    requestAnimationFrame(() => {
      arena.resize();
      arena.checkSeen();
    });
  }
  if (casino) casino.sync();
}
function applyPref(key) {
  saveSettings();
  if (key === 'ultimate') applyUltimate();
  else if (key === 'volume') sfx.setVolume(settings.volume);
  else if (key === 'muted') {
    sfx.setMuted(settings.muted);
    paintSound();
  } else if (key === 'music') applyMusic();
  else if (key === 'fx') applyFx();
  else if (key === 'cutin') applyCutin();
  else if (key === 'arenaOff') applyArenaOff();
  else if (key === 'kujira') kujira.root.hidden = settings.kujira === false;
  else if (key === 'typingSound') sfx.typingOff = !settings.typingSound;
  else if (key === 'titleBadge') updateBadge();
  else if (key === 'voiceLang') voice.lang = settings.voiceLang;
  else if (key === 'crossCard') xboss.sync({ quiet: true });
  else if (key === 'colorFix' || key === 'colorOff') applyLook();
}

// Load the optional room only after the initial session has been restored.
let tavernSeq = 0;
async function applyUltimate(openLog = false) {
  const seq = ++tavernSeq;
  if (!settings.ultimate) {
    tavern?.dispose();
    tavern = null;
    applyArenaOff();
    casino.setMascot(settings.mascot);
    if (mobile.on) {
      mobile.measure();
      mobile.go(1, false);
    }
    return;
  }
  if (tavern || REPLAY) return;
  try {
    const { mountTavern } = await import('./ultimate/index.js');
    if (seq !== tavernSeq) return;
    tavern = mountTavern({
      settings, casino, arena, sfx, xboss, openLog, hub, focusSession, newSession, gm: gmUi, gmTodo, getSession: () => hub.get(focusId),
      sessionTools: {
        groupMenu, renameSession, closeSession, setSessionGroup, jumpAttention,
        hasDraft: id => drafts.has(id), closeSessions: () => switcher.close(),
      },
      sessions: () => switcher.open(), openBookmarks: () => bookmarksUi.open(), closeViewer: () => diffView.close({ quiet: true }),
      message: (text) => toast(text, C.cyan), focus: focusInput,
      exit: () => {
        settings.ultimate = false;
        applyPref('ultimate');
      },
    });
    tavern.setHost(charList.find((c) => c.id === settings.tavernHost));
    casino.setMascot('kujira');
    applyArenaOff();
  } catch {
    if (seq !== tavernSeq) return;
    settings.ultimate = false;
    saveSettings();
    toast(t('ult.failed'), C.red);
  }
}
// how the colour stages look (look.js): the screen and the LOG's finished turns follow at once
function applyLook() {
  setLook(settings);
  heat.relook();
  transcript.relook();
}
const options = new OptionsMenu($('options'), {
  prefs: settings,
  sfx, // OPTIONS → SOUND: the sound's state and a test sound
  onPref: (key) => applyPref(key),
  getSession: () => hub.get(focusId),
  onRevoke: async (id, tool) => hub.upsert(await api('PATCH', `/api/sessions/${id}`, { revokeAlways: tool })),
  onExport: () => exportSession(focusId),
  onTestAlert: (kind) => sfx.sessionAlert(kind),
  onRequestOS: async () => {
    if (!('Notification' in window)) {
      toast(t('main.toast.noNotify'), C.red);
      return false;
    }
    if (Notification.permission === 'granted') return true;
    return (await Notification.requestPermission()) === 'granted';
  },
  onInstructionsChanged: () => refreshCtxChip(focusId),
  onModelsChanged: () => {
    api('GET', '/api/sessions')
      .then((r) => r.sessions.forEach((s) => hub.upsert(s)))
      .catch(() => {});
  },
  tick: () => sfx.tick(),
  onSetup: () => {
    options.close();
    setup.open();
  },
  onRestart: () => {
    options.close();
    restartUi.open();
  },
});
// this server's own restart (web/js/restart.js; server/restart.js): its confirming screen, its bar, "restarting"
const restartUi = new RestartUi({ toast: (text) => toast(text, C.red) });
// a new version of Crunch Code (web/js/update.js; server/update.js): the bar at the top and its screen
const updates = updateUi({ onRestart: () => restartUi.open(), toast: (text) => toast(text, C.red) });
// a low free space: a bar, and its button opens OPTIONS → DATA (its STORAGE rows)
const storageBar = new StorageBar({ onOpen: () => options.open('data') });
// SETUP: the first-run setup (web/js/setup.js). It opens by itself on a new data folder (boot), from OPTIONS' SETUP
// chip, and with ?setup. A default model picked there also goes to the first session while it is still empty
const setup = new SetupGuide($('setup'), {
  prefs: settings,
  onPref: (key) => applyPref(key),
  onDefaultModel: async (ref) => {
    const cur = hub.get(focusId);
    if (!cur || cur.kind || cur.turns || isRunning(cur) || cur.modelRef === ref || isRetiredModelRef(cur.modelRef)) return;
    try {
      hub.upsert(await api('PATCH', `/api/sessions/${cur.id}`, { modelRef: ref }));
    } catch {
      /* the next new session uses it */
    }
  },
  onPreview: () => celebrate(3, 'COMBO!', { sub: 'SETUP' }),
  toast: (text) => toast(text, C.cyan),
});
$('btn-guild').addEventListener('click', () => {
  sfx.init();
  guild.open();
});
const usage = new UsagePanel($('usage'), { sfx });
usage.startBadge($('btn-usage'));
$('btn-usage').addEventListener('click', () => {
  sfx.init();
  usage.open();
});
const tailnetPanel = new TailnetPanel($('tailnet'), { btn: $('btn-tailnet'), sfx, toast, colors: C });
let bmJumpSeq = 0;
async function openBookmarkedTurn(sessionId, turnId) {
  const seq = ++bmJumpSeq;
  if (mobile.on) mobile.go(1, false);
  else if (mobile.duo) mobile.closeDuoMenu(false);
  await focusSession(sessionId);
  if (seq !== bmJumpSeq || focusId !== sessionId) return;
  if (!turnId) return;
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const until = performance.now() + 8000;
  let page = '';
  while (performance.now() < until) {
    await frame();
    if (seq !== bmJumpSeq || focusId !== sessionId) return;
    if (focusLoading === sessionId || transcript.sid !== sessionId) continue;
    const row = [...transcript.root.querySelectorAll('.msg.ai[data-turn]')].find((n) => n.dataset.turn === turnId);
    if (!row) {
      const more = transcript.el.querySelector(':scope > .history-more');
      if (!more) return;
      if (page !== more.textContent) {
        page = more.textContent;
        more.click();
      }
      continue;
    }
    await frame();
    if (seq !== bmJumpSeq || focusId !== sessionId || !row.isConnected) return;
    transcript.follow = false;
    row.scrollIntoView({ block: 'center', inline: 'nearest' });
    row.classList.add('bm-jump-hit');
    setTimeout(() => row.classList.remove('bm-jump-hit'), 2500);
    return;
  }
}
const bookmarksUi = new BookmarksUi({
  modal: $('bookmarks'),
  btn: $('btn-bookmarks'),
  countEl: $('bookmarks-count'),
  transcript,
  hub,
  focused: () => focusId,
  openSession: (sid, tid) => openBookmarkedTurn(sid, tid),
  sfx,
  toast,
  colors: C,
  replay: REPLAY,
});
$('btn-tailnet').addEventListener('click', () => {
  sfx.init();
  tailnetPanel.open();
});
$('btn-options').addEventListener('click', () => {
  sfx.init();
  options.open();
});
const grimoire = new Grimoire($('grimoire'), { sfx, onEditGlobal: () => options.open('instructions'), rulesReview });
transcript.onContext = () => openGrimoire('agents');
// a skill candidate's card in the LOG: "see in GUILD" opens GUILD → SKILLS → Candidates
transcript.onSkills = () => {
  guild.ui.skills = { ...(guild.ui.skills || {}), view: 'cands' };
  guild.open('skills');
};
// a candidate's card: "make skill" opens the new 🃏 session, "open" goes to the one that makes it
transcript.onOpenSession = (id) => focusSession(id);
transcript.onWorkflowOpenExtensions = () => options.open('extensions');
transcript.sfx = sfx;

function canWorkflowSession(s) {
  return !!(s && s.kind !== 'gm' && s.kind !== 'skill' && s.kind !== 'character' && s.kind !== 'review');
}

function launchWorkflowUi({ workflowId = '', objective = '', forceModal = false } = {}) {
  const s = hub.get(focusId);
  if (!s || !canWorkflowSession(s)) {
    toast(t('wf.err.noSession'), C.red);
    return;
  }
  openWorkflowPicker({
    sessionId: s.id,
    workspace: s.workspace || '',
    workflowId,
    objective,
    forceModal,
    onOpenExtensions: () => options.open('extensions'),
    onStarted: (run) => {
      if (focusId === s.id) transcript.upsertWorkflowRun(run);
    },
    toast: (msg) => toast(msg, C.red),
    sfx,
  });
}

async function restoreWorkflowRuns(id, seq) {
  if (REPLAY || !id) return;
  try {
    const res = await api('GET', `/api/workflow-runs?sessionId=${encodeURIComponent(id)}&limit=20`);
    if (seq !== focusSeq || focusId !== id) return;
    const runs = Array.isArray(res && res.runs) ? res.runs.slice().reverse() : [];
    for (const run of runs) transcript.upsertWorkflowRun(run);
  } catch {
    /* non-fatal */
  }
}
// …and the model that makes it (a session's meta: its model, effort)
transcript.metaOf = (id) => hub.get(id);
// the waiting card's stop button: only the prohibition suggestions stop, the turn goes on
transcript.onRulesStop = () => {
  if (focusId) api('POST', `/api/sessions/${focusId}/rules/scan-stop`, {}).catch((err) => toast(err.message, C.red));
};
$('btn-ctx').addEventListener('click', () => {
  sfx.init();
  openGrimoire();
});
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat || nativeModalOpen()) return;
  if (party.isOpen) {
    if (party.mode === 'formation') party.endFormation();
    else party.minimize();
  } else if (guild.isOpen) guild.close();
  else if (usage.isOpen) usage.close();
  else if (tailnetPanel.isOpen) tailnetPanel.close();
  else if (bookmarksUi.isOpen) bookmarksUi.close();
  else if (grimoire.isOpen) grimoire.close();
  else if (workerLog.isOpen) workerLog.close();
  else if (openPopover()) openPopover().close();
  else if (options.isOpen) options.close();
  else if (switcher.isOpen) switcher.close();
  else if (!$('shop').hidden) openShop(false);
  else if (!$('records').hidden) openRecords(false);
  else if (!document.querySelector('.modal:not([hidden]),.lightbox') && btw.isOpen()) btw.close();
  else if ($('encounter').hidden) tavern?.back();
});
// session + menu shortcuts (Alt+letters use the physical key so IME / layouts don't matter)
window.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229 || nativeModalOpen()) return;
  const mod = e.ctrlKey || e.metaKey;
  // Esc is reserved for navigation. Keep the stop chord away from IME
  // composition, key repeats, other dialogs and sessions out of view.
  if (mod && e.shiftKey && !e.altKey && e.code === 'Period') {
    if (e.defaultPrevented || !busy || e.repeat || document.querySelector('.modal:not([hidden]),.lightbox,dialog[open]')) return;
    const stop = $('btn-stop');
    if (stop.disabled || !stop.getClientRects().length || getComputedStyle(stop).visibility !== 'visible') return;
    e.preventDefault();
    stop.click();
    return;
  }
  if (mod && !e.altKey && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    if (switcher.isOpen) switcher.close();
    else switcher.open();
    return;
  }
  if (mod && !e.altKey && e.key === ',') {
    e.preventDefault();
    if (options.isOpen) options.close();
    else options.open();
    return;
  }
  if (e.key === 'F2' && !switcher.isOpen && !options.isOpen) {
    e.preventDefault();
    if (tavern) tavern.rename();
    else bar.rename(focusId);
    return;
  }
  if (!e.altKey || mod) return;
  const code = e.code;
  const dir = e.key === '[' ? -1 : e.key === ']' ? 1 : code === 'BracketLeft' ? -1 : code === 'BracketRight' ? 1 : 0;
  if (code === 'Digit0') {
    // GameMaster: its own place, outside the numbered tabs (web/js/gm.js)
    e.preventDefault();
    gmUi.open();
  } else if (/^Digit[1-9]$/.test(code)) {
    e.preventDefault();
    const s = hub.open()[Number(code.slice(5)) - 1];
    if (s) focusSession(s.id);
  } else if (code === 'KeyJ') {
    e.preventDefault();
    jumpAttention();
  } else if (code === 'KeyN') {
    e.preventDefault();
    newSession();
  } else if (code === 'KeyW') {
    e.preventDefault();
    closeSession(focusId);
  } else if (code === 'KeyI') {
    e.preventDefault();
    if (grimoire.isOpen) grimoire.close();
    else openGrimoire();
  } else if (code === 'KeyP') {
    e.preventDefault();
    const s = hub.get(focusId);
    if (!isReviewSession(s)) permMenu.toggle(s);
  } else if (code === 'KeyM') {
    e.preventDefault();
    const s = hub.get(focusId);
    if (!isReviewSession(s)) modelMenu.toggle(s);
  } else if (code === 'KeyO') {
    e.preventDefault();
    if (!isReviewSession(hub.get(focusId))) toggleOrchMenu();
  } else if (code === 'KeyG') {
    e.preventDefault();
    if (guild.isOpen) guild.close();
    else guild.open();
  } else if (code === 'KeyK') {
    e.preventDefault();
    switcher.open();
  } else if (dir) {
    e.preventDefault();
    cycleSession(dir);
  }
});
// what this page earned goes to the server (economy.js: kept in localStorage until the server has taken it)
window.addEventListener('beforeunload', () => econ.save());
econ.context = () => ({ turnId: turn ? turn.turnId : null, owner: turn ? turn.owner !== false : true });
econ.start((path, body) => api('POST', path, body));

sfx.setVolume(settings.volume);
sfx.setMuted(settings.muted);
if (!REPLAY) initMusic(sfx);
sfx.typingOff = !settings.typingSound;
voice.lang = settings.voiceLang;
paintSound();
applyFx();
applyMusic();
applyCutin();
applyArenaOff();
applyLook();
refreshShopBadge();

let booted = false;
let booting = false;
let bootRetryTimer = 0;
let bootTries = 0;
function bootRetryNow() {
  if (booted || booting) return;
  clearTimeout(bootRetryTimer);
  bootRetryTimer = 0;
  boot();
}
async function boot() {
  if (booted || booting) return;
  booting = true;
  clearTimeout(bootRetryTimer);
  bootRetryTimer = 0;
  let setupNow = false;
  try {
    const cfg = await api('GET', '/api/config', undefined, { timeout: 12000 });
    tailnetPanel.setLocal(!REPLAY && !!cfg.local);
    setupNow = !!cfg.setup; // the first-run setup is pending (server/settings.js setupPending)
    setModel(REPLAY ? 'replay' : cfg.model);
    setServerVision(cfg.vision !== false);
    // a computer gets the keys; a phone (html.is-mobile, style.css) gets only what is done by tapping
    readyHtml =
      `<b>◆ READY</b> — ${cfg.provider === 'mock' ? t('main.ready.mock') : t('main.ready.model', { model: escHtml(cfg.model) })}<br>` +
      `<span class="kb-only">${t('main.ready.line1')}<br>${t('main.ready.line2')}<br>${t('main.ready.line3')}</span>` +
      `<span class="touch-only">${t('main.ready.touch1')}<br>${t('main.ready.touch2')}</span>`;
  } catch {
    booting = false;
    if (!bootTries) transcript.addSystem(t('main.sys.noServer'));
    bootTries++;
    const wait = Math.min(8000, 1500 * 2 ** Math.min(bootTries - 1, 3));
    bootRetryTimer = setTimeout(() => {
      bootRetryTimer = 0;
      boot();
    }, wait);
    return;
  }
  booted = true;
  booting = false;
  bootTries = 0;
  if (REPLAY) {
    transcript.addSystem(readyHtml);
    return;
  }
  restartUi.init(); // this server's boot id (a restart reloads the page when it changes), and a restart that waits
  updates.init(); // a new version the server already knows of
  hub.start();
  loadOrchConfig();
  bookmarksUi.load();
  await hub.ready;
  let last = null;
  try {
    last = localStorage.getItem(LAST_FOCUS_KEY);
  } catch {
    last = null;
  }
  const open = hub.open();
  const fromHash = hub.get(location.hash.slice(1));
  const gm = hub.gm();
  const pick = fromHash || (gm && !gm.archived ? gm : null) || (last && open.find((s) => s.id === last)) || [...open].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (pick) await focusSession(pick.id);
  else await ensureSession();
  if (settings.ultimate) applyUltimate(!!fromHash || pick?.state === 'blocked');
  // the first-run setup: pending, asked for (?setup), or the page reloaded by its language switch (on that step)
  const again = SetupGuide.reopenStep();
  if (setupNow || params.has('setup') || again != null) setup.open({ step: again != null ? again : Number(params.get('setup')) - 1 || 0 });
}
const bootPromise = boot();

let lastT = performance.now();
// while the AI works and you are not typing, the combo box shows the battle: its combo and multiplier
let battleShown = false;
let battleBoxT = 0;
function battleBox(dt) {
  battleBoxT -= dt;
  if (battleBoxT > 0) return;
  battleBoxT = 0.15;
  renderStreak();
  const idle = composer.combo === 0 && composer.power === 0 && !$('input').value;
  // the shared battle (server/battle.js) has the box while a turn runs anywhere, and while it holds and cools after
  // the last one; while the AI works on this page it keeps the box even with a draft in the input (composer.js)
  if (heat.on && (busy || idle)) {
    battleShown = true;
    const n = heat.numbers();
    // written only when they changed: each write is a change to the page (style, layout, the icon swap's observer)
    const put = (id, s) => {
      const el = $(id);
      if (el.textContent !== s) el.textContent = s;
    };
    put('combo', n.combo >= 100000 ? fmtBig(n.combo) : fmt(n.combo));
    put('tier', 'BATTLE');
    put('mult', `×${fmtMult(n.mult)}`);
    put('power', fmtBig(n.power));
    $('combo-box').classList.add('battle');
    $('combo-box').classList.toggle('cooling', heat.view.state === 'after');
    paintLanes();
  } else if (battleShown && !busy) {
    battleShown = false;
    $('combo-box').classList.remove('battle', 'cooling');
    paintLanes(true);
    composer.render(); // back to the typing numbers
  }
  paintBonusGhost();
}

// next to POWER: the sessions whose turns are in it now (their sigils in their own colour; past four, "+N")
let lanesShown = '';
function paintLanes(clear = false) {
  const el = $('power-lanes');
  if (!el) return;
  const lanes = clear || !heat.view ? [] : heat.view.lanes || [];
  const key = lanes.map((l) => l.sid).join(',');
  if (key === lanesShown) return;
  lanesShown = key;
  el.hidden = !lanes.length;
  el.textContent = '';
  for (const l of lanes.slice(0, 4)) {
    const s = hub.get(l.sid);
    const i = document.createElement('i');
    i.textContent = s ? s.sigil : '◆';
    if (s) i.style.color = hueColor(s);
    el.appendChild(i);
  }
  if (lanes.length > 4) el.appendChild(document.createTextNode(`+${lanes.length - 4}`));
  el.title = t('main.battle.lanes', { names: lanes.map((l) => sesName(l.sid) || '?').join(' / ') });
}

// Waiting for the AI: a turn runs, no BOSS or PARTY SELECT waits on you, and no event has come for a while.
// The arena shows it (WAITING + seconds + a soft tick, after arena.WAIT_AFTER s). The battle's own clock is the
// server's: it stops while some session's AI works and nothing has come from any session for 2 s (battle-core.js)
function quietSeconds(now) {
  const T = turn;
  if (!T || !T.live || !busy || encounter.active || party.pendingGate || rulesReview.pendingGate || T.lastEvAt == null) return 0;
  if (T.link && T.link.cut) return 0; // the connection is lost: that box shows instead of WAITING
  return Math.max(0, (now - T.lastEvAt) / 1000);
}

let rainbowHue = 190;
let cycT = 0; // seconds until --cyc is written again (CYC_STEP)
// the rainbow's --cyc is written 10 times a second, not on every frame: each write has the whole page's style worked
// out again (and on a phone, at every frame, that kept the CPU busy with nothing else happening)
const CYC_STEP = 0.1;
let mobileSyncT = 0;
let heatShown = ''; // the --heat value last written (written again only when it changes)
// A phone (the phone layout, or a finger as the pointer) draws 30 frames a second, not the screen's 60: the loop's
// work (the arena, the effects overlay, the face, the HUD) runs on every other frame with the time of both, so
// everything moves as fast as before and only the number of pictures halves (a phone's battery and heat)
const PHONE_STEP = 1 / 30 - 0.004; // a little under, so every second frame at 60 Hz counts even with timer jitter
const fingerPointer = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
// The frames in between are not asked for: asking for a frame, even one where the loop does nothing, has the browser
// prepare and hand over a whole frame (on a phone's LOG page at rest that was most of the main thread's work). A
// timer asks for the next frame PHONE_ASK before the next step is due, so the frame that comes is that step's (at
// 60 Hz: asked about 23 ms after a step, after the frame in between has begun, even when that one begins late).
const PHONE_ASK = 0.006;
let stepAcc = 0;
function nextFrame(now) {
  if (mobile.touch || fingerPointer) {
    const wait = now + (PHONE_STEP - stepAcc - PHONE_ASK) * 1000 - performance.now();
    if (wait > 1) {
      setTimeout(() => requestAnimationFrame(loop), wait);
      return;
    }
  }
  requestAnimationFrame(loop);
}
function loop(now) {
  const elapsed = Math.max(0, (now - lastT) / 1000);
  lastT = now;
  if (mobile.touch || fingerPointer) {
    stepAcc += elapsed;
    if (stepAcc < PHONE_STEP) {
      nextFrame(now);
      return;
    }
  } else stepAcc = elapsed;
  const dt = Math.min(0.05, stepAcc);
  stepAcc = 0;
  const quiet = quietSeconds(now);
  arena.waiting(quiet);
  // the battle's clock is the server's (it stops while some AI works quietly); this moves the S rank's moment and a
  // BOSS DEFEAT BONUS count-up on, and REPLAY's own battle
  heat.tick(dt, { quiet });
  const warmth = Math.max(composer.tick(dt), heat.heat() * 0.85).toFixed(3);
  if (warmth !== heatShown) {
    heatShown = warmth;
    root.style.setProperty('--heat', warmth);
  }
  battleBox(dt);
  // the rainbow tiers cycle the colour tokens themselves (style.css reads --cyc); low-flash mode slows it right down
  const tierNow = Number(root.dataset.tier || 0);
  if (tierNow >= 5) {
    // past RAINBOW MAX ("+N") the colours turn a little faster for every stage more (not in low-flash mode)
    rainbowHue = (rainbowHue + dt * (settings.lowFlash ? 12 : tierNow === 6 ? Math.min(240, 120 + heat.over() * 15) : 45)) % 360;
    cycT -= dt;
    if (cycT <= 0) {
      cycT = CYC_STEP;
      root.style.setProperty('--cyc', rainbowHue.toFixed(0));
    }
  }
  const kujiraOn = settings.kujira !== false;
  if (kujira.root.hidden === kujiraOn) kujira.root.hidden = !kujiraOn;
  kujira.frame(dt, { tier: tierNow, needYou: !!(encounter.active || party.pendingGate || rulesReview.pendingGate), scene: arena.scene, busy });
  mobileSyncT -= dt;
  if (mobile.touch && mobileSyncT <= 0) {
    mobileSyncT = 0.25;
    mobile.sync({ combo: composer.combo });
  }
  arena.setDraft({ power: composer.power + Math.round(composer.combo * composer.mult), mult: composer.mult, combo: composer.combo });
  demoBot.step(dt);
  if (!settings.shake) {
    arena.shake = 0;
    setAppShake(0);
  }
  if (settings.lowFlash) arena.flashAll = Math.min(arena.flashAll, 0.08);
  arena.lowFlash = !!settings.lowFlash;
  fx.flashScale = settings.lowFlash ? 0.2 : 1;
  arena.frame(dt);
  fx.frame(dt);
  hudFrame(dt);
  if (appShake > 0.3) {
    appEl.style.transform = `translate(${((Math.random() - 0.5) * appShake).toFixed(1)}px, ${((Math.random() - 0.5) * appShake).toFixed(1)}px)`;
    setAppShake(appShake * Math.pow(0.003, dt));
  } else if (appEl.style.transform) {
    appEl.style.transform = '';
    setAppShake(0);
  }
  nextFrame(now);
}
requestAnimationFrame(loop);

focusInput();
// dev: ?demo types DEMO_TEXT and sends it (the bot then plays the arena: demoBot); there is no button for it on the
// screen. ?demo: 600 ms after the app has started. ?demo=<ms>: when the page has been open <ms> ms (performance.now;
// at once if the app starts later), so the trailer's scenes can time it on the page's own clock
if (params.has('demo')) {
  const at = Number(params.get('demo'));
  setTimeout(runDemo, at > 0 ? Math.max(0, at - performance.now()) : 600);
}
// dev: ?raid=demo plays web/dev/raid-replay.json, a recorded mock RAID (Ⅱ DRAFT: planner → PARTY
// SELECT → workers with BOSSes and a retry → review → MERGE TITAN) on the party arena.
// &seek=N&hold freezes N seconds in (screenshots); &mini keeps PARTY SELECT minimised.
async function runRaidDemo() {
  if (busy) return;
  let objective = 'RAID';
  try {
    const evs = await (await fetch(REPLAY_URL)).json();
    const st = evs.find((e) => e.type === 'orch.start');
    if (st && st.run && st.run.objective) objective = st.run.objective;
  } catch {
    /* the replay reports a missing file itself */
  }
  runReplay(objective, { power: 0, mult: 1, lines: 1 }, []);
}
if (RAID_DEMO && !params.has('demo')) setTimeout(runRaidDemo, 700);
if (params.has('shop')) setTimeout(() => openShop(true), 300);
// dev: ?records opens RECORDS (?records=stats / ?records=dex: that page)
if (params.has('records')) setTimeout(() => openRecords(true, params.get('records') || ''), 300);
// dev: ?stuck plays the STUCK ×3 moment (buzz, STUCK pop, the mascot's cut-in)
if (params.has('stuck')) setTimeout(() => stuckFx('read_file', 3), 2500);
// Scripted Swarm demo. The real Swarm is handled by swarmEvent.
let swarmRun = null;
async function startSwarm() {
  stopLabDemo(false);
  if (swarmRun) swarmRun.abort();
  const lang = document.documentElement.lang === 'en' ? 'en' : 'ja';
  let id;
  try {
    ({ id } = await api('POST', '/api/swarm/runs', { lang, speed: 1 }));
  } catch {
    toast(t('main.swarm.noKernel'), C.red);
    return;
  }
  const board = new SwarmBoard(arena, swarmHooks(null, true));
  arena.swarmBoard = board;
  arena.setScene('swarm');
  mobile.showStatus();
  const ac = new AbortController();
  swarmRun = ac;
  // STOP on the arena: the demo just stops showing
  document.querySelectorAll('.swarm-stop').forEach((b) => b.remove());
  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'swarm-stop';
  stopBtn.textContent = t('main.swarm.stop');
  stopBtn.addEventListener('click', () => {
    stopBtn.disabled = true;
    stopBtn.textContent = t('main.swarm.stopping');
    ac.abort();
  });
  (document.querySelector('.arena-wrap') || document.body).append(stopBtn);
  try {
    await readSSE(`/api/swarm/runs/${id}/stream?from=0`, {
      signal: ac.signal,
      onEvent: (ev) => {
        board.onEvent(ev);
        if (ev.type === 'swarm.refused') toast(t('main.kernel.refusedBy', { agent: ev.agent, op: ev.move, why: refusalText(ev.error) }), C.orange);
        else if (ev.type === 'swarm.end') {
          // (the board shows the shield, counts the checklist up and brings the SWARM CLEAR cut-in: swarmHooks)
          stopBtn.remove();
          if (ev.status !== 'done') toast(t('main.swarm.failed', { why: ev.status }), C.red);
        }
      },
    });
  } catch {
    /* stopped */
  }
  // stopped before its end: the board ends too (its music stops)
  if (!board.ended) board.onEvent({ type: 'swarm.end', status: 'stopped' });
  stopBtn.remove();
  if (swarmRun === ac) swarmRun = null;
}

// dev: ?swarm plays the Swarm demo on the arena
if (params.has('swarm')) setTimeout(() => startSwarm(), 1500);

// Client-side scripted LAB Verification Cascade demo (?lab / ?lab=optimize &speed=2, and PARTY/LAB DEMO button).
// Feeds exact server/lab/run.js event shapes into the same LabBoard used by live LAB runs.
let labDemoCtl = null;
function stopLabDemo(endBoard = true) {
  const ctl = labDemoCtl;
  labDemoCtl = null;
  if (!ctl) return;
  for (const timer of ctl.timers) clearTimeout(timer);
  ctl.timers.length = 0;
  if (ctl.stopBtn) ctl.stopBtn.remove();
  if (endBoard && ctl.board && !ctl.board.ended) {
    ctl.board.onEvent({
      type: 'lab.end',
      status: 'done',
      reason: 'stopped',
      verified: ctl.board.counts.verified,
      doors: ctl.board.counts.doors,
      best: ctl.board.bestScore,
      baseline: ctl.board.baselineScore,
      gens: ctl.board.gen,
    });
  }
}

function startLabDemo({ track = 'audit', speed = 1 } = {}) {
  if (busy) {
    toast(t('main.lab.demoBusy'), C.orange);
    return;
  }
  if (swarmRun) swarmRun.abort();
  stopLabDemo(false);
  const demoTrack = track === 'optimize' ? 'optimize' : 'audit';
  const mult = Math.max(0.25, Math.min(8, Number(speed) || 1));
  const timers = [];
  const ctl = { timers, stopBtn: null, board: null };
  labDemoCtl = ctl;

  const board = new LabBoard(arena, labHooks({
    demo: true,
    onDispose: () => {
      if (labDemoCtl === ctl) stopLabDemo(false);
    },
  }));
  ctl.board = board;
  arena.labBoard = board;
  arena.setScene('lab');
  mobile.showStatus();

  document.querySelectorAll('.swarm-stop').forEach((b) => b.remove());
  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'swarm-stop lab-stop';
  stopBtn.textContent = t('main.lab.stop');
  stopBtn.addEventListener('click', () => stopLabDemo(true));
  (document.querySelector('.arena-wrap') || document.body).append(stopBtn);
  ctl.stopBtn = stopBtn;

  const script = buildLabDemoScript({ track: demoTrack });
  for (const step of script) {
    const delayMs = Math.max(0, Math.round((step.t * 1000) / mult));
    const h = setTimeout(() => {
      if (labDemoCtl !== ctl || board.disposed) return;
      board.onEvent(step.ev);
      if (step.ev.type === 'lab.end') {
        if (ctl.stopBtn) ctl.stopBtn.remove();
        ctl.stopBtn = null;
        if (labDemoCtl === ctl) labDemoCtl = null;
      }
    }, delayMs);
    timers.push(h);
  }
}

// dev: ?lab / ?lab=optimize (&speed=2) plays the LAB Verification Cascade demo on the 2D arena
if (params.has('lab')) {
  const rawTrack = (params.get('lab') || '').toLowerCase();
  const demoTrack = rawTrack === 'optimize' ? 'optimize' : 'audit';
  const demoSpeed = Math.max(0.25, Math.min(8, Number(params.get('speed')) || 1));
  bootPromise.then(() => {
    setTimeout(() => startLabDemo({ track: demoTrack, speed: demoSpeed }), 250);
  });
}
// dev: ?shield plays a kernel refusal (the rule's shield in the arena)
if (params.has('shield')) setTimeout(() => (arena.shield(refusalText('busy')), sfx.shield()), 1500);
// dev: ?boss=github shows the REPO KRAKEN, ?boss=relic the RELIC WARDEN (an equipment tool asking; nothing runs)
// ?boss=cmd / read / chain / wrap / subst / code / high: the SHELL DRAGON with what ALWAYS would allow (or why it is not offered)
const DEV_CMD_BOSS = {
  cmd: { command: 'node scripts/check.js', heads: ['node scripts/'] },
  read: { command: 'grep -n "BOSS" web/js/main.js | head -40 && node scripts/check.js > ~/.crunch-code/scratch/dev/check.log', heads: ['grep', 'head', 'node scripts/'], headsReadOnly: ['grep', 'head'] },
  chain: { command: 'git status && npm test 2>&1 | tail -5', heads: ['git status', 'npm test', 'tail -5'] },
  subst: { command: 'git log $(git merge-base HEAD main)..HEAD', headsWhy: 'subst', noAlways: true },
  code: { command: 'node -e "console.log(process.version)"', headsWhy: 'code', noAlways: true },
  wrap: { command: 'timeout 580 node scripts/server-test.js', heads: ['timeout node scripts/'] },
  high: { command: 'rm -rf build', heads: ['rm -rf'], risk: 'high', noAlways: true },
  // the shapes that pushed the buttons out of a phone's arena: many heads, a long command
  many: { command: 'cat scripts/check.js | head -40 && node scripts/i18n-check.js 2>&1 | tail -15 && git diff --stat && npm run sweep', heads: ['cat scripts/', 'head -40', 'node scripts/', 'tail -15', 'git diff', 'npm run sweep'] },
  long: { command: `node -e "${'const a = require(\\"fs\\").readFileSync(\\"web/js/arena.js\\", \\"utf8\\"); console.log(a.split(\\"\\\\n\\").length); '.repeat(4)}" && echo done`, heads: ['node -e', 'echo done'] },
};
if (DEV_CMD_BOSS[params.get('boss')]) {
  const b = DEV_CMD_BOSS[params.get('boss')];
  setTimeout(() => openEncounter({ id: 'dev-boss', tool: 'run_command', target: b.command, risk: b.risk || 'medium', preview: `$ ${b.command}\n(cwd: dev - nothing runs)`, heads: b.heads, headsReadOnly: b.headsReadOnly, headsWhy: b.headsWhy, noAlways: !!b.noAlways }), 1500);
} else if (params.has('boss')) {
  const gh = params.get('boss') !== 'relic';
  const equip = gh ? { id: 'github', name: 'GitHub', icon: '🐙', color: '#7ee787' } : { id: 'calc', name: 'Calculator', icon: '🧮', color: '#ffb347' };
  setTimeout(() => openEncounter({ id: 'dev-boss', tool: `use_equipment:${equip.id}/${gh ? 'list_issues' : 'add'}`, target: `${equip.id}/${gh ? 'list_issues' : 'add'}`, risk: 'medium', preview: gh ? '{"owner":"balaena01","repo":"crunch-code"}' : '{"a":1,"b":2}', equip, noAlways: false }), 1500);
}
// dev: ?hazard=cmd / file / long / keys / keycmd shows a prohibition's warning (nothing waits on the server; the buttons
// answer nobody). keys / keycmd: the built-in builtin:keys (a write of config.json, a command on it), shown hidden
if (params.has('hazard') && /^key/.test(params.get('hazard'))) {
  const cmd = params.get('hazard') === 'keycmd';
  const file = '~/.crunch-code/config.json';
  const hit = { id: 'builtin:keys', builtin: true, kind: 'path', pattern: 'config.json', path: file, ...(cmd ? { unit: { text: file, via: '' } } : {}) };
  setTimeout(() => openEncounter({ id: 'dev-hazard', tool: cmd ? 'run_command' : 'write_file', target: cmd ? `cat ${file}` : file, prohibited: { builtin: true, hidden: true, kind: cmd ? 'command' : 'write', hits: [hit], items: [], diff: null, why: cmd ? 'I will check which model is set.' : 'I will add the API key to the settings.' } }), 1500);
} else if (params.has('hazard')) {
  const kind = params.get('hazard') || 'cmd';
  const item = { id: 'p-dev001', text: 'Do not use git add -A. Name the files one by one.', enabled: true, commands: ['git add -A'], paths: [], source: { file: 'AGENTS.md', line: 31 } };
  const long = `cd web && ${'node scripts/check.js && '.repeat(30)}git add -A && git commit -m "wip"`;
  const ev = kind === 'file'
    ? { id: 'dev-hazard', tool: 'write_file', target: 'AGENTS.md', prohibited: { builtin: true, kind: 'write', hits: [{ id: 'builtin:instructions', builtin: true, kind: 'path', pattern: 'AGENTS.md', path: 'AGENTS.md' }], items: [], diff: '… 12 lines\n  ## Writing\n- - Short sentences.\n+ - Short sentences, no metaphors.\n  - Code and comments in English.', why: 'I will add one writing rule to AGENTS.md.' } }
    : { id: 'dev-hazard', tool: 'run_command', target: kind === 'long' ? long : 'cd web && git add -A && git commit -m "wip"', prohibited: { builtin: false, kind: 'command', hits: [{ id: item.id, text: item.text, builtin: false, kind: 'command', pattern: 'git add -A', unit: { text: 'git add -A', via: kind === 'long' ? 'bash -c' : '' } }], items: [item], why: 'I will stage everything and commit.' } };
  setTimeout(() => openEncounter(ev), 1500);
}
// dev: ?bonus=demo plays a BOSS DEFEAT BONUS on this page only (×12.3 → ×48.0; ?bonus=dodge: DODGE BONUS). The
// HUD shows a made-up battle for it; nothing is sent to the server
if (params.has('bonus')) {
  setTimeout(() => {
    const from = { mult: 12.3, combo: 0, stage: 4, color: 4, over: 0, power: 3075 };
    const to = { mult: 48, combo: 58, stage: 5, color: 5, over: 0, power: 12000 };
    // as onBattle does it: the count-up first, then the battle's new numbers (so the regained stages are no COLOR UP)
    playBonus({ from, to, waited: 42, sid: focusId, decision: params.get('bonus') === 'dodge' ? 'deny' : 'allow' });
    heat.setBattle({ state: 'live', ...to, lanes: [], held: null, peak: 48, maxCombo: 58, turns: 1, sessions: 1 });
  }, 1800);
}
if (Number(params.get('battle')) > 0) {
  const m = Number(params.get('battle'));
  setTimeout(() => {
    devBattle = true;
    const stage = gainOf(m) + 2;
    const lanes = hub.open().slice(0, 6).map((s) => ({ sid: s.id, power: 1 }));
    heat.view = null; // shown as a page that just opened: no COLOR UP for it
    heat.setBattle({ state: 'live', mult: m, combo: Math.round(m * 3) + 7, stage, color: Math.min(MAX_COLOR, stage), over: Math.max(0, stage - MAX_COLOR), power: Math.round(m * 123457), lanes, held: { mult: m * 1.25, stage, combo: 0 }, peak: m, maxCombo: Math.round(m * 3), turns: 12, sessions: lanes.length });
  }, 1500);
}
// dev: ?switcher opens SESSION SELECT, ?options=agent opens OPTIONS on a section
if (params.has('switcher')) setTimeout(() => switcher.open(), 1500);
if (params.has('newsession')) setTimeout(() => newSession(), 1500);
if (params.has('folderbrowser')) setTimeout(() => {
  newSession();
  const browse = (n = 0) => (newDialog.sel ? newDialog.openBrowser() : n < 50 && setTimeout(() => browse(n + 1), 200)); // once its lists are in
  setTimeout(browse, 300);
}, 1500);
if (params.has('grimoire')) setTimeout(() => openGrimoire(params.get('grimoire') || undefined), 1800);
if (params.has('permmenu')) setTimeout(() => permMenu.open(hub.get(focusId)), 1800);
if (params.has('equipmenu')) setTimeout(() => equipMenu.open(hub.get(focusId)), 1800);
if (params.has('modelmenu')) setTimeout(() => modelMenu.open(hub.get(focusId)), 1800);
if (params.has('options')) setTimeout(() => options.open(params.get('options') || 'sound'), 900);
if (params.has('tailnet')) setTimeout(() => tailnetPanel.open(), 900);
if (params.has('orchmenu')) setTimeout(() => toggleOrchMenu(), 1800);
// dev: ?party=demo (Ⅱ DRAFT) | manual (Ⅲ) | auto (Ⅰ formation; add &hold to keep it) | report
// (a finished RAID in the log), ?workerlog=demo: fixture data, no engine needed
if (params.has('guild')) setTimeout(() => (params.get('guild') === 'demo' ? guild.open('heroes', { demo: true }) : guild.open(params.get('guild') || 'heroes')), 1500);
if (params.has('party')) setTimeout(() => partyDemo(params.get('party') || 'demo'), 1500);
if (params.get('workerlog') === 'demo') {
  setTimeout(() => workerLog.open({ label: '🔨 t2 · Codex coder', icon: '🔨', taskId: 't2', dispatchId: 'd2', attempt: 1, status: 'live', tokens: { in: 8210, out: 1630 }, ms: 41200, events: PARTY_DEMO.workerEvents(), files: PARTY_DEMO.workerFiles() }), 1600);
}
function partyDemo(kind) {
  const ref = PARTY_DEMO.sessionModelRef;
  if (kind === 'manual') party.open(PARTY_DEMO.gate(3), { demo: true, sessionModelRef: ref });
  else if (kind === 'auto') party.formation(PARTY_DEMO.autoParty(), { roster: PARTY_DEMO.roster(), sessionModelRef: ref, objective: t('party.demo.objective'), isolation: 'worktree', hold: params.has('hold') });
  else if (kind === 'report') {
    transcript.addUser(t('party.demo.objective'), { power: 0, mult: 1, lines: 1 });
    const v = transcript.startAssistant('RAID · demo');
    const T = newTurn({ view: v, live: true });
    for (const ev of PARTY_DEMO.raidEvents()) {
      viewEvent(v, ev);
      if (ev.type === 'workflow.start') (ev.workflow.phases || []).forEach((p) => (p.members || []).forEach((m) => (T.members[m.id] = m.label)));
      if (ev.type.startsWith('orch.') && ev.type !== 'orch.party.request') orchEvent(T, ev);
    }
    v.root.querySelectorAll('.wf').forEach((c) => (c.dataset.demo = '1'));
    v.finish({ time: 184.2, ttft: 2.1, tokIn: 48210, tokOut: 12940, cacheRate: null, tools: 37, rank: 'A', dopa: 0 });
    transcript.scroll(true);
  } else party.open(PARTY_DEMO.gate(2), { demo: true, sessionModelRef: ref });
}
// dev: ?attachdemo attaches a sample text file and a generated screenshot
if (params.has('attachdemo')) {
  const c = document.createElement('canvas');
  c.width = 640;
  c.height = 400;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 640, 400);
  grad.addColorStop(0, '#ff4fa3');
  grad.addColorStop(1, '#4fd8ff');
  g.fillStyle = grad;
  g.fillRect(0, 0, 640, 400);
  g.fillStyle = '#0e0a1c';
  g.font = 'bold 64px sans-serif';
  g.fillText('SCREENSHOT', 90, 220);
  c.toBlob((blob) => {
    const notes = ['# notes', 'fix the TODO in server/agent.js', ''].join('\n');
    attachments.addFiles([new File([notes], 'notes.md', { type: 'text/markdown' }), new File([blob], 'screen.png', { type: 'image/png' })]);
  }, 'image/png');
}
// dev previews: ?celebrate=1..5 fires a celebration, ?tier=0..6 sets the heat colour
if (params.has('tier')) {
  composer.mult = TIERS[Math.max(0, Math.min(TIERS.length - 1, Number(params.get('tier')) || 0))].mult;
  composer.lastKey = performance.now() + 1e9; // keep the chain from draining while previewing
  composer.render();
}
if (params.has('finale')) setTimeout(() => payoutFinale(12345, Math.max(1, Math.min(3, Number(params.get('finale')) || 3)), 'S', null, true), 500);
if (params.has('celebrate')) {
  const lv = Number(params.get('celebrate')) || 3;
  setTimeout(() => celebrate(lv, ['', 'NICE', 'GREAT', 'JACKPOT!', 'MEGA WIN!!', 'HYPERFOCUS'][Math.min(5, lv)], { sub: `LEVEL ${lv} PREVIEW`, color: TIERS[Math.min(5, lv)].color, rainbow: lv >= 5 }), 400);
}
