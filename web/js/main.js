import { toVar } from './theme.js';
import { Sfx } from './audio.js';
import { FX } from './fx.js';
import { Economy, UPGRADES, CARD_LEVELS, cardLevel, streakMult, streakFloor, upgradeLine, showValue, holdDelay } from './economy.js';
import { Composer } from './composer.js';
import { Arena } from './arena.js';
import { Transcript, flushText } from './transcript.js';
import { api, readSSE } from './api.js';
import { SessionHub, SessionBar, Switcher, STATES, isRunning } from './sessions.js';
import { OptionsMenu } from './settings.js';
import { NewSessionDialog, ModelMenu } from './newsession.js';
import { GmUi, kidsLine, heldLine } from './gm.js';
import { CrewMenu, crewLine } from './crew.js';
import { Grimoire } from './grimoire.js';
import { Guild } from './guild.js';
import { UsagePanel, windowName as usageWindow, fmtWhen as usageWhen } from './usage.js';
import { PermissionMenu, permOf } from './permission.js';
import { replayTurn } from './replay.js';
import { Attachments, thumbnail } from './attachments.js';
import { Voice } from './voice.js';
import { C, TIERS, fmt, fmtBig, fmtMult, estimateTokens, rarityOf, argsLabel, registerCard } from './theme.js';
import { EquipStore, EquipMenu, paintEquipChip } from './equipments.js';
import { t, applyStatic } from './i18n.js';
import { PartySelect, PARTY_DEMO, rankUp } from './party.js';
import { showPopover, hidePopover, closeOnOutside, openPopover } from './popover.js';
import { OrchMenu, WorkerLog, orchChip, orchLevel, orchPatch, levelInfo, SWARM, authOf, typeInfo, typeLabel } from './orch.js';
import { RANK_COLORS } from './radar.js';
import { startIconizer, plain, equipGlyph, skillGlyph, isKrakenEquip, ic } from './icons.js';
import { Kujira } from './kujira.js';
import { Mobile } from './mobile.js';
import { DiffView } from './diffview.js';
import { startMarquee } from './marquee.js';
import { Heat } from './heat.js';
import { setLook, lookStage, stagesOff } from './look.js';
import { scoreOf, restoreAt, MAX_COLOR, GOALS, goalThreshold, gainOf } from './battle-core.js';
import { rankOf, costOf, GROUPS } from './progress-core.js';
import { startPushPresence, onNotificationOpen } from './push.js';
import { CutIn } from './cutin.js';
import { refusalText } from './relics.js';
import { SwarmBoard, swarmRecoveryCard } from './swarm.js';
import { onLogClick as onSavePointClick } from './savepoint.js';
import { lightbox } from './media.js';
import { Studio } from './studio.js';
import { castFor } from './faces.js';
import { Hazard } from './hazard.js';
import { CrossBoss } from './xboss.js';
import { RulesReview } from './rules-review.js';
import { SkillSmithUI } from './skill-smith.js';
import { Casino } from './casino.js';
import { SlashMenu } from './slash.js';
import { SetupGuide } from './setup.js';
import { GmCards } from './gm-cards.js';
import { GM_BOSS, isGmTool, gmToolName } from './gm-tool-names.js';
import { GmTodo, waitCount } from './gm-todo.js';
import { RestartUi } from './restart.js';
import { updateUi } from './update.js';
import { Splitter } from './split.js';

// no emoji on screen: every one the UI writes is drawn as one of our pixel icons (icons.js)
startIconizer(document.body);

// fill the static markup (index.html data-i18n*) before anything reads or replaces it
applyStatic();

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const appEl = document.getElementById('app');

const sfx = new Sfx();
const fx = new FX($('fx'));
const econ = new Economy();
const transcript = new Transcript($('transcript'));
// an answer from a choice card in the LOG (web/js/question.js) → the session it belongs to (server/questions.js)
transcript.onQuestion = (sid, body) => api('POST', `/api/sessions/${sid}/question`, body);
// orchestrator mode: PARTY SELECT, the worker log drawer, and the global orchestrator config
let orchConfig = { authority: 2, formationAnimation: true };
let charList = []; // GET /api/characters → characters (faces in PARTY SELECT)
const party = new PartySelect($('party'), {
  sfx,
  fx,
  toast: (msg) => toast(msg, C.lemon),
  onGuild: () => guild.open('heroes'),
  faceOf: (ref) => charList.find((c) => c.id === castFor(settings.cast, settings.mascot, ref)) || null,
  equipInfo: () => ({ list: equipStore.list, max: equipStore.max, session: (hub.get(focusId) || {}).equipments || [] }),
  onStarted: ({ tasks }) => {
    quest('⚔', `RAID START · ${tasks} tasks`, C.lemon);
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
  sfx,
  toast: (msg, color) => toast(msg, color || C.lemon),
  getSession: () => hub.get(focusId),
  openSession: (id) => focusSession(id),
  getMascot: () => settings.mascot || 'kujira',
  setMascot: (id) => setMascot(id),
  getCast: () => settings.cast || {},
  setCast: (key, id) => setCast(key, id),
  onChanged: (kind, value) => {
    if (kind === 'config' && value && typeof value === 'object') orchConfig = { ...orchConfig, ...value };
    if (kind === 'characters' && value && Array.isArray(value.characters)) charList = value.characters;
  },
});
const workerLog = new WorkerLog($('worker-log'), {
  sfx,
  viewEvent: (v, ev) => viewEvent(v, ev),
  createView: (body, label) => {
    const tr = new Transcript(body);
    tr.sid = focusId; // a worker's pictures come from the same session's folders
    return tr.startAssistant(label);
  },
});

const params = new URLSearchParams(location.search);
// dev: ?replay plays web/dev/replay.json; ?raid=demo plays a recorded orchestrator RAID (party arena)
const RAID_DEMO = params.get('raid');
const REPLAY = params.has('replay') || params.has('raid');
const REPLAY_URL = RAID_DEMO ? '/dev/raid-replay.json' : '/dev/replay.json';
econ.replay = REPLAY; // a replay's Cr stay on this page (nothing is sent to the server)
let busy = false;
let focusId = null; // the session on screen
const drafts = new Map(); // session id → its draft in the input: { text, items } (see stashDraft)
let streamCtl = null; // its live stream
let abortCtl = null;
let model = 'mock-agent';
let serverVision = true;
let turn = null;

// ── settings ──────────────────────────────────────────────────────────
const SETTINGS_KEY = 'adhd-herness:settings:v1'; // old app name kept on purpose: saved progress and settings carry over
const FX_LEVELS = [
  { label: 'FX: FULL', density: 1 },
  { label: 'FX: LITE', density: 0.35 },
  { label: 'FX: CALM', density: 0 },
];
// colorFix: OPTIONS → VISUAL's COLOR ('auto' or a stage 0 … 6), colorOff: the stages the screen does not show (1 … 6,
// look.js; set below, so that an older saved rainbowMax: false still counts)
let settings = { volume: 0.7, muted: false, fx: 0, music: true, typingSound: true, shake: true, lowFlash: false, kujira: true, mascot: 'kujira', cast: {}, autoArena: false, alertToast: true, alertSound: true, crossCard: true, alertOS: false, titleBadge: true, voiceLang: 'auto', colorFix: 'auto' };
try {
  settings = { ...settings, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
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

// ── HUD ───────────────────────────────────────────────────────────────
const hud = { shown: econ.dopa, val: $('dopa-val'), box: $('dopa'), copies: [...document.querySelectorAll('.m-cr-val')] };
// the Cr counter in view: the HUD's, else on a phone its copy on the LOG bar or the STATUS page (the HUD is on the
// MENU page there). The coins fly to it, and it bumps on a gain
const hudBoxes = [hud.box, $('m-cr'), $('cr-row')].filter(Boolean);
const hudInView = () =>
  hudBoxes.find((b) => {
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight;
  }) || hud.box;
// where the coins land: the ◆ of that counter (on a computer it is at the HUD's left end; the phone's STATUS row has
// "Cr" on its left and ◆ with the number on its right), else the counter's left end
const hudTarget = () => {
  const box = hudInView();
  const gem = box.querySelector('.gem');
  const g = gem ? gem.getBoundingClientRect() : null;
  if (g && g.width > 0 && g.height > 0) return { x: g.left + g.width / 2, y: g.top + g.height / 2 };
  const r = box.getBoundingClientRect();
  return { x: r.left + Math.min(22, r.width / 2), y: r.top + r.height / 2 };
};
const arenaCenter = () => {
  const r = $('arena').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

function flyCoins(n, from, color = C.lemon) {
  const to = hudTarget();
  for (let i = 0; i < n; i++) {
    fx.coin(from.x + (Math.random() - 0.5) * 60, from.y + (Math.random() - 0.5) * 40, to.x, to.y, { color, delay: i * 0.04, onArrive: () => sfx.coin() });
  }
}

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
  hudInView().animate([{ transform: 'scale(1.08)' }, { transform: 'scale(1)' }], { duration: 160, easing: 'ease-out' });
  refreshShopBadge();
});

econ.on('levelup', (lv) => {
  const t = hudTarget();
  cutin.show('win', { stage: Number(root.dataset.tier || 0), text: `LV ${lv}` });
  celebrate(lv % 5 === 0 ? 4 : 3, 'LEVEL UP!', { sub: `LV ${lv}`, color: C.mint, x: t.x + 120, y: t.y + 40, kind: 'level' });
  refreshShopBadge();
});

// ── celebrations ───────────────────────────────────────────────────────
// One entry point for every "stage up" moment: slot-style sound (5 tiers), a BIG WIN banner,
// full-screen sunburst / flash / confetti / coin shower, and a screen shake.
// A smaller moment never stomps on a bigger one that is still playing.
let appShake = 0;
let lastCelebration = { at: -1e9, level: 0 };
let finaleUntil = 0;

// Each kind of moment has its own visual vocabulary; combo/chain tiers get a fixed,
// escalating look per tier (so "spiral" comes to mean GREAT), other kinds rotate without
// repeating back to back. Level 4+ adds the slot-cabinet marquee, level 5 adds fireworks.
const STYLE_SETS = {
  combo: [['starfall'], ['spiral'], ['sunburst', 'lightning'], ['fireworks', 'marquee'], ['sunburst', 'spiral', 'starfall', 'marquee'], ['fireworks', 'spiral', 'lightning', 'marquee', 'starfall']],
  chain: [['ripple'], ['ripple', 'spiral'], ['ripple', 'lightning'], ['ripple', 'sunburst', 'marquee'], ['ripple', 'spiral', 'starfall', 'marquee'], ['ripple', 'fireworks', 'lightning', 'marquee']],
  level: [['spiral', 'starfall'], ['spiral', 'fireworks'], ['starfall', 'sunburst']],
  money: [['fountain', 'sunburst'], ['fountain', 'marquee'], ['fountain', 'fireworks']],
  raid: [['lightning', 'sunburst'], ['lightning', 'fireworks'], ['ripple', 'lightning']],
  card: [['sunburst'], ['spiral', 'starfall'], ['ripple', 'sunburst']],
  rank: [['fireworks', 'starfall'], ['fireworks', 'marquee']],
  special: [['lightning'], ['sunburst', 'lightning'], ['fireworks', 'lightning']],
  think: [['spiral'], ['starfall', 'spiral'], ['ripple', 'starfall']],
};
const ENTRANCE = { combo: 'slam', chain: 'spin', level: 'letters', money: 'drop', raid: 'slam', card: 'spin', rank: 'letters', special: 'slam', finale: 'letters', think: 'spin' };
const lastStyle = {};
function pickStyles(kind, level, tier) {
  const sets = STYLE_SETS[kind] || STYLE_SETS.level;
  let set;
  if ((kind === 'combo' || kind === 'chain') && tier) set = sets[Math.min(sets.length - 1, tier - 1)];
  else {
    let i = Math.floor(Math.random() * sets.length);
    if (sets.length > 1 && i === lastStyle[kind]) i = (i + 1) % sets.length;
    lastStyle[kind] = i;
    set = sets[i];
  }
  const out = [...set];
  if (level >= 4 && !out.includes('marquee')) out.push('marquee');
  if (level >= 5 && !out.includes('fireworks')) out.push('fireworks');
  return out;
}

// ── celebrations ───────────────────────────────────────────────────────
// One entry point for every "stage up" moment: a kind-specific sound cue (5 tiers), a BIG WIN
// banner with a kind-specific entrance, full-screen styles, and a screen shake.
// A smaller moment never stomps on a bigger one that is still playing, and nothing interrupts
// the payout finale.
function celebrate(level, title, { color = C.lemon, rainbow = false, sub = '', x, y, kind = '', tier, entrance } = {}) {
  if (catchingUp) return; // what happened while the connection was lost is replayed without banners
  level = Math.max(1, Math.min(5, Math.round(level)));
  const now = performance.now();
  const stillPlaying = now - lastCelebration.at < 450 + lastCelebration.level * 280;
  if (now < finaleUntil || (stillPlaying && level < lastCelebration.level)) {
    if (x != null) fx.burst(x, y, { count: 20 * level, colors: [color, '#fff'], speed: 420, life: 0.7 });
    return;
  }
  lastCelebration = { at: now, level };
  sfx.celebrate(level, kind, { tier });
  showBanner(title, { level, color, rainbow, sub, kind, entrance: entrance || ENTRANCE[kind] || 'slam' });
  if (settings.fx === 2) return; // CALM: sound + banner only
  fx.celebrate({ x: x ?? window.innerWidth / 2, y: y ?? window.innerHeight * 0.32, level, color, rainbow, styles: pickStyles(kind, level, tier) });
  appShake = Math.max(appShake, [0, 3, 6, 10, 14, 20][level]);
}

const BANNER_IN = {
  slam: [
    { opacity: 0, transform: 'translate(-50%, -10px) scale(3.2) rotate(-12deg)', filter: 'blur(8px)' },
    { opacity: 1, transform: 'translate(-50%, 0) scale(0.9) rotate(-3deg)', filter: 'blur(0px)' },
  ],
  drop: [
    { opacity: 0, transform: 'translate(-50%, -280px) scale(1) rotate(-3deg)' },
    { opacity: 1, transform: 'translate(-50%, 16px) scale(1.06, 0.88) rotate(-3deg)' },
  ],
  spin: [
    { opacity: 0, transform: 'translate(-50%, 0) perspective(700px) rotateY(-540deg) scale(0.4) rotate(-3deg)' },
    { opacity: 1, transform: 'translate(-50%, 0) perspective(700px) rotateY(12deg) scale(1.08) rotate(-3deg)' },
  ],
  letters: [
    { opacity: 1, transform: 'translate(-50%, 0) scale(1) rotate(-2deg)' },
    { opacity: 1, transform: 'translate(-50%, 0) scale(1) rotate(-3deg)' },
  ],
};

function showBanner(title, { level = 2, color = C.pink, rainbow = false, sub = '', kind = '', entrance = 'slam', hold } = {}) {
  const el = $('banner');
  const titleEl = el.querySelector('.b-title');
  el.getAnimations({ subtree: true }).forEach((a) => a.cancel());
  el.className = `banner lv-${level}${rainbow ? ' rainbow' : ''}${kind ? ` k-${kind}` : ''}${entrance === 'letters' ? ' letters' : ''}`;
  el.style.setProperty('--c', toVar(color));
  titleEl.textContent = '';
  if (entrance === 'letters') {
    Array.from(title).forEach((ch, i) => {
      const sp = document.createElement('span');
      sp.textContent = ch === ' ' ? ' ' : ch;
      titleEl.appendChild(sp);
      sp.animate(
        [{ transform: 'translateY(-80px) scale(0)', opacity: 0 }, { transform: 'translateY(10px) scale(1.4)', opacity: 1, offset: 0.6 }, { transform: 'translateY(0) scale(1)', opacity: 1 }],
        { duration: 440, delay: i * 45, easing: 'cubic-bezier(.2,1.4,.4,1)', fill: 'backwards' },
      );
    });
  } else titleEl.textContent = title;
  el.querySelector('.b-sub').textContent = sub;
  hold = hold ?? 650 + level * 330;
  const total = hold + 650;
  let [from, land] = BANNER_IN[entrance] || BANNER_IN.slam;
  // phones: no filter in the motion either (Safari renders a filtered layer at low resolution: blurry words)
  const phone = root.classList.contains('is-mobile');
  const noBlur = (k) => {
    if (!phone) return k;
    const { filter, ...rest } = k; // eslint-disable-line no-unused-vars
    return rest;
  };
  [from, land] = [noBlur(from), noBlur(land)];
  el.animate(
    [
      from,
      { ...land, offset: 140 / total },
      { opacity: 1, transform: 'translate(-50%, 0) scale(1) rotate(-3deg)', offset: 260 / total },
      { opacity: 1, transform: 'translate(-50%, 0) scale(1) rotate(-3deg)', offset: Math.min(0.97, (260 + hold) / total) },
      noBlur({ opacity: 0, transform: 'translate(-50%, -34px) scale(1.35) rotate(-3deg)', filter: 'blur(5px)' }),
    ],
    { duration: total, easing: 'cubic-bezier(.2,1,.3,1)' },
  );
  if (level >= 4) titleEl.animate([{ transform: 'translate(-4px, 1px)' }, { transform: 'translate(4px, -1px)' }], { duration: 55, iterations: Math.round(hold / 55), direction: 'alternate' });
}

// The turn's payout climax, slot-machine style: the cabinet marquee chases, "TOTAL WIN" drops
// in and the counter rolls up under a siren and riser, then the tier name lands with a huge hit,
// fireworks, a coin fountain and a long fanfare over a victory beat.
function payoutFinale(total, tier, rank) {
  const NAMES = ['', 'BIG WIN!', 'MEGA WIN!!', 'GRAND JACKPOT!!!'];
  const COLORS = ['', '#ffd23f', '#ff3b5c', '#ffd23f'];
  const hit = sfx.jackpotFinale(tier);
  const now = performance.now();
  finaleUntil = now + (hit + 2.4) * 1000;
  lastCelebration = { at: now + hit * 1000, level: 6 };
  const calm = settings.fx === 2;
  if (!calm) {
    fx.marqueeFor(hit + 2.8, tier >= 3 ? [C.pink, C.lemon, C.cyan, C.mint, C.grape] : null);
    fx.celebrate({ level: 2, styles: ['starfall'], color: '#ffd23f' });
    appShake = Math.max(appShake, 4);
  }
  showBanner('TOTAL WIN', { level: 3, kind: 'money', color: '#ffd23f', sub: '0 ◆', entrance: 'drop', hold: hit * 1000 - 200 });
  const subEl = $('banner').querySelector('.b-sub');
  const start = performance.now();
  const roll = () => {
    const k = Math.min(1, (performance.now() - start) / (hit * 1000));
    subEl.textContent = `${fmt(total * k * k)} ◆`;
    if (k < 1) requestAnimationFrame(roll);
  };
  requestAnimationFrame(roll);
  setTimeout(() => {
    showBanner(NAMES[tier], { level: 3 + tier, kind: 'finale', rainbow: tier >= 3, color: COLORS[tier], sub: `+${fmt(total)} ◆${rank ? `  ·  RANK ${rank}` : ''}`, entrance: 'letters', hold: 2200 + tier * 400 });
    if (calm) return;
    const styles = ['fireworks', 'fountain', 'sunburst'];
    if (tier >= 2) styles.push('starfall', 'ripple');
    if (tier >= 3) styles.push('lightning', 'spiral');
    fx.celebrate({ level: 5, color: COLORS[tier], rainbow: tier >= 3, styles });
    appShake = Math.max(appShake, 14 + tier * 4);
  }, hit * 1000);
}

// The HUD (Cr, LV, the XP bar) is written only when a value changes: writing the same text again still makes the
// browser lay the page out again.
const hudEls = { lv: $('lv'), fill: $('xp-fill'), xp: $('xp-text') };
const hudLast = { cr: NaN, lv: NaN, into: NaN, need: NaN };
function hudFrame(dt) {
  const target = econ.dopa;
  if (hud.shown < target) hud.shown = Math.min(target, hud.shown + Math.max(1, (target - hud.shown) * Math.min(1, dt * 6)));
  else hud.shown = target;
  const cr = Math.floor(hud.shown);
  if (cr !== hudLast.cr) {
    // below 0 (a debt from the idle ARENA's games, casino.js): the number with its minus, and DEBT next to it
    if ((cr < 0) !== (hudLast.cr < 0)) document.body.classList.toggle('in-debt', cr < 0);
    hudLast.cr = cr;
    hud.val.textContent = fmtBig(cr);
    for (const el of hud.copies) el.textContent = fmtBig(cr); // a phone's copies (index.html .m-cr-val)
  }
  if (econ.level !== hudLast.lv) {
    hudLast.lv = econ.level;
    hudEls.lv.textContent = `LV ${econ.level}`;
  }
  const need = econ.xpFor(econ.level);
  const into = Math.max(0, econ.xpInto);
  if (into !== hudLast.into || need !== hudLast.need) {
    hudLast.into = into;
    hudLast.need = need;
    hudEls.fill.style.transform = `scaleX(${Math.min(1, into / need)})`;
    hudEls.xp.textContent = `${fmtBig(into)} / ${fmtBig(need)} XP`;
  }
}

// ── quest log ─────────────────────────────────────────────────────────
// Every line is kept (up to QUEST_KEEP; past that the oldest go). The page shows the newest QUEST_SHOW; scrolling
// up to the top puts older lines back, QUEST_SHOW at a time. It follows the newest line unless you scrolled up
// yourself (then new lines are added below without moving what you read).
const questEl = $('quest');
const QUEST_SHOW = 120;
const QUEST_KEEP = 2000;
// A phone shows only the newest lines that fit: the list sits at the bottom of its box and does not scroll
// (style.css), and only the newest QUEST_PHONE lines are on the page (more than any phone's box holds). Nothing
// there reads the list's height or moves its scroll
const QUEST_PHONE = 40;
const questPhone = () => document.documentElement.classList.contains('is-mobile');
const questLines = []; // every kept <li>, oldest first
let questFrom = 0; // index in questLines of the first line on the page
let questFollow = true;
let questAuto = -1; // the scrollTop we set ourselves
let questLast = 0;
// following: the QUEST LOG goes to its newest line once a frame (going there after every line laid the page out each
// time), and only while it is on screen (a phone's STATUS page); off screen it goes there when it shows again
let questScrollQueued = false;
let questOnScreen = true;
let questScrollLater = false;
if (typeof IntersectionObserver === 'function') {
  new IntersectionObserver((list) => {
    questOnScreen = list[list.length - 1].isIntersecting;
    if (questOnScreen && questScrollLater) {
      questScrollLater = false;
      questToBottom();
    }
  }).observe(questEl);
}
function questToBottom() {
  if (questPhone()) return;
  if (!questOnScreen) {
    questScrollLater = true;
    return;
  }
  if (questScrollQueued) return;
  questScrollQueued = true;
  requestAnimationFrame(() => {
    questScrollQueued = false;
    if (questFollow) questSetTop(questEl.scrollHeight);
  });
}
function questSetTop(v) {
  questEl.scrollTop = v;
  questAuto = questEl.scrollTop;
  questLast = questAuto;
}
function questOlder() {
  if (!questFrom) return;
  const from = Math.max(0, questFrom - QUEST_SHOW);
  const anchor = questEl.firstChild;
  const y0 = anchor ? anchor.getBoundingClientRect().top : 0;
  const frag = document.createDocumentFragment();
  for (let i = from; i < questFrom; i++) frag.appendChild(questLines[i]);
  questEl.insertBefore(frag, anchor);
  questFrom = from;
  if (anchor) questSetTop(questEl.scrollTop + anchor.getBoundingClientRect().top - y0);
}
questEl.addEventListener('scroll', () => {
  // our own move to the newest line comes this frame (questToBottom): a line taken off the top has moved the scroll
  // meanwhile (the browser keeps what was on screen in place), which is not you scrolling up
  if (questScrollQueued) return;
  const top = questEl.scrollTop;
  if (questAuto >= 0 && Math.abs(top - questAuto) <= 1) {
    questLast = top;
    return;
  }
  questAuto = -1;
  const gap = questEl.scrollHeight - top - questEl.clientHeight;
  const up = top < questLast - 1;
  questLast = top;
  questFollow = up ? gap < 4 : gap < 30;
  if (top < 60) questOlder();
}, { passive: true });
function quest(icon, text, color = C.ink) {
  const li = document.createElement('li');
  const d = new Date();
  li.innerHTML = `<span class="qi"></span><span class="qt"></span><span class="qtime">${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}</span>`;
  li.querySelector('.qi').textContent = icon;
  li.querySelector('.qi').style.color = toVar(color);
  li.querySelector('.qt').textContent = text;
  // off screen: no slide in (its animation would have the browser make frames for a line no one sees)
  if (!questOnScreen) li.classList.add('quiet');
  questLines.push(li);
  questEl.appendChild(li);
  if (questLines.length > QUEST_KEEP) {
    const drop = questLines.splice(0, questLines.length - QUEST_KEEP);
    drop.forEach((n) => n.remove());
    questFrom = Math.max(0, questFrom - drop.length);
  }
  const phone = questPhone();
  if (questFollow || phone) {
    // following: only the newest QUEST_SHOW stay on the page (the rest are kept for scrolling up); a phone: the
    // newest QUEST_PHONE
    const extra = questLines.length - questFrom - (phone ? QUEST_PHONE : QUEST_SHOW);
    for (let i = 0; i < extra; i++) questLines[questFrom + i].remove();
    if (extra > 0) questFrom += extra;
    questToBottom();
  }
  return li;
}

// ── arena / composer ──────────────────────────────────────────────────
const phaseEl = $('phase');
let casino = null; // the idle arena's TAP / DOUBLE UP / HOLD'EM (made right after the arena)
const arena = new Arena($('arena'), {
  onCelebrate: (level, title, opts) => celebrate(level, title, opts),
  onPartyClick: () => party.reopen(),
  sfx,
  econ,
  // a tap paid (arena.tapStrike): stage = the TAP RUSH step, so a longer rush throws more coins at the counter
  onReward: (amount, x, y, crit, stage = 0) => {
    battleInput.tap(crit);
    econ.add(amount, 'click');
    flyCoins(Math.min(14, (crit ? 5 : 1) + stage * 2), { x, y });
  },
  onLoot: ({ amount, x, y, count, color }) => {
    battleInput.loot();
    const r = $('arena').getBoundingClientRect();
    econ.add(amount, 'loot');
    flyCoins(Math.min(14, count), { x: r.left + x, y: r.top + y }, color);
  },
  onScene: (name, info) => {
    phaseEl.textContent = info.label;
    phaseEl.style.setProperty('--c', toVar(info.color));
    phaseEl.animate([{ transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 220, easing: 'cubic-bezier(.2,1.6,.4,1)' });
    if (casino) casino.sync();
  },
});
// while no AI works, the arena has three modes: TAP (as above), DOUBLE UP and HOLD'EM (casino.js, server/casino.js).
// Typing in the input, or a turn starting, puts it back to TAP
casino = new Casino({
  wrap: $('arena').closest('.arena-wrap'),
  econ,
  sfx,
  // the mode buttons show on the RESULT of a turn too: any of them leaves the RESULT for the IDLE arena (TAP) or a game
  isIdle: () => !REPLAY && !busy && (arena.scene === 'idle' || arena.scene === 'clear'),
  onPick: () => arena.scene === 'clear' && arena.setScene('idle'),
  onMode: (mode) => (arena.hintOver = mode === 'tap' ? null : { tap: `casino.hint.${mode}`, hold: null }),
  onTabs: (shown) => (arena.idleTop = shown ? 30 : 0),
  flyCoins: (n, from) => flyCoins(n, from),
  celebrate: (level, title, opts) => celebrate(level, title, opts),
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
  hasSprite: () => !!arena.dealerSprite(),
});
// a few words in a bubble over くじら next to the input (the dealer of the idle arena's games). Nothing when she is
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
const studio = new Studio($('studio'), {
  input: $('input'),
  toast: (m) => toast(m, C.orange),
  getMascot: () => settings.mascot || 'kujira',
  onMascot: (id) => setMascot(id),
  // a studio action finished: its pictures may be new, so load that character again wherever it shows
  onUpdated: (id) => {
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
    transcript.addUser(label, info, []);
    setBusy(true);
    mobile.turnStarted({ auto: !!settings.autoArena });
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
// a picture appeared in the LOG (media.js): くじら says "look!" and holds it up in a bubble for a moment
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
  const { url, name } = e.detail || {};
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'kj-bubble';
  b.title = `${name} · ${t('main.media.open')}`;
  const img = document.createElement('img');
  img.src = url;
  img.alt = name || '';
  const cap = document.createElement('span');
  cap.textContent = t('main.kujira.look');
  b.append(img, cap);
  b.addEventListener('click', () => lightbox(url, name));
  host.appendChild(b);
  setTimeout(() => b.classList.add('out'), 2700);
  setTimeout(() => b.remove(), 3100);
});
// the sound button: the icon, plus words where there is room for them (the phone menu)
function paintSound() {
  $('btn-sound').innerHTML = `${settings.muted ? '🔇' : '🔊'}<span class="snd-label"> ${t(settings.muted ? 'main.sound.off' : 'main.sound.on')}</span>`;
}
// phones: MENU ← LOG → STATUS swipe pages (mobile.js)
const mobile = new Mobile({
  onLayout: () => {
    arena.resize();
    paintInputHint(); // phone ↔ computer: the input's hint with or without the keys
    questToBottom(); // a computer's QUEST LOG scrolls again: to its newest line (a phone's does not scroll)
    setTimeout(() => {
      composerRest(); // a phone's composer rests; the computer's never (after this file has run)
      pushPrompt(); // the queued prompts' list may have another height now
    }, 0);
  },
});
// a computer: the splitter between the LOG and the right column, its width kept in this browser (web/js/split.js)
new Splitter(document.querySelector('#app > .grid'));
// the arena is not drawn while it is on another page; when the pages scroll it into view, the first frame draws it
if ($('m-pager')) $('m-pager').addEventListener('scroll', () => arena.checkSeen(), { passive: true });
// a file change's "± 差分" on a tool row (transcript.js): the DIFF panel in the side column's place, on a phone in
// the STATUS page's place (diffview.js). It closes for a BOSS (openEncounter) and for another session (focusSession)
const diffView = new DiffView({ mobile, arena });
transcript.onDiff = (x) => diffView.show({ sid: transcript.sid, ...x });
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
  const tag = stageTag(stage);
  const soft = !!by && by !== 'you' && by !== focusId;
  const who = soft ? sesName(by) : '';
  quest('✦', `COLOR UP · ${tag} · BATTLE ×${fmtMult(heat.battle)}${who ? ` · ${who}` : ''}`, C.lemon);
  if (document.hidden) return;
  sfx.colorUp(stage, { soft });
  const name = $('stage-name');
  name.classList.remove('stage-pop');
  void name.offsetWidth;
  name.classList.add('stage-pop');
  if (stage >= 4 && !soft) setTimeout(() => cutin.show('peak', { stage: Math.min(MAX_COLOR, stage), text: tag }), 380);
  if (calmFx()) {
    showBanner(tag, { level: soft ? 1 : 2, color: C.lemon, sub: `BATTLE ×${fmtMult(heat.battle)}${who ? ` · ${who}` : ''}`, kind: 'combo', entrance: 'slam' }); // CALM: sound + label
    return;
  }
  const shown = Math.min(MAX_COLOR, stage);
  const looks = lookStage(shown); // the colours of the bursts (OPTIONS → VISUAL: look.js); the words stay the stage's
  const level = soft ? 1 : shown >= 5 ? 3 : 2;
  fx.celebrate({ x: window.innerWidth / 2, y: window.innerHeight * 0.2, level, color: C.lemon, rainbow: looks >= 5, styles: pickStyles('combo', level, looks) });
  if (!soft) appShake = Math.max(appShake, [0, 3, 5, 7, 10, 14, 18][shown]);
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
  if (v.broke && v.broke.combo >= 2) quest('✗', `${sesName(v.broke.sid) || 'TURN'} · COMBO ${fmt(v.broke.combo)} → 0`, C.red);
  if (v.ended) {
    const e = v.ended;
    const sec = Math.round((e.ms || 0) / 1000);
    const time = `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
    const line = `PEAK ×${fmtMult(e.peak)} · COMBO ${fmt(e.maxCombo)} · ${fmt(e.turns)} TURNS · ${fmt(e.sessions)} SESSIONS · ${time}`;
    quest('⚑', `BATTLE END · ${line}`, C.cyan);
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
  const who = here ? '' : sesName(r.sid);
  const title = r.decision === 'deny' ? 'DODGE BONUS!' : 'BOSS DEFEAT BONUS!';
  const sub = `×${fmtMult(r.from.mult)} → ×${fmtMult(r.to.mult)} · COMBO ${fmt(r.from.combo)} → ${fmt(r.to.combo)} · ${t('main.bonus.waited', { n: r.waited || 0 })}`;
  quest('⚔', `${title.replace('!', '')} · ${who ? `${who} · ` : ''}×${fmtMult(r.from.mult)} → ×${fmtMult(r.to.mult)} · COMBO ${fmt(r.from.combo)} → ${fmt(r.to.combo)} · ${r.waited || 0}s${r.cr ? ` · +${fmtBig(r.cr)} ◆` : ''}`, C.lemon);
  // Boss Bounty (SHOP): the server paid Cr for the stages that came back; the coins fly to the counter
  if (r.cr > 0 && !document.hidden) setTimeout(() => flyCoins(Math.min(14, 3 + Math.floor(Math.log2(r.cr + 1))), here ? arenaCenter() : hudTarget(), C.lemon), 600);
  if (document.hidden || calmFx()) {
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
    if (stages >= 4) cutin.show('peak', { stage: Math.min(MAX_COLOR, r.to.stage), text: title });
    if (!stages) return celebrate(level, title, { sub, color: C.lemon, kind: 'combo' });
    // colour stages came back: the band of that stage's palette carries the title (one label on the screen, not a
    // banner on top of the band), with the celebration's sound and sparks
    lastCelebration = { at: performance.now(), level };
    sfx.celebrate(level, 'combo', {});
    const looks = lookStage(Math.min(MAX_COLOR, r.to.stage)); // as the stage looks (look.js)
    fx.celebrate({ x: window.innerWidth / 2, y: window.innerHeight * 0.32, level, color: C.lemon, rainbow: looks >= 5, styles: pickStyles('combo', level, looks) });
    appShake = Math.max(appShake, [0, 3, 6, 10, 14, 20][level]);
    paintWash(Math.min(MAX_COLOR, r.to.stage), title, `${stageTag(r.to.stage)} · ×${fmtMult(r.from.mult)} → ×${fmtMult(r.to.mult)} · ${t('main.bonus.waited', { n: r.waited || 0 })}`, { long: true });
  }, (delay + dur) * 1000);
}

// ── GOALS (web/js/battle-core.js GOALS; the server judges them and pays the reward: server/progress.js) ──
// A step reached: a QUEST line, a band (bigger for higher steps; くじら from step 5), the reward's coins. Reached
// while this page was hidden or closed: only a QUEST line ("while away"), the next time it is shown.
const GOALS_SEEN_KEY = 'crunch:goals-seen';
const goalName = (id) => t(`main.goal.name.${id}`);
function durText(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  if (sec < 60) return t('main.goal.dur.s', { n: sec });
  if (sec < 3600) return t('main.goal.dur.m', { n: Math.floor(sec / 60) });
  return t('main.goal.dur.h', { n: Number((sec / 3600).toFixed(sec % 3600 ? 1 : 0)) });
}
function goalValue(id, v) {
  switch (id) {
    case 'battle':
      return `×${fmtMult(v)}`;
    case 'combo':
      return `${fmtBig(v)} COMBO`;
    case 'parallel':
      return t('main.goal.unit.sessions', { n: fmt(v) });
    case 'rainbow':
    case 'marathon':
      return durText(v);
    case 'turns':
      return t('main.goal.unit.turns', { n: fmt(v) });
    case 'over':
      return `RAINBOW MAX +${fmt(v)}`;
    case 'bonus':
      return t('main.goal.unit.stages', { n: fmt(v) });
    case 'doubleUp':
      return t('main.goal.unit.wins', { n: fmt(v) });
    default:
      return fmtBig(v);
  }
}
function goalsSeen() {
  try {
    const v = JSON.parse(localStorage.getItem(GOALS_SEEN_KEY) || 'null');
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}
function markGoalsSeen(map) {
  try {
    localStorage.setItem(GOALS_SEEN_KEY, JSON.stringify(map));
  } catch {
    /* this page only */
  }
}
function onGoal(g) {
  const seen = goalsSeen() || {};
  seen[g.id] = Math.max(Number(seen[g.id]) || 0, g.step);
  markGoalsSeen(seen);
  const text = `${goalName(g.id)} ${goalValue(g.id, g.threshold)} · STEP ${g.step}${g.reward ? ` · +${fmtBig(g.reward)} ◆` : ''}`;
  if (document.hidden) {
    quest('🏆', `GOAL (${t('main.goal.away')}) · ${text}`, C.lemon);
    return;
  }
  quest('🏆', `GOAL · ${text}`, C.lemon);
  const level = g.step >= 5 ? 4 : g.step >= 3 ? 3 : 2;
  celebrate(level, `GOAL · ${goalName(g.id)}`, { sub: `${goalValue(g.id, g.threshold)} · STEP ${g.step}${g.reward ? ` · +${fmtBig(g.reward)} ◆` : ''}`, color: C.lemon, kind: 'rank' });
  if (g.step >= 5) cutin.show('win', { stage: Number(root.dataset.tier || 0), text: 'GOAL' });
  if (g.reward > 0) setTimeout(() => flyCoins(Math.min(14, 3 + Math.floor(Math.log2(g.reward + 1))), arenaCenter(), C.lemon), 500);
  if (!$('records').hidden) renderRecords();
}
// steps the server reached while this page was not there to hear it: one QUEST line each
function goalsAway() {
  const seen = goalsSeen();
  const now = econ.goals;
  if (!seen) {
    markGoalsSeen({ ...now }); // the first time on this device: what is there already is not news
    return;
  }
  let changed = false;
  for (const [id, step] of Object.entries(now)) {
    for (let s = (Number(seen[id]) || 0) + 1; s <= step; s++) {
      quest('🏆', `GOAL (${t('main.goal.away')}) · ${goalName(id)} ${goalValue(id, goalThreshold(id, s))} · STEP ${s}`, C.lemon);
      changed = true;
    }
    if (step > (Number(seen[id]) || 0)) seen[id] = step;
  }
  if (changed) markGoalsSeen(seen);
}
// NEXT GOAL: the battle is past 90% of the next step of BATTLE or COMBO: one QUEST line (once per step)
const goalNudged = new Set();
function goalNudge(v) {
  if (!v || v.state !== 'live') return;
  for (const [id, value] of [['battle', v.mult], ['combo', v.combo]]) {
    const step = (Number(econ.goals[id]) || 0) + 1;
    const target = goalThreshold(id, step);
    const key = `${id}:${step}`;
    if (!(target > 0) || value < target * 0.9 || value >= target || goalNudged.has(key)) continue;
    goalNudged.add(key);
    const left = id === 'battle' ? `×${fmtMult(target - value)}` : fmt(target - value);
    quest('🏆', t('main.goal.next', { name: goalName(id), target: goalValue(id, target), left }), C.dim);
  }
}

// RECORDS → GOALS: each goal's stars (its first steps), STEP past them, a bar to the next step, and the best of every
// battle
let goalsKey = '';
function renderGoals() {
  const el = $('rec-goals');
  if (!el) return;
  const steps = econ.goals;
  const rec = econ.records;
  const key = JSON.stringify([steps, rec]);
  if (key === goalsKey && el.childElementCount) return;
  goalsKey = key;
  el.textContent = '';
  for (const g of GOALS) {
    const step = Number(steps[g.id]) || 0;
    const best = Number(rec[g.id]) || 0;
    const prev = step ? goalThreshold(g.id, step) : 0;
    const next = goalThreshold(g.id, step + 1);
    // a goal whose steps grow ten times or more (BATTLE) fills its bar on a log scale
    const logScale = prev > 0 && next / prev >= 5;
    const frac = Math.max(0, Math.min(1, logScale ? Math.log(Math.max(best, prev) / prev) / Math.log(next / prev) : (best - prev) / Math.max(1e-9, next - prev)));
    const shown = Math.min(step, g.table.length);
    const row = document.createElement('div');
    row.className = `goal-row${step ? ' got' : ''}`;
    row.innerHTML = `<div class="goal-top"><b class="goal-name"></b><span class="goal-stars">${'★'.repeat(shown)}<span>${'☆'.repeat(g.table.length - shown)}</span>${step > g.table.length ? ` +${step - g.table.length}` : ''}</span></div><div class="goal-bar"><i style="transform:scaleX(${frac.toFixed(3)})"></i></div><small class="goal-meta"></small>`;
    row.querySelector('.goal-name').textContent = goalName(g.id);
    row.querySelector('.goal-meta').textContent = `${t('main.goal.best', { v: best ? goalValue(g.id, best) : '—' })} · ${t('main.goal.nextTo', { v: goalValue(g.id, next) })}`;
    el.appendChild(row);
  }
}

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
  hasAttachments: () => attachments.count > 0,
  canSend: () => checkSendable(),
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
    celebrate(level, label, { sub, color, rainbow: rainbow && lookStage(level) >= 5, x, y: y - 40, kind, tier: lookStage(level) });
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

// transcript rendering of one event — shared by live turns and stored history
function viewEvent(v, ev) {
  switch (ev.type) {
    case 'thinking.start':
      v.thinkingStart(ev.t);
      break;
    case 'thinking.delta':
      v.thinking(ev.text);
      break;
    case 'thinking.end':
      v.thinkingEnd(ev.t);
      break;
    case 'text.delta':
      v.text(ev.text);
      break;
    case 'tool.call':
      if (ev.card) registerCard(ev.name, ev.card); // an equipment's tool: the look it brings (theme.js)
      v.tool(ev);
      break;
    case 'tool.result':
      v.toolResult(ev);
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
    case 'approval.request':
      v.approval(ev, bossOf(ev).name);
      break;
    case 'approval.resolved':
      v.approvalDone(ev.id, ev.decision);
      break;
    case 'approval.auto':
      v.approvalAuto(ev, bossOf(ev).name);
      break;
    // an AI's choice card (server/questions.js): answered in the LOG
    case 'question.request':
      v.question(ev);
      break;
    case 'question.resolved':
      v.questionDone(ev);
      break;
    case 'approval.explain':
      onExplain(ev); // the BOSS's one line (a live turn, one joined late, or one shown again)
      break;
    case 'notice':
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
    case 'question.request':
      mobile.ticker('❓', ((ev.questions || [])[0] || {}).question || '');
      break;
    case 'workflow.start':
      mobile.ticker('⚑', `RAID · ${(ev.workflow && ev.workflow.title) || ''}`.trim());
      break;
    default:
  }
}

// FIRST TOKEN: the first thing the model sends that can be shown (thinking text, reply text or a tool call),
// once per step, timed from that step's prefill.start on the server's clock (events carry t; a phone in the
// background gets them in a burst, so its own clock could say 0.00 s). The end of the prefill does not count:
// a thinking block may start there and send no text for a long time (Opus 5.5).
// A turn without a prefill (a RAID's report in the session stream) has no FIRST TOKEN, as before.
function firstContent(T, ev) {
  if (T.prefillWall == null) return;
  if (T.firstWall == null) T.firstWall = ev.t || Date.now();
  if (T.firstAt == null) T.firstAt = performance.now();
  if (T.stepFirst) return;
  T.stepFirst = true;
  const secs = ev.t && T.prefillWall ? (ev.t - T.prefillWall) / 1000 : (performance.now() - T.prefillAt) / 1000;
  quest('✦', `FIRST TOKEN ${Math.max(0, secs).toFixed(2)}s`, C.lemon);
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
    case 'step.start':
      if (ev.step > 1) quest('↻', `STEP ${ev.step}`, C.dim);
      break;
    case 'steer.read':
      quest('↪', t('main.steer.readQuest'), C.cyan);
      break;
    case 'steer.queued':
      quest('⏭', t('main.steer.queuedQuest'), C.cyan);
      break;
    case 'queue.held':
      quest('⏸', t('main.queue.heldQuest', { n: ev.n || 0 }), C.orange);
      break;
    case 'prefill.start': {
      const tok = ev.segments.reduce((a, s) => a + s.tokens, 0);
      const glass = ev.segments.filter((s) => s.cached).reduce((a, s) => a + s.tokens, 0);
      T.prefillAt = performance.now();
      T.prefillWall = ev.t || Date.now();
      T.stepFirst = false;
      arena.startPrefill(ev.segments, T.info.power);
      const li = quest('⛏', `PREFILL ${fmt(tok)} tok${glass ? ` · glass ${fmt(glass)}` : ''}`, C.orange);
      li.classList.add('link');
      li.title = t('main.quest.prefillTitle');
      li.addEventListener('click', () => openGrimoire('system'));
      break;
    }
    case 'prefill.end':
      arena.prefillEnd();
      break;
    case 'thinking.start':
      // a thinking block began; its text may never come (Opus 5.5): the arena counts the seconds instead
      arena.request('think');
      arena.thinkStart();
      T.thinkAt = ev.t || Date.now();
      T.thinkText = false;
      if (!T.inThink) {
        T.inThink = true;
        quest('◎', 'THINKING', C.grape);
      }
      break;
    case 'thinking.delta': {
      arena.request('think');
      const tok = estimateTokens(ev.text);
      arena.thinkDelta(ev.text, tok);
      T.tokThink += tok;
      T.thinkText = true;
      firstContent(T, ev);
      reward(tok * econ.effect('dividend') * econ.effect('insight') * 0.5, 'think');
      if (!T.inThink) {
        T.inThink = true;
        quest('◎', 'THINKING', C.grape);
      }
      break;
    }
    case 'thinking.end':
      T.inThink = false;
      arena.thinkEnd();
      // a block that sent no text: say how long it thought, and that its text did not come
      if (T.thinkAt && !T.thinkText) quest('◎', t('main.quest.thinkHidden', { s: (Math.max(0, (ev.t || Date.now()) - T.thinkAt) / 1000).toFixed(1) }), C.grape);
      T.thinkAt = null;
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
      const r = rarityOf(ev.name);
      quest(r.icon, `${ev.name} ${argsLabel(ev.args)}`, r.color);
      if (card.isNew) quest('★', `NEW CARD: ${ev.name} (${r.label})`, C.lemon);
      else if (card.levelUp) quest('★', `${ev.name} CARD LV ${card.level}`, C.mint);
      // a skill's use (server/skills/): once per turn, and its level when it went up
      if (ev.skill && ev.skill.name && !ev.skill.again) quest(skillGlyph(ev.skill.look && ev.skill.look.icon), t(ev.skill.levelUp ? 'skills.log.levelUp' : 'skills.log.use', { name: ev.skill.name, lv: ev.skill.level }), ev.skill.levelUp ? C.mint : C.lemon);
      // the first use since a skill session installed it or changed it (server/skills/usage.js fresh)
      if (ev.skill && ev.skill.fresh && !ev.skill.again) quest('🃏', t(ev.skill.fresh === 'fixed' ? 'skills.log.freshFixed' : 'skills.log.freshMade', { name: ev.skill.name }), C.mint);
      break;
    }
    case 'tool.result':
      // loot for tools is paid by the arena when the card releases (charge / chain aware)
      arena.toolResult(ev); // the card's ✓ / ✗ and the TOOLS count are the server's (server/progress.js)
      quest(ev.ok ? '✓' : '✗', ev.summary || '', ev.ok ? C.mint : C.red);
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
      quest('⚑', `WORKFLOW ${ev.workflow.title}`, C.pink);
      break;
    case 'workflow.update':
      arena.workflowUpdate(ev);
      if (ev.memberId && ev.status === 'done') {
        quest('·', `${T.members[ev.memberId] || ev.memberId} ✓`, C.mint);
        if (!arena.pm) reward(3 * econ.effect('dividend'), 'raid', true); // party mode: the loot drops from the lane
      } else if (ev.memberId && ev.status === 'failed') {
        quest('·', `${T.members[ev.memberId] || ev.memberId} ✗`, C.red);
      }
      break;
    case 'workflow.end':
      arena.workflowEnd(ev);
      quest('★', 'RAID CLEAR', C.lemon);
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
    // a choice card waits in the LOG: the QUEST LOG says so, the input box answers it (paintInputHint)
    case 'question.request':
      quest('❓', ((ev.questions || [])[0] || {}).question || '', C.cyan);
      sfx.tick();
      paintInputHint();
      break;
    case 'question.resolved':
      paintInputHint();
      break;
    case 'notice':
      quest('⚠', ev.key ? t(ev.key, ev.vars) : ev.message, C.lemon);
      break;
    case 'limit':
      limitFx(ev);
      break;
    case 'context':
      onContextEvent(ev);
      break;
    case 'usage':
      T.usage.push(ev);
      break;
    case 'error':
      T.failed = true;
      quest('✗', ev.message, C.red);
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
    case 'rules.scan.skip':
      if (ev.reason === 'noModel') quest('📜', t('rules.scan.skip.noModel'), C.dim);
      break;
    default:
      if (ev.type.startsWith('orch.')) {
        arena.orchEvent(ev); // the party arena: WAR ROOM → RAID FIELD → JUDGEMENT → MERGE TITAN
        orchEvent(T, ev);
      } else if (ev.type.startsWith('swarm.')) swarmEvent(T, ev);
      // the SAVE POINT check waits for the user (a folder with more to record than the limits; a Swarm or a RAID)
      else if (ev.type === 'savepoint.gate') {
        quest('💾', t('main.sp.gate', { files: (ev.files || 0).toLocaleString() }), C.lemon);
        toast(t('main.sp.gate', { files: (ev.files || 0).toLocaleString() }), C.lemon);
      }
      break;
  }
}

// a live Swarm turn (server/swarm/run.js): its board takes the arena, the moments go to the QUEST LOG
function swarmEvent(T, ev) {
  if (ev.type === 'swarm.start') {
    T.swarm = { id: ev.id, agents: (ev.agents || []).map((a) => a.id) };
    const board = new SwarmBoard(arena);
    arena.swarmBoard = board;
    arena.setScene('swarm');
    T.swarmBoard = board;
    mobile.showStatus();
    quest('🐝', t('main.swarm.goal', { goal: ev.goal, n: (ev.agents || []).length }), C.mint);
    cutin.show('go', { stage: Number(root.dataset.tier || 0), text: 'SWARM START' });
  }
  if (T.swarmBoard) T.swarmBoard.onEvent(ev);
  switch (ev.type) {
    case 'swarm.msg':
      quest('›', `#${ev.n} ${ev.from === 'you' ? 'YOU' : ev.from} → ${ev.to === 'all' ? t('orch.sw.all') : ev.to === 'you' ? 'YOU' : ev.to}: ${ev.text}`, ev.to === 'you' ? C.lemon : C.ink);
      if (ev.to === 'you') toast(`${ev.from} → YOU: ${ev.text}`, C.lemon);
      break;
    case 'swarm.post':
      quest('+', `${ev.agent} → t${ev.task} ${ev.title}`, C.lemon);
      break;
    case 'swarm.status':
      if (ev.status === 'met') {
        quest('✓', `${ev.agent} · t${ev.task}${ev.summary ? ` · ${ev.summary}` : ''}`, C.mint);
        reward(3 * econ.effect('dividend'), 'raid', true);
      } else if (ev.status === 'failed') quest('✗', `${ev.agent} · t${ev.task}`, C.red);
      break;
    case 'swarm.expired':
      quest('⏱', t('main.swarm.expired', { task: ev.task, from: ev.from, by: ev.by }), C.orange);
      break;
    case 'swarm.mergefail':
      quest('✗', t('main.swarm.mergeFail', { agent: ev.agent, task: ev.task, why: ev.why }), C.red);
      break;
    case 'swarm.refused': {
      const why = refusalText(ev.error);
      arena.shield(why);
      sfx.shield();
      quest('✗', t('main.kernel.refusedBy', { agent: ev.agent, op: ev.move, why }), C.mint);
      break;
    }
    case 'swarm.agent':
      if (ev.state === 'error') quest('✗', t('main.swarm.error', { agent: ev.agent, message: ev.why || '?' }), C.red);
      break;
    case 'swarm.end': {
      const k = ev.tasks || {};
      if (ev.status === 'done') {
        quest('★', t('main.swarm.clear', { moves: (ev.counts || {}).moves || 0, refused: (ev.counts || {}).refused || 0 }), C.mint);
        cutin.show('win', { stage: Number(root.dataset.tier || 0), text: 'SWARM CLEAR' });
      } else if (ev.status === 'stopped') quest('■', t('main.swarm.stopped', { moves: (ev.counts || {}).moves || 0 }), C.dim);
      else {
        const failed = ev.status === 'failed' || ev.status === 'kernel-down';
        quest(failed ? '✗' : '◎', `SWARM · ${t(`orch.sw.status.${ev.status}`)} · ✓${k.done || 0} ✗${k.failed || 0}`, failed ? C.red : C.lemon);
      }
      break;
    }
    default:
      break;
  }
}

// a SAVE POINT in the LOG (a Swarm's or a RAID's): the SAVE POINT check's buttons, "Undo the write-back" (savepoint.js)
transcript.el.addEventListener('click', (e) => {
  if (focusId && onSavePointClick(e, { sessionId: focusId })) sfx.init();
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

function newTurn({ view, info, startWall, turnId = null, sessionId = null, live = true }) {
  return {
    view,
    info: info || { power: 0, mult: 1, lines: 0 },
    start: performance.now(),
    startWall: startWall || Date.now(),
    firstAt: null,
    firstWall: null, // the first shown content's server time (the result screen's TTFT)
    prefillAt: performance.now(),
    prefillWall: null, // the server time of this step's prefill.start (null: no prefill seen yet)
    stepFirst: false, // this step's FIRST TOKEN is logged
    lastEvAt: performance.now(), // when the last event arrived (the waiting check in loop)
    thinkAt: null,
    thinkText: false,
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
  busy = on;
  document.body.classList.toggle('busy', on);
  // the battle has the HUD while the AI works; the typing numbers start again from 0 after the turn (composer.js)
  if (on && !was) composer.hold();
  if (casino) casino.sync();
  paintSendBtn();
  paintInputHint();
  renderQueue();
}

async function runTurn(text, info) {
  sfx.send();
  const ir = $('input').getBoundingClientRect();
  fx.burst(ir.left + ir.width / 2, ir.top, { count: 70, colors: [C.pink, C.lemon, C.cyan], speed: 600, life: 0.9, angle: -Math.PI / 2, spread: 1.4, size: 3 });
  fx.ring(ir.left + ir.width / 2, ir.top + ir.height / 2, { color: C.pink, radius: 300, width: 8, life: 0.6 });
  const sent = attachments.items.slice();
  const files = sent.filter((a) => a.kind !== 'todo').length; // (GameMaster's TODO tags give no ITEM BONUS)
  if (files) {
    info.power += files * 40;
    quest('◆', `ITEM BONUS · ${files} attachment(s) +${files * 40} POWER`, C.lemon);
  }
  if (REPLAY) return runReplay(text, info, sent);

  const id = focusId || (await ensureSession());
  if (!id) return;
  const content = attachments.buildContent(text);
  const display = { text, info, attachments: await displayAttachments(sent), ...todoTagsOf(sent) };
  transcript.el.querySelectorAll('.msg.sys.empty-hint').forEach((n) => n.remove());
  transcript.addUser(userText(text, sent), info, sent);
  attachments.clear();
  setBusy(true);
  mobile.turnStarted({ auto: !!settings.autoArena }); // a phone points at the arena (or goes there)
  mobile.ticker('▶', text ? lastLine(text) || text : t('main.m.sent'));
  quest('▶', `SEND · POWER ${fmt(info.power)} · x${info.mult.toFixed(2)}`, C.pink);
  let r;
  sendingTo = id; // its "working" update may come before the answer: this page attaches its own turn below
  try {
    r = await api('POST', `/api/sessions/${id}/turn`, { content, display });
  } catch (err) {
    sendingTo = null;
    if (focusId === id) setBusy(false);
    transcript.addSystem(t('main.sys.sendFailed', { error: escHtml(err.message) }));
    sfx.deny();
    return;
  }
  sendingTo = null;
  if (focusId !== id) return; // you already hopped elsewhere: it keeps running in the background
  if (turn && turn.turnId === r.turnId) return; // already joined (it began elsewhere first: never, but safe)
  attachRun(id, { turnId: r.turnId, startedAt: Date.now(), display }, { own: true, info });
}

// A turn of the session on screen that began somewhere else (the phone, another tab or window): this page joins it
// as it would when you open the session, as soon as the session's update says it runs. Not while this page sends
// its own prompt (sendingTo) or opens the session (focusLoading: focusSession attaches a running turn itself).
let sendingTo = null;
let focusLoading = null;
let joiningId = null;
async function joinElsewhere(id) {
  if (joiningId === id) return;
  joiningId = id;
  const my = focusSeq;
  try {
    const d = await api('GET', `/api/sessions/${id}?last=1`);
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
// A: SEND (Ctrl+Enter) while a turn runs queues the prompt on the server (POST /queue). When the turn ends (cleared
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
async function sendWhileBusy(text, { steer = false } = {}) {
  const id = focusId;
  if (!id || REPLAY) return;
  const sent = attachments.items.slice();
  const content = attachments.buildContent(text);
  const display = { text, info: { power: 0, mult: 1, lines: 0 }, attachments: await displayAttachments(sent), ...todoTagsOf(sent) };
  let r;
  try {
    // (the server's steer answers a waiting card with these words; the queue would only keep them for later)
    r = await api('POST', `/api/sessions/${id}/${steer || questionWaiting(hub.get(id)) ? 'steer' : 'queue'}`, { content, display });
  } catch (err) {
    // nothing is lost: the draft goes back into the box
    const el = $('input');
    el.value = el.value.trim() ? `${text}\n${el.value}` : text;
    sfx.deny();
    queueNote(err.message);
    toast(err.message, C.red);
    return;
  }
  attachments.clear();
  sfx.scroll('equip');
  // the list above the input, the LOG and the QUEST LOG say what happened; a toast only when it is not what the
  // button said (told → queued, queued → started at once)
  if (toldQuest(r)) {
    // told to the running turn (its LOG line comes with the turn's own events)
  } else if (r.mode === 'queued') {
    localQueue(id, (q) => (q.some((x) => x.id === r.item.id) ? q : [...q, r.item]));
    if (focusId === id) renderQueue(hub.get(id), r.item);
    const n = queueOf(hub.get(id), r.item).length;
    quest('⏭', t('main.queue.quest', { n, max: QUEUE_MAX }), C.cyan);
    if (steer) toast(t('main.steer.queuedInstead', { n, max: QUEUE_MAX }), C.cyan);
  } else if (r.mode === 'started') {
    // the turn had already ended: the prompt started the next one (this page joins it when the session says it runs)
    resumeTurnId = r.turnId;
    toast(t('main.queue.startedNow'), C.cyan);
  }
}

// words that reached the running turn (POST /steer, or a queued row's TELL NOW): the QUEST LOG line for the way they
// went. false: they did not (queued, started)
function toldQuest(r) {
  if (r.mode === 'steer') {
    // the LOG line comes with the turn's own `steer` event
    quest('↪', t('main.steer.quest'), C.cyan);
  } else if (r.mode === 'question') {
    // the words answered the choice card (its LOG lines come with question.resolved)
    quest('❓', t('ask.done.chat'), C.cyan);
  } else if (r.mode === 'desk') {
    // a RAID works: the session's own agent answers (the LOG block comes with the turn's desk.* events)
    quest('🛎', t('main.desk.quest'), C.cyan);
  } else if (r.mode === 'board') {
    // a Swarm works: the words are on its board (the LOG line comes with the turn's swarm.msg event)
    quest('🐝', t('main.board.quest', { n: (r.ns || [r.n]).map((n) => `#${n}`).join(', ') }), C.cyan);
  } else return false;
  return true;
}

// a turn that began from a queued prompt: it goes on from the session's last turn in the shared battle (the server's
// lane: its POWER and MULT), so the arena's drill uses those, not the typing's
function startFromQueue(T, lane) {
  if (resumeTurnId === T.turnId) resumeTurnId = null;
  if (lane && lane.resumed) T.info = { power: lane.power, mult: lane.mult, lines: 0 };
  quest('⏭', t('main.queue.startedQuest'), C.cyan);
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
let queueEditId = null;
let queueNoteText = '';
let queueKey = '';
const attachCount = (item) => Number(item.attachments) || 0;
function renderQueue(s = hub.get(focusId), extra = null) {
  const box = $('queue-list');
  if (!box) return;
  const q = queueOf(s, extra);
  if (queueEditId && !q.some((x) => x.id === queueEditId)) queueEditId = null;
  // held: a turn from the queue failed without a word, so the server stopped sending by itself (meta.queueHold)
  const held = s && s.queueHold && q.length ? s.queueHold : null;
  // while the running turn takes words mid-turn (meta.canSteer), each row can be told to it now, by the same way as
  // the TELL NOW button: TELL NOW, ASK during a RAID (the desk), TO BOARD during a Swarm (queueAct 'steer')
  const tell = busy && !REPLAY && s && s.canSteer ? (s.steerKind === 'desk' || s.steerKind === 'board' ? s.steerKind : 'steer') : '';
  const key = JSON.stringify([busy, tell, queueNoteText, held && held.at, q.map((x) => [x.id, x.text || '', attachCount(x)])]);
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
  head.querySelector('b').textContent = `⏭ ${t('main.queue.count', { n: q.length, max: QUEUE_MAX })}`;
  head.querySelector('span').textContent = t(busy ? 'main.queue.headBusy' : held ? 'main.queue.headHeld' : 'main.queue.headIdle');
  const rows = q.map((item, i) => {
    if (editing && item.id === queueEditId) return editing;
    const row = document.createElement('div');
    row.className = 'ql-row';
    row.dataset.id = item.id;
    const att = attachCount(item); // the server sends the number (queueView)
    row.innerHTML = `<i class="ql-n">${i + 1}</i><span class="ql-text"></span>${att ? `<small class="ql-att">📎${att}</small>` : ''}` +
      `<button type="button" class="ql-btn" data-act="edit"></button><button type="button" class="ql-btn" data-act="del"></button>` +
      (!busy ? '<button type="button" class="ql-btn go" data-act="send"></button>' : tell ? '<button type="button" class="ql-btn go" data-act="steer"></button>' : '');
    row.querySelector('.ql-text').textContent = String(item.text || '').replace(/\s+/g, ' ').trim() || t('main.queue.attachOnly');
    row.querySelector('.ql-text').title = item.text || '';
    row.querySelector('[data-act="edit"]').textContent = t('main.queue.edit');
    row.querySelector('[data-act="del"]').textContent = t('main.queue.cancel');
    const go = row.querySelector('[data-act="send"]');
    if (go) go.textContent = t('main.queue.sendNow');
    const now = row.querySelector('[data-act="steer"]');
    if (now) {
      now.textContent = t(tell === 'desk' ? 'main.desk.btn' : tell === 'board' ? 'main.queue.toBoard' : 'html.steer.label');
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

// the input's ">" stays beside the input when the list (and GameMaster's line of its sessions, or the line of a RAID's
// crew) stands above it
function pushPrompt() {
  const box = $('queue-list');
  const kids = $('gmaster-kids');
  const held = $('gmaster-held');
  const crew = $('crew-line');
  const h = (box && !box.hidden ? box.offsetHeight + 6 : 0) + (kids && !kids.hidden ? kids.offsetHeight + 6 : 0) + (held && !held.hidden ? held.offsetHeight + 6 : 0) + (crew && !crew.hidden ? crew.offsetHeight + 6 : 0);
  box.parentElement.style.setProperty('--ql-push', `${h}px`);
}

function queueEditStart(row) {
  const s = hub.get(focusId);
  const item = queueOf(s).find((x) => x.id === row.dataset.id);
  if (!item) return;
  queueEditId = item.id;
  row.classList.add('editing');
  row.innerHTML = '<textarea class="ql-edit" rows="2" spellcheck="false"></textarea><button type="button" class="ql-btn go" data-act="save"></button><button type="button" class="ql-btn" data-act="stop"></button>';
  const ta = row.querySelector('textarea');
  ta.value = item.text || '';
  row.querySelector('[data-act="save"]').textContent = t('main.queue.save');
  row.querySelector('[data-act="stop"]').textContent = t('main.queue.keep');
  if (!mobile.on) row.querySelector('[data-act="save"]').title = 'Ctrl + ⏎';
  ta.addEventListener('keydown', (e) => {
    // its own keys: they never reach the composer, STOP (Esc) or a BOSS (Enter)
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
  queueEditId = null;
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
      quest('⏭', t('main.queue.cancelled'), C.dim);
    } else if (act === 'send') {
      const r = await api('POST', `/api/sessions/${id}/queue/${encodeURIComponent(qid)}/send`, {});
      if (r && r.turnId) resumeTurnId = r.turnId;
      sfx.scroll('equip');
    } else if (act === 'steer') {
      // the row's buttons wait for the answer (a second tap would find the prompt gone)
      for (const b of row.querySelectorAll('.ql-btn')) b.disabled = true;
      const r = await api('POST', `/api/sessions/${id}/queue/${encodeURIComponent(qid)}/steer`, {});
      localQueue(id, (q) => q.filter((x) => x.id !== qid));
      if (focusId === id) renderQueue();
      sfx.scroll('equip');
      toldQuest(r);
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
  transcript.addUser(text || '(attachments)', info, sent);
  attachments.clear();
  setBusy(true);
  arena.resetTurn();
  turn = newTurn({ view: transcript.startAssistant(model), info });
  quest('▶', `SEND · POWER ${fmt(info.power)} · x${info.mult.toFixed(2)}`, C.pink);
  abortCtl = new AbortController();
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
  const userEl = own ? null : transcript.addUser(d.text || (d.todos && d.todos.length ? '' : '(attachments)'), d.info || { power: 0, mult: 1, lines: 0 }, historyAttachments(d.attachments, d.todos), { queued: fromQueue, from: d.from || null, notices: d.notices || null });
  arena.resetTurn();
  const T = newTurn({ view: transcript.startAssistant((run.model && run.model.label) || (sm && sm.modelLabel) || model), info: info || d.info, startWall: run.startedAt, turnId: run.turnId, sessionId: id, live: own });
  T.view.turnId = run.turnId;
  T.userEl = userEl;
  T.fromQueue = fromQueue;
  turn = T;
  setBusy(true);
  // the shared battle goes on as it is (the server's); a turn from the queue takes the last turn's POWER and MULT
  if (fromQueue) startFromQueue(T, run.lane || null);
  if (!own) {
    const s = hub.get(id);
    quest('↻', t('main.quest.join', { name: s ? `${s.sigil} ${s.title}` : id }), C.cyan);
  }
  const ctl = new AbortController();
  streamCtl = ctl;
  // events: the turn so far, kept until the live edge and then drawn at once (drawBacklog)
  const back = { tools: new Map(), wf: null, appr: new Map(), last: null, events: [] };
  // the connection: every event carries its index (seq); after a cut we ask for the events after the last one
  // we got, so nothing is shown twice and nothing is missed
  T.lastSeq = -1;
  T.link = { cut: false, tries: 0, timer: 0, sub: null, chunkAt: performance.now(), connect: null };
  const connect = () => {
    const L = T.link;
    if (turn !== T || ctl.signal.aborted) return;
    clearTimeout(L.timer);
    if (L.sub) L.sub.abort(); // a connection still hanging is replaced
    const sub = new AbortController();
    L.sub = sub;
    ctl.signal.addEventListener('abort', () => sub.abort(), { once: true });
    L.chunkAt = performance.now();
    const again = L.cut; // a reconnect: what happened meanwhile is played without sounds or banners
    if (again) setCatchingUp(true);
    let end = null;
    // before the live edge the events only go into the LOG (backlog): lean, as for a session's stored turns. After
    // it (handle) they go whole
    // device: this page's id. The first page on a turn's stream is its owner: only its coins from the AI's events
    // count (server/progress.js), so the same turn on the PC and the phone is not paid twice (T.owner)
    readSSE(`/api/sessions/${id}/stream?from=${T.lastSeq + 1}${T.live ? '' : '&lean=1'}${REPLAY ? '' : `&device=${econ.device}`}`, {
      signal: sub.signal,
      onChunk: () => (L.chunkAt = performance.now()),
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
          return;
        }
        if (ev.type === 'stream.end' || ev.type === 'stream.idle') {
          end = ev;
          return;
        }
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
let catchingUp = false;
function setCatchingUp(on) {
  if (catchingUp === on) return;
  catchingUp = on;
  sfx.setMuted(on || !!settings.muted);
}

function linkLost(T) {
  const L = T.link;
  if (!L || turn !== T) return;
  const first = !L.cut;
  L.cut = true;
  L.tries++;
  if (first) quest('⚠', t('main.link.lostQuest'), C.orange);
  clearTimeout(L.timer);
  showLink(L.tries > LINK_TRIES ? 'failed' : 'retry', L.tries);
  if (L.tries <= LINK_TRIES) L.timer = setTimeout(() => L.connect(), LINK_WAIT[Math.min(L.tries - 1, LINK_WAIT.length - 1)]);
}

function linkUp(T) {
  const L = T.link;
  if (!L) return;
  clearTimeout(L.timer);
  setCatchingUp(false);
  if (L.cut) quest('↻', t('main.link.backQuest'), C.mint);
  L.cut = false;
  L.tries = 0;
  showLink(null);
}

// try again at once (the page came back, the network came back, or the button)
function linkRetry(fresh = true) {
  const T = turn;
  if (!T || !T.link) return;
  const L = T.link;
  if (L.cut) {
    if (fresh) L.tries = Math.min(L.tries, LINK_TRIES - 1);
    showLink('retry', L.tries + 1);
    L.connect();
  } else if (performance.now() - L.chunkAt > 20000 && L.sub) L.sub.abort(); // no byte for 20 s (a heartbeat comes every 15 s): replace it
}

// the turn ended while we were away: how it ended comes from the stored turn
async function endedWhileAway(T, id) {
  showLink(null);
  let outcome = 'ok';
  let battle = null; // the shared battle at its end, kept with the stored turn (its SCORE)
  try {
    const d = await api('GET', `/api/sessions/${id}?last=1`);
    const rec = (d.turns || []).find((r) => r.id === T.turnId);
    outcome = rec ? (rec.outcome === 'ok' ? 'ok' : rec.outcome === 'aborted' ? 'aborted' : 'error') : d.session && d.session.lastOutcome === 'error' ? 'error' : 'ok';
    battle = (rec && rec.battle) || null;
  } catch {
    /* the outcome stays unknown: shown as cleared, the stored turn below says the rest */
  }
  if (turn !== T) return;
  quest('↻', t('main.link.endedAway'), C.cyan);
  finishTurn({ outcome, battle });
  if (focusId === id) focusSession(id, { force: true }); // the LOG gets the whole stored turn
}

// the box in the ARENA and the line in the LOG: null hides both
function showLink(state, n = 1) {
  for (const id of ['arena-conn', 'log-conn']) {
    const el = $(id);
    if (!el) continue;
    if (!state) {
      el.hidden = true;
      continue;
    }
    el.hidden = false;
    el.classList.toggle('failed', state === 'failed');
    el.querySelector('b').textContent = state === 'failed' ? t('main.link.failedTitle') : t('main.link.lost');
    el.querySelector('span').textContent = state === 'failed' ? t('main.link.failed', { n: LINK_TRIES }) : t('main.link.retrying', { n });
    el.querySelector('button').hidden = state !== 'failed';
  }
  if (state && mobile.on) mobile.ticker('⚠', state === 'failed' ? t('main.link.failedTitle') : t('main.link.lost'));
}
for (const id of ['arena-conn', 'log-conn']) {
  const b = $(id) && $(id).querySelector('button');
  if (b) b.addEventListener('click', () => linkRetry(true));
}
window.addEventListener('online', () => linkRetry(true));
window.addEventListener('pageshow', () => linkRetry(true));
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && linkRetry(true));
// a connection that went silent (no heartbeat) is replaced
setInterval(() => {
  const L = turn && turn.link;
  if (L && !L.cut && L.sub && performance.now() - L.chunkAt > LINK_STALE) L.sub.abort();
}, 5000);

// The running turn's events before the live edge (a page joining it): kept in back.events and drawn at once at the
// edge (drawBacklog). Drawn one by one, a long turn built every block it ever made (thousands of rows), only to fold
// all but the newest TURN_SHOW away
function backlog(T, back, ev) {
  back.events.push(ev);
  // FIRST TOKEN / TTFT as firstContent() keeps them live: the first shown content after a prefill
  if (ev.type === 'prefill.start') {
    T.prefillWall = ev.t || Date.now();
    T.stepFirst = false;
  } else if ((ev.type === 'thinking.delta' || ev.type === 'text.delta' || ev.type === 'tool.call') && T.prefillWall != null) {
    if (T.firstWall == null) T.firstWall = ev.t;
    T.stepFirst = true;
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
    const board = new SwarmBoard(arena);
    board.quiet = true;
    for (const ev of back.swarm) board.onEvent(ev);
    board.quiet = false;
    arena.swarmBoard = board;
    arena.setScene('swarm');
    turn.swarmBoard = board;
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
      if (turn) {
        turn.thinkAt = back.think.at;
        turn.thinkText = back.think.text;
        turn.inThink = true;
      }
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
    streamCtl = null;
  }
  party.close();
  if (rulesReview.pendingGate) rulesReview.close(); // it opens again when you come back (catchUp)
  workerLog.close();
  if (!turn) return;
  if (turn.link) clearTimeout(turn.link.timer);
  showLink(null);
  setCatchingUp(false);
  turn = null;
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
  if (focusId && busy) api('POST', `/api/sessions/${focusId}/abort`, {}).catch((err) => toast(t('main.toast.stopFailed', { error: err.message }), C.red));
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
  streamCtl = null;
  demoBot.on = false;
  if (encounter.active) closeEncounter('deny', false);
  encounter.queue = [];
  hazard.closeAll();
  if (party.pendingGate || party.mode === 'replanning') party.close();
  if (rulesReview.pendingGate) rulesReview.close();
  setBusy(false);
  mobile.turnEnded({ auto: !!settings.autoArena });
  if (T.lineText || end.outcome) mobile.ticker((end.outcome || 'ok') === 'ok' ? '✓' : '✗', T.lineText || t((end.outcome || 'ok') === 'ok' ? 'main.m.cleared' : 'main.m.stopped'), { done: true });
  abortCtl = null;
  const outcome = end.outcome || 'ok';
  kujira.react(outcome === 'ok' ? 'done' : 'fail', outcome === 'ok' ? 2.6 : 2.4);
  if (outcome === 'aborted') {
    T.aborted = true;
    T.view.error('aborted');
    quest('■', 'ABORTED', C.red);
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
  const base = { time, ttft, tokIn: promptSum, tokOut: T.tokOut, tokThink: T.tokThink, cacheRate: promptKnown ? cacheSum / promptKnown : null, tools: T.tools, raid: T.raid, failed: T.failed, aborted: T.aborted };
  const guess = localResult(T, battleAtEnd);
  turn = null;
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
let lastScore = 0; // the last SCORE (the SHOP's Battle Payout line shows what it would pay)
function showTurnResult(T, base, res, { ttft = null } = {}) {
  const cleared = !!res.cleared;
  const rank = res.rank === '✗' ? 'C' : res.rank;
  const dopa = res.earned || 0;
  const ratio = res.ratio || 0;
  const score = res.score || null;
  const scoreBonus = res.scoreBonus || 0;
  const { streak = 0, bestBefore = 0, lostStreak = 0 } = res;
  heat.result({ rank, ok: cleared });
  const stats = { ...base, score, scoreBonus, dopa, rank };
  if (!turn) arena.showResult(stats); // a new turn may have begun on this page meanwhile: its arena stays
  T.view.finish(stats);
  const loot = arena.wr ? { jackpots: arena.wr.jackpots, cashouts: arena.wr.cashouts } : { jackpots: 0, cashouts: 0 };
  let finale = 0;
  if (cleared) {
    if (loot.jackpots >= 3 || ratio >= 0.6 || (rank === 'S' && loot.jackpots >= 1)) finale = 3;
    else if (loot.jackpots >= 2 || loot.cashouts >= 1 || ratio >= 0.3) finale = 2;
    else if (loot.jackpots >= 1 || ratio >= 0.15) finale = 1;
  }
  if (!cleared) sfx.fail();
  else if (finale) {
    quest('★', `CLEAR · RANK ${rank} · ${['', 'BIG WIN', 'MEGA WIN', 'GRAND JACKPOT'][finale]} +${fmt(dopa)} ◆`, C.lemon);
    setTimeout(() => payoutFinale(dopa, finale, rank), 600 + (T.holdFinale || 0)); // let a RAID rank-up banner finish first
  } else {
    sfx.clear(rank);
    quest('★', `CLEAR · RANK ${rank} · +${fmt(dopa)} ◆`, C.lemon);
    if (rank === 'S') celebrate(4, 'S RANK!!', { sub: `+${fmt(dopa)} ◆`, color: C.lemon, kind: 'rank' });
    else if (rank === 'A') celebrate(2, 'A RANK!', { sub: `+${fmt(dopa)} ◆`, color: C.pink, kind: 'rank' });
  }
  if (score && score.score) {
    lastScore = score.score;
    if (scoreBonus) setTimeout(() => flyCoins(Math.min(14, 3 + Math.floor(Math.log2(scoreBonus + 1))), arenaCenter(), C.lemon), 1900);
    quest('✖', `SCORE ${fmt(score.power)} × ${score.mult.toFixed(2)} × BATTLE ${score.resumed ? '+' : ''}${fmtMult(score.battle)} ×${score.rank} ${score.rankMult}${score.streakMult > 1 ? ` × STREAK ${score.streakMult.toFixed(1)}` : ''} = ${fmtBig(score.score)}${scoreBonus ? ` · +${fmtBig(scoreBonus)} ◆` : ''}`, C.lemon);
  }
  if (streak >= 2) {
    quest('🔥', `STREAK ${streak} · SCORE ×${streakMult(streak).toFixed(1)} · NEXT ×${streakMult(streak + 1).toFixed(1)}`, C.orange);
    if (streak > bestBefore && streak >= 3) quest('★', `NEW BEST STREAK ${streak} · OLD ${bestBefore}`, C.lemon);
    setTimeout(() => sfx.streakUp(streak), 1500);
    if (STREAK_MARKS.includes(streak)) setTimeout(() => celebrate(streak >= 10 ? 3 : 2, `STREAK ${streak}!`, { sub: `SCORE ×${streakMult(streak).toFixed(1)}${streakFloor(streak) > streakFloor(streak - 1) ? ` · FLOOR ${STAGE_TAG[streakFloor(streak)]}` : ''}`, color: C.orange, kind: 'rank' }), 2600 + (T.holdFinale || 0));
  }
  if (lostStreak >= 2) {
    quest('✗', `STREAK ${lostStreak} → 0`, C.red);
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
  // TTFT: the first content that could be shown (as FIRST TOKEN in the quest log), not the end of the prefill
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
        `<span class="setup-line">🤖 <b>${escHtml(s.modelLabel)}</b>${s.modelReady ? '' : ` <span class="c-red">${t('main.empty.noKey')}</span>`} <button class="chip mini" data-act="model">${t('main.empty.swap')}</button> <button class="chip mini" data-act="models">${t('main.empty.addModels')}</button></span><br>${readyHtml}`,
    );
    div.classList.add('empty-hint');
    return;
  }
  transcript.quiet = true; // old turns: their pictures don't make くじら call out, and nothing is measured
  drawTurns(d.turns);
  flushText(); // the turns' text drawn now: the LOG is laid out once, with it, for the scroll below
  transcript.quiet = false;
  logPage = { id: s.id, from: d.turnsFrom || 0 };
  historyMore();
  transcript.scroll(true);
  // pictures and formulas may still change the height: go to the bottom again on the next frame
  requestAnimationFrame(() => transcript.scroll(true));
}

function drawTurns(turns) {
  for (const rec of turns) {
    const disp = rec.display || {};
    transcript.addUser(disp.text || (disp.todos && disp.todos.length ? '' : '(attachments)'), disp.info || { power: 0, mult: 1, lines: 0 }, historyAttachments(disp.attachments, disp.todos), { queued: rec.origin === 'queue', from: disp.from || null, notices: disp.notices || null });
    const v = transcript.startAssistant(rec.model ? `${rec.model.label}${rec.effort ? ` · ◎${rec.effort}` : ''}` : model);
    v.turnId = rec.id; // a tool output left out (lean) is asked for with it
    v.drawStored(rec.events, viewEvent); // only the blocks it shows are built (transcript.js)
    if (rec.outcome === 'interrupted' && rec.kind === 'swarm') {
      v.crew = null;
      v.push(swarmRecoveryCard(transcript.sid, rec.id), 'swarm');
    } else if (rec.outcome === 'interrupted') v.error(t('main.err.interrupted'));
    else if (rec.outcome === 'aborted') v.error('aborted');
    v.palette(rec.battle ? rec.battle.color : 0); // the colour stage kept with the stored turn (older turns: the lowest colour stage)
    v.finish(turnStats(rec));
  }
}

// A long session opens with only its newest turns; the older ones come a page at a time as you scroll up
// (a line at the top of the LOG loads the next page when it comes near, or on a click). 3, not 6: opening a
// session lays out every row of the turns it draws, and on a phone six long turns took about 1.4 s, three 0.85 s
const HISTORY_PAGE = 3;
let logPage = null; // { id, from }: the focused session and the index of the oldest turn drawn
let moreObserver = null;
let loadingOlder = false;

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
  if (!logPage || !logPage.from || loadingOlder) return;
  const { id, from } = logPage;
  loadingOlder = true;
  const row = $('transcript').querySelector(':scope > .history-more');
  if (row) row.textContent = t('main.history.loading');
  let more = false;
  try {
    const d = await api('GET', `/api/sessions/${id}/turns?before=${from}&limit=${HISTORY_PAGE}&lean=1`);
    if (!logPage || logPage.id !== id || focusId !== id) return;
    transcript.prepend(() => drawTurns(d.turns));
    logPage.from = d.from;
    // a short page may leave the line still in view (no new intersection to wake the observer): go on
    const r = $('transcript').querySelector(':scope > .history-more');
    more = !!(r && logPage.from && r.getBoundingClientRect().bottom > $('transcript').getBoundingClientRect().top - 400);
  } catch (err) {
    toast(err.message, C.red);
  } finally {
    loadingOlder = false;
    if (logPage && logPage.id === id) historyMore();
  }
  if (more) loadOlder();
}

// the mascot (GUILD → CHARACTERS): its cut-ins, its face next to the input, the arena heroes
function setMascot(id) {
  settings.mascot = id;
  saveSettings();
  cutin.load(id);
  kujira.loadPortrait(id);
  arena.loadHero(id);
  casino.setMascot(id);
}

// the characters (for their faces in PARTY SELECT): a summary list, loaded at start and after changes
function loadCharList() {
  api('GET', '/api/characters')
    .then((d) => (charList = (d && d.characters) || []))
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

// AGENTS.md (re)loaded / date or branch changed — announced once, before the agent starts
function onContextEvent(ev) {
  const ins = ev.instructions;
  if (ins && ins.status !== 'cleared') {
    const n = ins.files.filter((f) => !f.omitted).length;
    const li = quest('📜', ins.status === 'updated' ? t('main.quest.insUpdated', { n, tokens: fmt(ev.tokens) }) : t('main.quest.insEquipped', { n, tokens: fmt(ev.tokens) }), C.lemon);
    li.classList.add('link');
    li.addEventListener('click', () => openGrimoire('agents'));
    sfx.scroll('equip');
  } else if (ins) {
    quest('📜', t('main.quest.insCleared'), C.dim);
  }
  if (ev.runtime) quest('📅', `${ev.runtime.date}${ev.runtime.branch ? ` · ⎇ ${ev.runtime.branch}` : ''}`, C.dim);
}

// the folder + model chips under the chat input
function updateComposerMeta(s) {
  const ws = $('btn-ws');
  const mb = $('btn-model');
  if (!s) return;
  ws.textContent = `📁 ${s.folder}${s.branch ? ` ⎇ ${s.branch}` : ''}`;
  ws.title = `${s.workspace || t('main.folder.unset')}\n${s.turns ? t('main.ws.locked') : t('main.ws.clickToChange')}`;
  ws.classList.toggle('warn', !!s.wsMissing);
  mb.innerHTML = `🤖 <span></span>${s.effort ? ` <small>◎${s.effort}</small>` : ''} ▾`;
  mb.querySelector('span').textContent = s.modelHarness ? `${s.modelHarness} · ${s.modelLabel}` : s.modelLabel;
  mb.classList.toggle('harness', !!s.modelHarness);
  paintKnob(s);
  mb.title = `${s.modelRef}${s.modelVision ? t('main.model.vision') : ''}\n${t('main.model.clickToSwap')}`;
  mb.classList.toggle('warn', !s.modelReady);
  updateOrchChip(s);
  paintEquipChip($('btn-equip'), s, equipStore, s.equipWorks === false);
}

function checkSendable() {
  if (REPLAY) return true;
  const s = hub.get(focusId);
  if (!s) return true; // a session is created with the defaults on send
  if (s.wsMissing) {
    toast(t('main.toast.wsMissing'), C.red);
    setupSession();
    return false;
  }
  if (!s.modelReady) {
    toast(t('main.toast.modelNoKey', { model: s.modelLabel }), C.red);
    modelMenu.open(s);
    return false;
  }
  return true;
}

function switchFx(s) {
  const r = $('transcript').getBoundingClientRect();
  $('transcript').animate([{ opacity: 0.2, transform: 'translateX(18px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,1,.3,1)' });
  fx.ring(r.left + 60, r.top + 10, { color: hueColor(s), radius: 160, width: 5, life: 0.4 });
}

// keepFocus: the focus stays where it is (the model menu stays open while its levels are picked: newsession.js)
async function focusSession(id, { force = false, keepFocus = false } = {}) {
  if (!id || (id === focusId && !force)) return;
  const my = ++focusSeq;
  const prevId = focusId;
  // the input's draft stays with the session it was typed for; this session's own draft comes into the box
  stashDraft(prevId);
  restoreDraft(id);
  diffView.close({ quiet: true });
  detachTurn();
  focusId = id;
  try {
    localStorage.setItem(LAST_FOCUS_KEY, id);
  } catch {
    /* non-persistent */
  }
  // the URL names the session, so a reload (or a bookmark) comes back to it
  if (location.hash.slice(1) !== id) history.replaceState(null, '', `${location.pathname}${location.search}#${id}`);
  const meta = hub.get(id);
  applySessionIdentity(meta);
  refreshCtxChip(id);
  bar.render();
  xboss.sync({ quiet: !prevId }); // this session's items leave the cards; the one you left joins them
  gmTodo.sync(); // the right column: GameMaster's TODO | LOG tabs, or the QUEST LOG alone
  logPage = null;
  if (moreObserver) moreObserver.disconnect();
  transcript.clear();
  transcript.sid = id;
  arena.resetTurn();
  arena.encounterDismiss();
  if (prevId && prevId !== id) {
    sfx.sessionSwitch(meta ? meta.hue : 0);
    switchFx(meta);
    if (meta) quest('⇄', `${meta.sigil} ${meta.title}`, hueColor(meta));
  }
  let d;
  focusLoading = id;
  try {
    // lean: without what the LOG shows only when a row is opened (a tool's output comes then: transcript.js)
    d = await api('GET', `/api/sessions/${id}?last=${HISTORY_PAGE}&lean=1`);
  } catch (err) {
    if (focusLoading === id) focusLoading = null;
    if (my === focusSeq) transcript.addSystem(t('main.sys.openFailed', { error: escHtml(err.message) }));
    return;
  }
  if (my !== focusSeq) return;
  hub.upsert(d.session);
  if (d.session.archived) api('PATCH', `/api/sessions/${id}`, { archived: false }).then((m) => hub.upsert(m)).catch(() => {});
  renderHistory(d);
  paintCrewSoon(); // its newest turn a RAID or a Swarm: the line of its crew
  focusLoading = null;
  gmCards.sync({ quiet: true }); // GameMaster's chat: the cards of what its sessions wait for, under its LOG
  gmTodo.sync(); // its page: the TODO | LOG tabs; another session's: the QUEST LOG alone
  if (d.run) attachRun(id, d.run);
  // a turn that began while this page was loading the session: its update came before the history (joined now)
  else if (isRunning(hub.get(id))) joinElsewhere(id);
  else if (d.session.unseen && !document.hidden) collect(d.session);
  if (!encounter.active && !keepFocus) focusInput();
}

// a finished background turn pays out when you come to look at it (done → seen)
// The server pays it (server/progress.js collect): 6 tenths of what watching would have paid, and Loot Link's share
// for every colour stage the shared battle had when the turn ended. Once, whatever page opens it first
function collect(meta) {
  api('PATCH', `/api/sessions/${meta.id}`, { seen: true })
    .then((m) => {
      const loot = m && m.loot;
      if (m) delete m.loot;
      hub.upsert(m);
      if (!loot) return;
      if (loot.failed) return sfx.fail();
      if (!(loot.amount > 0)) return;
      lootEffect([{ meta, loot }], bar.rect(meta.id));
    })
    .catch(() => {});
}

// LOOT COLLECTED on this page: the coins fly from `from` (a rect; none: the ARENA) to the Cr counter, the chest
// opens, the celebration, a QUEST LOG line per session. list: [{ meta, loot }] — several (GameMaster's "open all",
// web/js/gm-cards.js): one celebration with the total
function lootEffect(list, from) {
  const paid = list.filter((x) => x && x.loot && x.loot.amount > 0);
  if (!paid.length) return;
  const total = paid.reduce((k, x) => k + x.loot.amount, 0);
  const stageOf = (loot) => (loot.stage > 0 ? ` · STAGE ${loot.stage} +${Math.round((loot.bonus || 0) * 100)}%` : '');
  flyCoins(Math.min(28, 14 * paid.length), from ? { x: from.left + from.width / 2, y: from.top + from.height / 2 } : arenaCenter(), C.cyan);
  sfx.chestOpen();
  const sub = paid.length === 1 ? t('main.loot.idleSub', { amount: fmtBig(total) }) + stageOf(paid[0].loot) : t('gmaster.loot.allSub', { amount: fmtBig(total), n: paid.length });
  celebrate(2, 'LOOT COLLECTED!', { kind: 'money', color: C.cyan, sub });
  for (const { meta, loot } of paid) quest('🎁', `LOOT · ${meta.sigil} ${meta.title} +${fmtBig(loot.amount)} ◆${stageOf(loot)}`, C.cyan);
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

async function newSession() {
  sfx.init();
  const res = await newDialog.open({ mode: 'new' });
  if (!res) return;
  const cur = hub.get(focusId);
  try {
    let meta;
    if (cur && !cur.turns && !isRunning(cur)) {
      const body = { workspace: res.workspace, modelRef: res.modelRef, effort: res.effort, permission: res.permission, orch: res.orch };
      if (res.title) body.title = res.title;
      meta = await api('PATCH', `/api/sessions/${cur.id}`, body);
      hub.upsert(meta);
      await focusSession(cur.id, { force: true });
    } else {
      meta = await api('POST', '/api/sessions', res);
      hub.upsert(meta);
      await focusSession(meta.id);
    }
    sfx.sessionNew();
    bar.ping(meta.id);
    quest('＋', `NEW SESSION · 📁 ${meta.folder} · 🤖 ${meta.modelLabel}`, hueColor(meta));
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

// a switch made while the model menu stays open for its levels: its toast and QUEST LOG line wait until the menu
// closes (on a phone the toast would cover the level buttons), then settleEquip tells it once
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
  quest('🤖', `EQUIP ${meta.modelLabel}${meta.effort ? ` ◎${meta.effort}` : ''}`, C.mint);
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
async function pickPermission(mode) {
  const id = focusId;
  if (!id) return;
  try {
    const meta = await api('PATCH', `/api/sessions/${id}`, { permission: mode });
    hub.upsert(meta);
    const p = permOf(meta.permission);
    const r = $('btn-perm').getBoundingClientRect();
    if (mode === 'full') {
      // a deliberate power-up: red flash, louder equip
      sfx.equip();
      sfx.encounterStart('medium');
      fx.burst(r.left + r.width / 2, r.top, { count: 60, colors: [C.red, C.lemon, '#fff'], speed: 520, life: 0.8 });
      fx.ring(r.left + r.width / 2, r.top + r.height / 2, { color: C.red, radius: 220, width: 6, life: 0.5 });
    } else {
      sfx.equip();
      fx.burst(r.left + r.width / 2, r.top, { count: 24, colors: [C.mint, C.cyan, '#fff'], speed: 300, life: 0.6 });
    }
    toast(t('common.perm.changed', { mode: `${p.icon} ${p.label}` }), mode === 'full' ? C.red : C.mint);
    quest(p.icon, t('common.perm.changed', { mode: p.label }), mode === 'full' ? C.red : C.mint);
  } catch (err) {
    toast(err.message, C.red);
  }
}

// a request the permission mode (or "always") decided by itself: the boss still shows up for a
// moment and is parried (or dodged) on its own, without opening the dialog
function autoEncounter(ev) {
  const boss = bossOf(ev);
  const deny = ev.decision === 'deny';
  const label = deny ? 'AUTO-DODGE' : ev.reason === 'always' ? 'TRUSTED PARRY' : 'AUTO-PARRY';
  const why = ev.reason === 'task:read' ? ` (${t('main.auto.taskRead')})` : ev.reason === 'role:read' ? ` (${t('main.auto.roleRead')})` : /^swarm:/.test(ev.reason || '') ? ` (${t('main.auto.swarmFence')})` : ev.reason === 'gm:turn' ? ` (${t('main.enc.turnQuest')})` : '';
  quest(deny ? '↯' : '⚡', `${label}${why} · ${ev.worker && ev.worker.label ? `${ev.worker.label} · ` : ''}${boss.name} · ${toolAndTarget(ev)}`.trim(), deny ? C.cyan : C.lemon);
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
  if (mobile.on) return;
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
      appShake = Math.max(appShake, 4);
    }
    fx.text(x, r.top - 12, `EQUIP! ${e ? e.name : ''}`.trim(), { color: col, size: 16 }); // canvas text: no emoji
  } else {
    sfx.equipOff();
    btn.animate([{ transform: 'scale(0.8)' }, { transform: 'scale(1.06)' }, { transform: 'none' }], { duration: 240, easing: 'ease-out' });
    if (settings.fx !== 2) fx.burst(x, y, { count: 14, colors: [C.dim, '#5a5a5a'], speed: 170, life: 0.4 });
    fx.text(x, r.top - 12, 'UNEQUIP', { color: C.dim, size: 13 });
  }
}

// STUCK: a dull double buzz, the arena jolts, "STUCK ×n" over it and a red line in the quest log, so a model
// a harness says during the turn that a plan window is nearly or fully used up (server/harness/claude.js,
// codex.js): the ARENA, the quest log and a toast say it at once, and the USAGE button reads again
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
  quest(reached ? '⛔' : '◔', text, reached ? C.red : C.orange);
  toast(text, reached ? C.red : C.orange, () => usage.open());
  if (mobile.on) mobile.ticker('◔', text);
  usage.refreshBadge(true);
}

// repeating a failing call is visible at once (our own loop also tells the model, server/agent.js)
function stuckFx(name, n) {
  sfx.stuck();
  arena.stuck(n);
  quest('↻', `STUCK ×${n} · ${name}`, C.red);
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
// ── the permission knob and the PARTY lever ──────────────────────────────
// A click turns them one notch (with a click sound); right-click, a long press or the shortcut opens the
// full menu. The new position is sent once you stop turning, so passing a notch on the way never applies it.
// FULL ACCESS is not on the knob's way round: it sits behind the safety cover in the menu.
const KNOB = [
  { id: 'read', a: -120 },
  { id: 'ask', a: -40 },
  { id: 'edit', a: 40 },
  { id: 'full', a: 120 },
];
let knobTurn = null; // { id: session, mode } while being turned
let leverTurn = null; // { id: session, level }
function paintKnob(s) {
  const pb = $('btn-perm');
  if (knobTurn && knobTurn.id !== s.id) knobTurn = null;
  const perm = permOf(knobTurn ? knobTurn.mode : s.permission);
  if (!pb.querySelector('.knob-ptr')) {
    const ticks = KNOB.map((k, i) => {
      const r = ((k.a - 90) * Math.PI) / 180;
      const [x1, y1, x2, y2] = [Math.cos(r) * 8.5, Math.sin(r) * 8.5, Math.cos(r) * 11, Math.sin(r) * 11].map((v) => v.toFixed(1));
      const guard = i === 3 ? `<rect class="knob-guard" x="${(x2 - 2.6).toFixed(1)}" y="${(y2 - 2.6).toFixed(1)}" width="5.2" height="5.2"></rect>` : '';
      return `<line class="knob-tick" data-i="${i}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"></line>${guard}`;
    }).join('');
    pb.innerHTML = `<svg class="knob-svg" viewBox="-13 -13 26 26" aria-hidden="true">${ticks}<polygon class="knob-body" points="2.9,-7 7,-2.9 7,2.9 2.9,7 -2.9,7 -7,2.9 -7,-2.9 -2.9,-7"></polygon><line class="knob-ptr" x1="0" y1="-1" x2="0" y2="-6"></line></svg><span class="dial-text"><small></small><b></b></span>`;
  }
  const k = KNOB.find((x) => x.id === perm.id) || KNOB[1];
  pb.querySelector('.knob-ptr').style.transform = `rotate(${k.a}deg)`;
  pb.querySelectorAll('.knob-tick').forEach((tk) => tk.classList.toggle('cur', Number(tk.dataset.i) === KNOB.indexOf(k)));
  pb.querySelector('.dial-text small').textContent = t('main.perm.caption');
  pb.querySelector('.dial-text b').textContent = perm.label;
  pb.className = `tool-btn perm-btn knob perm-${perm.id}`;
  pb.title = `${perm.help}\n${t('main.perm.knobHint')}`;
  pb.setAttribute('aria-label', `${t('main.perm.caption')}: ${perm.label}`);
}
function turnKnob(dir) {
  const s = hub.get(focusId);
  if (!s) return;
  const cur = knobTurn ? knobTurn.mode : s.permission || 'ask';
  // (GameMaster works with EDIT or FULL only: the knob stays on EDIT; FULL is behind the menu's safety cover)
  const steps = s.kind === 'gm' ? ['edit'] : ['read', 'ask', 'edit'];
  const i = steps.indexOf(cur);
  const mode = steps[i < 0 ? (dir > 0 ? 0 : 2) : (i + dir + steps.length) % steps.length];
  knobTurn = { id: s.id, mode };
  paintKnob(s);
  sfx.tick();
  clearTimeout(turnKnob.timer);
  turnKnob.timer = setTimeout(async () => {
    const turn = knobTurn;
    if (!turn || turn.id !== focusId) return;
    if (turn.mode !== (hub.get(turn.id) || {}).permission) await pickPermission(turn.mode);
    if (knobTurn === turn) knobTurn = null;
    const now = hub.get(focusId);
    if (now) paintKnob(now);
  }, 650);
}
function turnLever(dir) {
  const s = hub.get(focusId);
  if (!s) return;
  const cur = leverTurn ? leverTurn.level : orchLevel(s, orchConfig);
  // five notches: OFF · Ⅰ · Ⅱ · Ⅲ · SWARM
  const level = (cur + dir + 5) % 5;
  leverTurn = { id: s.id, level };
  updateOrchChip(s);
  sfx.tick();
  clearTimeout(turnLever.timer);
  turnLever.timer = setTimeout(async () => {
    const turn = leverTurn;
    if (!turn || turn.id !== focusId) return;
    if (turn.level !== orchLevel(hub.get(turn.id), orchConfig)) await pickOrch(orchPatch(turn.level));
    if (leverTurn === turn) leverTurn = null;
    const now = hub.get(focusId);
    if (now) updateOrchChip(now);
  }, 650);
}
// click = one notch; right-click / long press (touch) = the menu; arrow keys turn it too
function dial(btn, turn, openMenu) {
  let press = 0;
  let long = false;
  btn.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    long = false;
    press = setTimeout(() => {
      long = true;
      sfx.init();
      openMenu();
    }, 450);
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(ev, () => clearTimeout(press));
  btn.addEventListener('click', () => {
    sfx.init();
    if (long) {
      long = false;
      return;
    }
    turn(1);
  });
  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    sfx.init();
    openMenu();
  });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') turn(1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') turn(-1);
    else return;
    e.preventDefault();
  });
}
dial($('btn-perm'), turnKnob, () => permMenu.toggle(hub.get(focusId)));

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
  sfx.init();
  modelMenu.toggle(hub.get(focusId));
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
async function loadOrchConfig() {
  try {
    orchConfig = { ...orchConfig, ...(await api('GET', '/api/orchestrator/config')) };
  } catch {
    /* engine not there yet: defaults */
  }
  const s = hub.get(focusId);
  if (s) updateComposerMeta(s);
}

// the ⚔ PARTY chip + the SEND button follow the session's orchestrator mode
function updateOrchChip(s) {
  if (leverTurn && leverTurn.id !== s.id) leverTurn = null;
  // GameMaster has no PARTY lever: its turns are never a RAID or a Swarm (it starts those in other sessions); and no
  // folder button: its folder is fixed (server/gm/host.js)
  $('btn-orch').style.display = s.kind === 'gm' ? 'none' : '';
  $('btn-ws').style.display = s.kind === 'gm' ? 'none' : '';
  const lv = orchChip($('btn-orch'), s, orchConfig, leverTurn ? leverTurn.level : null);
  $('btn-orch').title = `${$('btn-orch').title.split('\n')[0]}\n${t('main.party.leverHint')}`;
  const send = $('btn-send');
  if (send.dataset.raid !== String(lv)) {
    send.dataset.raid = String(lv);
    if (lv) send.style.setProperty('--a', toVar(levelInfo(lv).color));
  }
  paintSendBtn();
  paintInputHint();
  renderQueue(s);
}

// SEND says what pressing it does now: SEND / RAID ▶, or, while the AI works, QUEUE (the prompt waits for the
// next turn). TELL NOW stands beside it only while the AI works and the session's agent can take a message in the
// middle of a turn (meta.canSteer); otherwise it is not shown (see sendWhileBusy).
function paintSendBtn() {
  const send = $('btn-send');
  const lv = Number(send.dataset.raid || 0);
  const key = busy ? 'busy' : `idle:${lv}`;
  if (send.dataset.shown !== key) {
    send.dataset.shown = key;
    send.innerHTML = busy ? `<span></span><small class="kb-only">Ctrl + ⏎</small>` : `${lv === SWARM.id ? 'SWARM ▶' : lv ? 'RAID ▶' : 'SEND'}<small class="kb-only">Ctrl + ⏎</small>`;
    if (busy) send.querySelector('span').textContent = t('main.queue.btn');
    send.title = busy ? t('main.queue.btnTitle') : '';
    send.classList.toggle('queue', busy);
    send.classList.toggle('raid', !busy && !!lv);
  }
  const s = hub.get(focusId);
  const steer = $('btn-steer');
  const show = busy && !REPLAY && !!s && !!s.canSteer;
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
  // during a RAID the button is ASK: the question goes to the session's own agent (the desk); during a Swarm it is
  // WRITE ON BOARD: "@B …" for agent B, no "@" for everyone (server/swarm/host.js post)
  const kind = s && (s.steerKind === 'desk' || s.steerKind === 'board') ? s.steerKind : 'steer';
  if (steer.dataset.kind !== kind) {
    steer.dataset.kind = kind;
    steer.querySelector('span').textContent = t(kind === 'desk' ? 'main.desk.btn' : kind === 'board' ? 'main.board.btn' : 'html.steer.label');
    steer.title = t(kind === 'desk' ? 'main.desk.btnTitle' : kind === 'board' ? 'main.board.btnTitle' : 'html.steer.title');
  }
}

// the input's hint: a computer gets the keys, a phone (html.is-mobile) only what is done by tapping. Painted on
// every session change (a character session's studio puts its own back on leaving) and when the layout changes.
// While the AI works it says that a prompt written now is queued (or told now, where the agent can take it)
function paintInputHint() {
  if (root.classList.contains('studio-mode')) return; // studio.js shows its own
  const raid = Number($('btn-send').dataset.raid || 0) > 0;
  const phone = mobile.on;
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
    $('input').placeholder = t(`main.input.busy${kind}${!rest && s && s.canSteer ? (s.steerKind === 'desk' ? 'Desk' : s.steerKind === 'board' ? 'Board' : 'Steer') : ''}`);
    return;
  }
  const fs0 = hub.get(focusId);
  if (fs0 && fs0.kind === 'gm') $('input').placeholder = t(phone ? 'gmaster.input.hintTouch' : 'gmaster.input.hint');
  else if (Number($('btn-send').dataset.raid || 0) === SWARM.id) $('input').placeholder = t(`party.input.swarm${kind}`);
  else $('input').placeholder = t(`${raid ? 'party' : 'html'}.input.placeholder${kind}`);
}

async function pickOrch(patch) {
  const id = focusId;
  if (!id) return;
  try {
    const meta = await api('PATCH', `/api/sessions/${id}`, { orch: patch });
    hub.upsert(meta);
    // checked before the workflow toast: GUILD's "Start a PARTY with this workflow" sends both in one patch
    if (patch.enabled && !(meta.orch && meta.orch.enabled)) {
      toast(t('party.toast.notSaved'), C.red);
      sfx.deny();
      return;
    }
    if (patch.workflowId !== undefined) {
      sfx.scroll('equip');
      toast(patch.workflowId ? t('party.toast.workflow', { id: patch.workflowId }) : t('party.toast.workflowNone'), C.mint);
      return;
    }
    if (patch.swarm !== undefined) {
      sfx.tick();
      return; // the Swarm's agents or models: the menu shows the new setting
    }
    const lv = orchLevel(meta, orchConfig);
    const r = $('btn-orch').getBoundingClientRect();
    if (lv) {
      const a = levelInfo(lv);
      const name = lv === SWARM.id ? a.name : `${a.roman} ${a.name}`;
      sfx.equip();
      sfx.cardSlam(2);
      fx.burst(r.left + r.width / 2, r.top, { count: 44, colors: [a.color, C.lemon, '#fff'], speed: 420, life: 0.7 });
      fx.ring(r.left + r.width / 2, r.top + r.height / 2, { color: a.color, radius: 200, width: 6, life: 0.5 });
      toast(t(lv === SWARM.id ? 'orch.swarm.toastOn' : 'party.toast.on', { mode: name }), a.color);
      quest(lv === SWARM.id ? '🐝' : '⚔', `PARTY MODE ${name}`, a.color);
    } else {
      sfx.tick();
      toast(t('party.toast.off'), C.dim);
      quest('○', t('party.toast.off'), C.dim);
    }
  } catch (err) {
    toast(err.message, C.red);
  }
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
  loadModels: () => api('GET', '/api/models').then((d) => d.models || []),
});
function toggleOrchMenu() {
  sfx.init();
  orchMenu.toggle(hub.get(focusId), orchConfig);
}
dial($('btn-orch'), turnLever, toggleOrchMenu);

function openPartyGate(gate, sessionId) {
  if (!gate) return;
  if (party.pendingGate && party.pendingGate.gateId === gate.gateId) {
    party.reopen(); // the same gate again (re-join): keep what you already arranged
    return;
  }
  const s = hub.get(sessionId || focusId);
  party.open(gate, { sessionId: sessionId || focusId, sessionModelRef: s && s.modelRef, workspace: s && s.workspace, demo: REPLAY });
  if (params.has('mini')) setTimeout(() => party.minimize(), 60); // dev: screenshots of the arena behind it
  quest('⚑', t('party.quest.gate', { n: (gate.tasks || []).length }), authOf(gate.authority).color);
}

async function fetchPartyGate(id) {
  try {
    const d = await api('GET', `/api/sessions/${id}/orch`);
    if (id === focusId && d && d.gate && d.gate.kind !== 'rules' && !party.pendingGate) openPartyGate(d.gate, id);
  } catch {
    /* the gate will come with the stream */
  }
}

// the review of the prohibition suggestions (web/js/rules-review.js): the session's gate on its first prompt
function openRulesReview(gate, sessionId) {
  if (!gate || REPLAY) return;
  if ((sessionId || focusId) !== focusId) return; // another session's: its card says "open"
  rulesReview.open(gate, { sessionId: sessionId || focusId });
  quest('📜', t('rules.tr.gate', { n: (gate.candidates || []).length }), '#e3c27a');
}
// say: the LOG button was pressed (tell when it is already over)
async function fetchRulesGate(id, say = false) {
  try {
    const d = await api('GET', `/api/sessions/${id}/orch`);
    if (id === focusId && d && d.gate && d.gate.kind === 'rules') openRulesReview(d.gate, id);
    else if (say) toast(t('rules.tr.gateGone'), C.dim);
  } catch {
    if (say) toast(t('rules.tr.gateGone'), C.dim);
  }
}

// formation (Ⅰ AUTO): show who was picked for a moment; needs the roster for the hero cards
async function playFormation(ev, T) {
  if (orchConfig.formationAnimation === false) return;
  const s = hub.get(T.sessionId);
  let roster = null;
  try {
    roster = await Promise.race([api('GET', `/api/orchestrator/roster?session=${encodeURIComponent(T.sessionId || '')}`), new Promise((r) => setTimeout(() => r(null), 700))]);
  } catch {
    roster = null;
  }
  if (turn !== T) return;
  party.formation(ev, { sessionModelRef: s && s.modelRef, roster: roster && { models: roster.models, profiles: roster.profiles, defaultWorker: roster.defaultWorker }, catalog: roster && roster.types, objective: (T.orch && T.orch.run.objective) || '', isolation: T.orch && T.orch.run.isolation });
}

// The planner's own transcript streams on its dispatch (p1, then p2… for a replan). Its words go
// on the WAR ROOM scroll, so planning shows real work. Best effort: when there is nothing to tap
// (yet), the scroll writes the objective's words and doodles.
async function tapPlanner(T, k = 1) {
  if (REPLAY || !T || !T.sessionId) return;
  if (T.plannerTap) T.plannerTap.abort();
  const ctl = new AbortController();
  T.plannerTap = ctl;
  const alive = () => turn === T && !ctl.signal.aborted && arena.pm && arena.pm.stage === 'plan';
  for (let tries = 0; tries < 60 && alive(); tries++) {
    let seen = false;
    try {
      await readSSE(`/api/sessions/${T.sessionId}/orch/dispatches/p${k}/stream?from=0`, {
        signal: ctl.signal,
        onEvent: (ev) => {
          if (ev.type === 'stream.idle') return;
          seen = true;
          if (turn === T && (ev.type === 'thinking.delta' || ev.type === 'text.delta')) arena.plannerDelta(ev.text);
        },
      });
    } catch {
      if (ctl.signal.aborted) return;
    }
    if (seen) {
      T.plannerK = k;
      return;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

const memberLabel = (T, id) => T.members[id] || id;

// live orchestrator events: quest log lines, sounds, PARTY SELECT, celebrations
function orchEvent(T, ev) {
  switch (ev.type) {
    case 'orch.start': {
      T.orch = { run: ev.run || {}, dispatches: {} };
      T.raid = true;
      const a = authOf((ev.run && ev.run.authority) || 2);
      quest('⚔', `RAID · ${a.roman} ${a.name} · ${{ serial: 'SERIAL', savepoint: 'SAVE POINT' }[ev.run && ev.run.isolation] || 'WORKTREE'}`, a.color);
      cutin.show('go', { stage: Number(root.dataset.tier || 0), text: 'RAID START' });
      if (!arena.pm) sfx.encounterStart('low'); // the party arena opens the WAR ROOM with its own sound
      tapPlanner(T);
      break;
    }
    case 'orch.plan':
      quest('🔮', `PLAN · ${(ev.tasks || []).length} tasks${ev.source && ev.source !== 'model' ? ` · ${ev.source}` : ''}`, C.grape);
      if (!arena.pm) sfx.scroll('equip'); // the arena deals the cards (a flick per card)
      if (T.plannerTap) T.plannerTap.abort(); // the plan is in: stop listening to the planner
      break;
    case 'orch.party':
      quest('⚔', `FORMATION · ${(ev.slots || []).length} heroes`, C.mint);
      playFormation(ev, T);
      break;
    case 'orch.party.request':
      openPartyGate(ev.gate, T.sessionId);
      break;
    case 'orch.party.resolved':
      party.resolved(ev.gateId, ev.action);
      if (ev.action === 'cancel') quest('■', 'RAID CANCELLED', C.dim);
      else if (ev.action === 'replan') {
        quest('🔮', 'REPLAN…', C.grape);
        tapPlanner(T, (T.plannerK || 1) + 1);
      }
      break;
    case 'orch.task':
      if (ev.status === 'dispatched') {
        quest(ev.attempt > 1 ? '↻' : '▶', `${ev.attempt > 1 ? `RETRY #${ev.attempt} · ` : ''}${memberLabel(T, ev.taskId)}`, ev.attempt > 1 ? C.orange : C.cyan);
        sfx.nodeRun();
      } else if (ev.status === 'blocked') quest('⛓', `${memberLabel(T, ev.taskId)} · BLOCKED`, C.dim);
      else if (ev.status === 'cancelled') quest('■', `${memberLabel(T, ev.taskId)} · CANCELLED`, C.dim);
      break;
    case 'orch.kernel.refused': {
      // the kernel refused an operation as it happened: the rule's shield (web/js/relics.js names the rule)
      const why = refusalText(ev.error);
      arena.shield(why);
      sfx.shield();
      quest('✗', t('main.kernel.refused', { op: ev.move, why }), C.mint);
      break;
    }
    case 'orch.kernel':
      // the Lean kernel checked every operation of this RAID (server/kernel/witness.js)
      if (ev.broken) quest('✗', `KERNEL · ${ev.broken}`, C.dim);
      else if (ev.rejected || ev.mismatches) {
        quest('✗', `KERNEL REJECT · ${ev.first ? `${ev.first.move} · ${ev.first.error}` : `${ev.mismatches} mismatch`}`, C.red);
        sfx.stuck();
      } else quest('✓', t('main.kernel.ok', { n: ev.checked, th: ev.theorems }), C.mint);
      break;
    case 'orch.dispatch.end':
      if (T.orch) T.orch.dispatches[ev.dispatchId] = ev;
      if (ev.outcome === 'timeout') quest('⏱', `${memberLabel(T, ev.taskId)} · TIMEOUT`, C.orange);
      break;
    case 'orch.review':
      quest('👁', 'REVIEW · JUDGE', C.grape);
      if (!arena.pm) sfx.scroll('open'); // the arena's judge knocks the gavel
      break;
    case 'orch.verdict': {
      const score = ev.score != null ? ` ${Math.round(ev.score * 100)}` : '';
      quest(ev.success ? '✓' : '✗', `VERDICT ${memberLabel(T, ev.taskId)}${score}`, ev.success ? C.mint : C.red);
      // party mode: the judge stamps each lane in turn and the coins drop there
      if (!arena.pm) {
        sfx.stamp(!!ev.success);
        if (ev.success) reward(5 * econ.effect('dividend'), 'raid', true);
      }
      break;
    }
    case 'orch.merge': {
      const st = ev.status;
      if (st === 'pending') quest('⛙', 'MERGE TITAN', '#4fd8ff');
      else if (st === 'merged' || st === 'written') {
        // written: a SAVE POINT's files went back into the folder (a folder that is not a git repository)
        const sub = st === 'written' ? `${ev.n || 0} FILES` : ev.commit ? String(ev.commit).slice(0, 7) : '';
        quest('⛙', `${st === 'written' ? 'WRITTEN BACK' : 'MERGED'}${sub ? ` · ${sub}` : ''}`, C.mint);
        if (!arena.pm) {
          // party mode: the MERGE TITAN shatters (sound, celebration and loot come from the arena)
          sfx.chestOpen();
          celebrate(3, 'MERGED!', { kind: 'raid', color: '#4fd8ff', sub });
          reward(15 * econ.effect('dividend'), 'raid', true);
        }
      } else if (st === 'kept') quest('💾', 'SAVE POINT · KEPT', C.orange);
      else if (st === 'conflict') quest('⚠', `MERGE CONFLICT · ${(ev.conflicts || []).map((c) => c.taskId).join(', ')}`, C.orange);
      else if (st === 'denied') quest('↯', 'MERGE DENIED', C.cyan);
      else if (st === 'blocked-dirty') quest('⚠', t('party.quest.dirty'), C.orange);
      else if (st === 'failed') quest('✗', 'MERGE FAILED', C.red);
      break;
    }
    case 'orch.end': {
      if (T.plannerTap) T.plannerTap.abort();
      const s = ev.summary || {};
      const tasks = s.tasks || [];
      const ok = tasks.filter((x) => (x.verdict ? x.verdict.success : x.status === 'completed')).length;
      quest('★', `RAID REPORT · ✓${ok} ✗${tasks.length - ok}`, ok === tasks.length ? C.lemon : C.orange);
      if (tasks.length && ok === tasks.length) cutin.show('win', { stage: Number(root.dataset.tier || 0), text: 'RAID CLEAR' });
      else if (tasks.length && !ok) cutin.show('oops', { stage: Number(root.dataset.tier || 0), text: 'RAID FAILED' });
      raidRankUps(T, s.statsDelta || []);
      break;
    }
    default:
      break;
  }
}

// a hero ranked up in the RAID: the loudest moment of the report
function raidRankUps(T, deltas) {
  const ups = deltas.filter((d) => d.before && d.after && rankUp(d.before.rank || '?', d.after.rank || '?'));
  if (!ups.length) return;
  const ORDER = { '?': 0, D: 1, C: 2, B: 3, A: 4, S: 5 };
  ups.sort((a, b) => ORDER[b.after.rank] - ORDER[a.after.rank]);
  const best = ups[0];
  const tp = typeInfo(best.type);
  for (const d of ups) quest('⬆', `RANK UP · ${d.label || d.modelRef} ${typeInfo(d.type).icon} ${d.before.rank} → ${d.after.rank}`, RANK_COLORS[d.after.rank] || C.lemon);
  const big = best.after.rank === 'S' || best.after.rank === 'A';
  T.holdFinale = 2200;
  celebrate(big ? 4 : 3, best.after.rank === 'S' ? 'S RANK HERO!!' : 'RANK UP!', {
    kind: 'rank',
    color: RANK_COLORS[best.after.rank] || C.lemon,
    sub: `${best.label || best.modelRef} · ${tp.icon} ${typeLabel(tp)} ${best.before.rank} → ${best.after.rank}${ups.length > 1 ? `  +${ups.length - 1}` : ''}`,
  });
}

// a workflow card member (= a RAID task) → its worker's transcript
function openWorkerFromMember(m) {
  const card = m.closest('.wf');
  const label = (m.querySelector('.ml') || m).textContent;
  const first = label.split(' ')[0];
  const T = turn;
  const live = !!(T && T.sessionId === focusId && T.view.root.contains(m));
  const end = T && T.orch && T.orch.dispatches[m.dataset.did];
  const info = {
    sessionId: focusId,
    runId: card ? card.dataset.run : '',
    dispatchId: m.dataset.did,
    taskId: m.dataset.m,
    label,
    icon: /[\w]/.test(first) ? '⚔' : first,
    status: m.dataset.s || 'running',
    attempt: Number(m.dataset.attempt) || 1,
    live: live && m.dataset.s !== 'done' && m.dataset.s !== 'failed',
    tokens: end && end.tokens,
    ms: end && end.ms,
  };
  if (card && card.dataset.demo) info.events = PARTY_DEMO.workerEvents();
  sfx.init();
  workerLog.open(info);
}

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
  } else toast(t('main.toast.archived', { title: s.title }), C.dim);
  sfx.tick();
  if (id === focusId) {
    const next = open[i + 1] || open[i - 1];
    if (next && next.id !== id) focusSession(next.id);
    else {
      focusId = null;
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
  if (id === focusId) {
    focusId = null;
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
  quest(st.glyph || '•', msg, st.color);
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

function onSessionChange(meta, prev, initial) {
  bar.render();
  switcher.refresh();
  updateBadge();
  paintGmKids(); // GameMaster on screen: the line of how its sessions are doing
  paintGmButton();
  if (meta.id === focusId) paintCrewSoon(); // a new turn on screen leaves the RAID's line behind
  xboss.sync({ quiet: initial }); // before the alert below: a card takes the place of its toast and sound
  gmCards.sync({ quiet: initial }); // GameMaster's chat on screen: its sessions' waiting items as cards there
  gmTodo.sync(); // its TODO tab: what waits, what runs, what is put off
  if (meta.id === focusId) applySessionIdentity(meta);
  if (meta.id === focusId) smithUI.sync(meta); // a skill session waiting on "install it?"
  if (meta.id === focusId) paintGmNote(); // GameMaster's lines on this session's BOSS (boss_note)
  // the model changed: the skill candidates' "made by" line follows
  if (meta.id === focusId && prev && (prev.modelLabel !== meta.modelLabel || prev.effort !== meta.effort)) transcript.repaintSkillCandidates();
  // the session on screen runs a turn this page does not follow: it began elsewhere (the phone, another tab)
  if (meta.id === focusId && !REPLAY && !turn && isRunning(meta) && sendingTo !== meta.id && focusLoading !== meta.id) joinElsewhere(meta.id);
  if (initial || !prev || prev.state === meta.state) return;
  if (meta.id === focusId && !document.hidden) return; // you're looking right at it
  if (meta.state === 'blocked' && !gmCards.inChat(meta)) sessionAlert('blocked', meta); // (in GameMaster's chat: its card came with a sound)
  // (a LOOT card in GameMaster's chat came with its own sound: no second alert for it)
  else if ((meta.state === 'done' || meta.state === 'error') && isRunning(prev) && !(meta.lootDue && gmCards.inChat(meta))) sessionAlert(meta.state, meta);
}

// GameMaster on screen: one line above its input, how the sessions it made or watches are doing ("子 3: 作業中 1 ·
// 待ち 1"); pressing it opens SESSION SELECT. Elsewhere the line is not there
function paintGmKids() {
  paintGmHeld();
  const s = hub.get(focusId);
  let el = $('gmaster-kids');
  const text = s && s.kind === 'gm' ? kidsLine(hub) : '';
  if (!text) {
    if (el && !el.hidden) {
      el.hidden = true;
      pushPrompt();
    }
    return;
  }
  if (!el) {
    el = document.createElement('button');
    el.type = 'button';
    el.id = 'gmaster-kids';
    el.className = 'gmaster-kids';
    el.addEventListener('click', () => switcher.open());
    const q = $('queue-list');
    if (q && q.parentNode) q.parentNode.insertBefore(el, q);
    else return;
  }
  el.hidden = false;
  el.innerHTML = `${ic('gm')}<span></span>`;
  el.querySelector('span').textContent = text;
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
    if (el && !el.hidden) {
      el.hidden = true;
      pushPrompt();
    }
    return;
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
    else return;
  }
  el.hidden = false;
  el.querySelector('.gmaster-held-txt').textContent = text;
  el.title = text;
  const go = el.querySelector('.gmaster-held-now');
  go.textContent = t('gmaster.held.now');
  go.title = t('gmaster.held.nowTitle');
  const on = el.querySelector('.gmaster-held-on');
  on.hidden = !(s.gm && s.gm.held === 'usage');
  on.textContent = t('gmaster.held.turnOn');
  on.title = t('gmaster.held.turnOnTitle');
  pushPrompt();
}

// The crew of the LOG's newest turn (a RAID's workers, a Swarm's agents: transcript.js AssistantView.crew): one line
// above the input in the look of GameMaster's line ("RAID 3: 作業中 2 · 完了 1"), which opens the list of them
// (web/js/crew.js); picking one opens its log. Shown while that turn is the newest on the page: during the RAID, and
// after it until another turn starts. No new tab
const crewMenu = new CrewMenu({ onOpen: (m, c) => openCrewMember(m, c) });
let crewView = null; // the turn's view whose crew the line counts
let crewQueued = false;
transcript.crewChanged = (v) => {
  if (v === transcript.view) paintCrewSoon();
};
function paintCrewSoon() {
  if (crewQueued) return;
  crewQueued = true;
  requestAnimationFrame(() => {
    crewQueued = false;
    paintCrew();
  });
}
function paintCrew() {
  const s = hub.get(focusId);
  const v = transcript.view;
  const crew = s && s.kind !== 'gm' && v && v.root.isConnected && v.crew ? v.crew : null;
  const text = crew ? crewLine(crew) : '';
  let el = $('crew-line');
  if (!text) {
    crewView = null;
    if (crewMenu.isOpen) crewMenu.close();
    if (el && !el.hidden) {
      el.hidden = true;
      pushPrompt();
    }
    return;
  }
  crewView = v;
  if (!el) {
    el = document.createElement('button');
    el.type = 'button';
    el.id = 'crew-line';
    el.className = 'gmaster-kids crew-line';
    el.setAttribute('aria-haspopup', 'menu');
    el.addEventListener('click', () => {
      sfx.init();
      if (crewView) crewMenu.toggle(crewView, el);
    });
    const q = $('queue-list');
    if (q && q.parentNode) q.parentNode.insertBefore(el, q);
    else return;
  }
  const key = `${crew.kind}|${text}`;
  const shown = !el.hidden;
  el.hidden = false;
  if (el.dataset.key !== key) {
    el.dataset.key = key;
    el.innerHTML = `${ic(crew.kind === 'swarm' ? '🐝' : '⚔')}<span></span>`;
    el.querySelector('span').textContent = text;
    el.title = t('main.crew.title');
  }
  if (!shown) pushPrompt();
  crewMenu.refresh(v);
}
// a crew member picked in the list: its log, as a task in the RAID card (openWorkerFromMember) or an agent's name in a
// Swarm's card opens it
function openCrewMember(m, c) {
  const T = turn;
  const live = !!(T && T.sessionId === focusId && T.view === crewView && busy);
  sfx.init();
  if (c.kind === 'swarm') {
    workerLog.open({ sessionId: focusId, runId: c.runId, agent: m.id, label: `🐝 ${m.id}`, model: m.model || '', icon: '🐝', live, status: m.status });
    return;
  }
  const first = String(m.label || '').split(' ')[0];
  const end = T && T.orch && T.orch.dispatches[m.did];
  workerLog.open({
    sessionId: focusId,
    runId: c.runId,
    dispatchId: m.did,
    taskId: m.id,
    label: m.label || m.id,
    icon: /[\w]/.test(first) ? '⚔' : first,
    status: m.status,
    attempt: m.attempt || 1,
    live: live && m.status === 'running',
    tokens: end && end.tokens,
    ms: m.ms != null ? m.ms : end && end.ms,
  });
}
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

const hub = new SessionHub({
  onChange: (meta, prev, initial) => onSessionChange(meta, prev, initial),
  onBattle: (v) => onBattle(v),
  onRemove: (id) => {
    bar.render();
    switcher.refresh();
    updateBadge();
    xboss.sync();
    if (id === focusId) {
      focusId = null;
      const next = hub.open()[0];
      if (next) focusSession(next.id);
    }
  },
  onStatus: (online) => {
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
    // a notice line in GameMaster's chat while it does not run (a skill candidate): drawn now when its LOG is on screen
    if (ev.type === 'gm.notice') {
      if (ev.sessionId === focusId && !focusLoading) transcript.addGmNotice(ev);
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
const bar = new SessionBar($('sessions'), {
  hub,
  focused: () => focusId,
  onSelect: (id) => focusSession(id),
  onNew: () => newSession(),
  onClose: (id) => closeSession(id),
  onRename: (id, title) => renameSession(id, title),
  onSwitcher: () => switcher.open(),
  onJump: () => jumpAttention(),
  hasDraft: (id) => drafts.has(id),
  onGm: () => gmUi.open(),
  onGmMenu: (anchor) => gmUi.menu(anchor),
});
// (on a phone a pick turns to the LOG page, as a pick in the MENU does: mobile.js. GameMaster's row too, once it
// exists; before, it opens its start screen and stays, as "+ NEW" does)
const switcher = new Switcher($('switcher'), {
  hub,
  focused: () => focusId,
  onSelect: (id) => {
    if (mobile.on) mobile.go(1);
    focusSession(id);
  },
  onRename: (id, title) => renameSession(id, title),
  onArchive: (id, archived) => archiveSession(id, archived),
  onDelete: (id) => deleteSession(id),
  onNew: () => newSession(),
  hasDraft: (id) => drafts.has(id),
  onGm: () => {
    if (mobile.on && hub.gm()) mobile.go(1);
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
// GameMaster's TODO: the right column's TODO | LOG tabs on its page (gm-todo.js)
const gmTodo = new GmTodo({
  hub,
  focused: () => focusId,
  open: (id) => {
    if (mobile.on) mobile.go(1, false);
    focusSession(id);
  },
  cards: gmCards,
  bossOf: (ev) => bossOf(ev),
  toolShown: (tool) => toolShown(tool),
  toLog: () => mobile.on && mobile.go(1, false),
  toast: (text) => toast(text, C.red),
  wakeNow: () => gmUi.wakeNow(),
  // an item's words pressed: it goes on GameMaster's input as a tag (attachments.js addTodo). A phone goes to the
  // LOG page, where the input is, so the tag shows at once
  pickTodo: (x) => {
    const r = attachments.addTodo(x);
    if (r === 'there') toast(t('gmaster.todo.tag.there'), C.cyan);
    else if (r === 'full') toast(t('gmaster.todo.tag.full'), C.red);
    if (mobile.on) mobile.go(1, false);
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

// ── shop ──────────────────────────────────────────────────────────────
// Every line says what the upgrade is for first: "now → after buying", or at MAX "now (MAX)" (economy.js
// upgradeLine). Four groups, each header with its effects together and how many can be bought now; a header opens and
// closes its group (kept on this device). The order never moves. Buying asks the server (economy.js buy): the button
// says … until it answers; bought on another device first, or not enough Cr, it says so and shows the SHOP again.
// dev: ?econ=max shows every upgrade at its top (display only: nothing is bought)
const SHOP_OPEN_KEY = 'crunch:shop-open';
const DEV_ECON_MAX = params.get('econ') === 'max';
let shopOpen = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(SHOP_OPEN_KEY) || 'null');
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
})();
let shopBusy = null; // the upgrade being bought now
let shopKey = '';
let shopHold = null; // a held buy button (shopHoldStart): { u, btn, row, n, spent, down, busy, release, timer }
let shopHoldEndAt = 0;
const shopLvl = (u) => (DEV_ECON_MAX ? (Number.isFinite(u.max) ? u.max : 30) : econ.lvl(u.id));
const shopCan = (u) => !DEV_ECON_MAX && shopLvl(u) < u.max && econ.dopa >= econ.cost(u.id);
// a group whose upgrades are all at MAX starts closed, with ALL MAX on its header. Opened while all at MAX, it is kept
// open as 'max' (a group opened before it was all at MAX still starts closed once it is)
function shopGroupOf(g) {
  const ups = UPGRADES.filter((u) => u.group === g);
  const allMax = ups.every((u) => shopLvl(u) >= u.max);
  const buyable = ups.filter(shopCan).length;
  const kept = shopOpen && g in shopOpen ? shopOpen[g] : undefined;
  const open = allMax ? kept === 'max' : kept !== undefined ? !!kept : buyable > 0 || !shopOpen;
  return { ups, allMax, buyable, open };
}
function renderShop(force = false) {
  // a held button keeps its row: only the numbers change (a new row under the finger would end the hold)
  if (shopHold) return shopHoldPaint();
  const list = $('shop-list');
  const lineOpts = { lastScore, dividend: econ.effect('dividend') };
  const key = JSON.stringify([UPGRADES.map((u) => [shopLvl(u), shopCan(u)]), shopBusy, hub.online, shopOpen, lineOpts]);
  if (!force && key === shopKey) return;
  shopKey = key;
  list.innerHTML = '';
  for (const g of GROUPS) {
    const G = shopGroupOf(g);
    const head = document.createElement('button');
    head.type = 'button';
    head.className = `up-group${G.open ? ' open' : ''}${G.allMax ? ' all-max' : ''}`;
    head.dataset.group = g;
    head.setAttribute('aria-expanded', String(G.open));
    head.title = t('eco.group.title');
    head.innerHTML = `<span class="ug-arrow">${G.open ? '▾' : '▸'}</span><b class="ug-name"></b><small class="ug-sum"></small><i class="ug-buy"></i>`;
    head.querySelector('.ug-name').textContent = t(`eco.group.${g}`);
    fillShopHead(head, g, lineOpts);
    head.addEventListener('click', () => {
      shopOpen = { ...(shopOpen || Object.fromEntries(GROUPS.map((x) => [x, UPGRADES.some((u) => u.group === x && shopCan(u))]))), [g]: G.open ? false : G.allMax ? 'max' : true };
      try {
        localStorage.setItem(SHOP_OPEN_KEY, JSON.stringify(shopOpen));
      } catch {
        /* kept for this page only */
      }
      sfx.tick();
      renderShop(true);
    });
    list.appendChild(head);
    if (!G.open) continue;
    for (const u of G.ups) list.appendChild(shopRow(u, lineOpts));
  }
}

// a group header's numbers: its effects together, and how many can be bought now (or ALL MAX)
function fillShopHead(head, g, lineOpts) {
  const G = shopGroupOf(g);
  const sum = G.ups.map((u) => {
    const lv = shopLvl(u);
    if (u.kind === 'pow') return t('eco.sum.payout', { p: u.value(lv).toFixed(2) });
    return `${t(`eco.what.${u.id}`)} ${showValue(u, u.value(lv), lineOpts)}`;
  });
  head.querySelector('.ug-sum').textContent = sum.join(' · ');
  const tag = head.querySelector('.ug-buy');
  tag.classList.toggle('ug-max', G.allMax);
  tag.textContent = G.allMax ? 'ALL MAX' : G.buyable ? `◆ ${G.buyable}` : '';
  tag.title = G.allMax ? t('eco.group.allMax') : G.buyable ? t('eco.buyable', { n: G.buyable }) : '';
}

function shopRow(u, lineOpts) {
  const row = document.createElement('div');
  row.className = 'up';
  row.dataset.id = u.id;
  row.innerHTML = `
      <div class="up-ico">${u.icon}</div>
      <div class="up-main"><div class="up-name">${u.name} <span class="up-lv"></span></div><div class="up-desc"></div></div>
      <button class="up-buy" type="button"></button>`;
  fillShopRow(row, u, lineOpts);
  bindShopHold(row.querySelector('.up-buy'), u);
  return row;
}

// a row's numbers. The held button is never disabled while held (a disabled button gets no "released" event)
function fillShopRow(row, u, lineOpts) {
  const lvl = shopLvl(u);
  const maxed = lvl >= u.max;
  const cost = DEV_ECON_MAX ? costOf({ [u.id]: lvl }, u.id) : econ.cost(u.id);
  const held = shopHold && shopHold.u === u;
  row.classList.toggle('can', shopCan(u));
  row.querySelector('.up-lv').textContent = `LV ${fmt(lvl)}${Number.isFinite(u.max) ? `/${u.max}` : ''}`;
  row.querySelector('.up-desc').textContent = upgradeLine(u, lvl, lineOpts);
  const btn = row.querySelector('.up-buy');
  btn.textContent = maxed ? 'MAX' : shopBusy === u.id && !held ? '…' : `◆ ${fmtBig(cost)}`;
  btn.disabled = !held && (DEV_ECON_MAX || maxed || (!!shopBusy && shopBusy !== u.id) || econ.dopa < cost || !hub.online);
  btn.title = !hub.online && !maxed ? t('main.shop.err.offline') : maxed ? '' : t('main.shop.holdHint');
}

// ── holding a buy button: one purchase at once, then more and more often while it is held ──
// The pace is economy.js holdDelay (0.42 s after the first, each gap 0.78 times the one before, down to 0.05 s), and a
// purchase is never sent before the server answered the last one: the server alone decides each one (economy.js buy).
// It stops on: release, the pointer leaving the button, not enough Cr, MAX, no connection, or another device buying the
// same upgrade first (changed). After it stops: "Tap Power +12 LV" once, with the reason when it was not a release.
const SHOP_STOPS = ['cr', 'max', 'offline', 'changed', 'leave'];
const SHOP_PENTA = [0, 2, 4, 7, 9];
const SHOP_KEYS = new Set([' ', 'Enter']);

// How far (CSS px) the pointer may go outside the held button's box before the hold stops. The held button moves 2 px
// (.up-buy.holding), so a press at its edge is never "outside" because of that.
const SHOP_LEAVE_PX = 12;
function bindShopHold(btn, u) {
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || btn.disabled) return;
    e.preventDefault(); // no text selection, no focus jump
    // The button keeps the pointer until it is released (mouse and touch alike), and leaving is measured from the
    // pointer's own moves (pointermove below). The browser's boundary events were not enough: the held button moves
    // 2 px, so a press at its top-left edge was "outside" at once, and a page shown at an emulated pixel ratio sent a
    // pointerleave at a wrong place after a screenshot (the trailer's 4K recording)
    try {
      btn.setPointerCapture(e.pointerId);
    } catch {
      /* no capture: pointerleave below stops it */
    }
    shopHoldStart(u, btn);
  });
  btn.addEventListener('pointermove', (e) => {
    if (!shopHold || shopHold.btn !== btn || !shopHold.down) return;
    const r = btn.getBoundingClientRect();
    const out = Math.max(r.left - e.clientX, e.clientX - r.right, r.top - e.clientY, e.clientY - r.bottom);
    if (out > SHOP_LEAVE_PX) shopHoldRelease('leave');
  });
  btn.addEventListener('pointerup', () => shopHoldRelease('release'));
  // only when the pointer is not captured (a captured one gets its pointerleave after the release)
  btn.addEventListener('pointerleave', (e) => {
    if (!btn.hasPointerCapture(e.pointerId)) shopHoldRelease('leave');
  });
  btn.addEventListener('lostpointercapture', () => shopHoldRelease('leave'));
  btn.addEventListener('pointercancel', () => shopHoldRelease('leave'));
  btn.addEventListener('contextmenu', (e) => e.preventDefault()); // a long press opens no menu
  btn.addEventListener('keydown', (e) => {
    if (!SHOP_KEYS.has(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat && !btn.disabled) shopHoldStart(u, btn);
  });
  btn.addEventListener('keyup', (e) => {
    if (!SHOP_KEYS.has(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    shopHoldRelease('release');
  });
  btn.addEventListener('blur', () => shopHoldRelease('leave'));
  // a click with no press before it (an assistive tool): one purchase
  btn.addEventListener('click', () => {
    if (shopHold || btn.disabled || performance.now() - shopHoldEndAt < 600) return;
    shopHoldStart(u, btn);
    shopHoldRelease('release');
  });
}

function shopHoldStart(u, btn) {
  if (shopHold || DEV_ECON_MAX) return;
  shopHold = { u, btn, row: btn.closest('.up'), n: 0, spent: 0, down: true, busy: false, release: null, timer: 0 };
  btn.classList.add('holding');
  shopHoldStep();
}

function shopHoldRelease(why) {
  const H = shopHold;
  if (!H || !H.down) return;
  H.down = false;
  H.release = why;
  if (!H.busy) shopHoldEnd(why);
}

async function shopHoldStep() {
  const H = shopHold;
  if (!H) return;
  H.timer = 0;
  if (!H.down) return shopHoldEnd(H.release || 'release');
  const u = H.u;
  const stop = !hub.online ? 'offline' : econ.maxed(u.id) ? 'max' : econ.dopa < econ.cost(u.id) ? 'cr' : null;
  if (stop) return shopHoldEnd(stop);
  const cost = econ.cost(u.id);
  const sent = performance.now();
  H.busy = true;
  shopBusy = u.id;
  const res = await econ.buy(u.id);
  H.busy = false;
  if (shopHold !== H) return;
  if (!res.ok) return shopHoldEnd(['cr', 'max', 'offline'].includes(res.error) ? res.error : 'changed');
  H.n++;
  H.spent += cost;
  shopBoughtFx(H);
  shopHoldPaint();
  refreshShopBadge();
  if (!H.down) return shopHoldEnd(H.release || 'release');
  H.timer = setTimeout(shopHoldStep, Math.max(0, holdDelay(H.n) - (performance.now() - sent)));
}

// one purchase of a hold: a note that climbs a pentatonic step with every purchase, on a Shepard ladder (sfx.shepard,
// like the typing sound): it seems to rise forever but never gets shrill. A 5th joins at the 10th purchase, a 3rd at
// the 25th. A burst and the count so far ("+1 LV", "+2 LV" …) at the button. CALM / reduced motion: the note and the
// row's flash only
function shopBoughtFx(H) {
  const step = Math.min(24, H.n - 1); // the size of the burst and the count
  const k = H.n - 1;
  const semi = Math.floor(k / 5) * 12 + SHOP_PENTA[k % 5] + 10; // + 10: starts on G, as the first purchase
  if (H.n === 1) sfx.purchase();
  else {
    const harmony = H.n >= 25 ? 2 : H.n >= 10 ? 1 : 0;
    sfx.shepard({ step: semi, type: 'triangle', dur: 0.09, vol: 0.035, harmony });
    sfx.shepard({ step: semi, t: 0.03, dur: 0.14, vol: 0.016 });
  }
  if (H.row) {
    H.row.classList.remove('bought');
    void H.row.offsetWidth;
    H.row.classList.add('bought');
  }
  if (calmFx() || !H.btn.isConnected) return;
  const r = H.btn.getBoundingClientRect();
  const x = r.left + r.width / 2;
  fx.burst(x, r.top + r.height / 2, { count: 12 + Math.min(28, H.n * 2), colors: [C.lemon, C.mint, C.pink], speed: 240 + step * 12, life: 0.55 });
  fx.text(x, r.top - 6, `+${fmt(H.n)} LV`, { color: C.mint, size: 13 + Math.min(9, step * 0.5) });
}

// the held row and its group header, written again in place
function shopHoldPaint() {
  const H = shopHold;
  if (!H || !H.row || !H.row.isConnected) return;
  const lineOpts = { lastScore, dividend: econ.effect('dividend') };
  fillShopRow(H.row, H.u, lineOpts);
  const head = $('shop-list').querySelector(`.up-group[data-group="${H.u.group}"]`);
  if (head) fillShopHead(head, H.u.group, lineOpts);
}

function shopHoldEnd(why) {
  const H = shopHold;
  if (!H) return;
  clearTimeout(H.timer);
  shopHold = null;
  shopBusy = null;
  shopHoldEndAt = performance.now();
  H.btn.classList.remove('holding');
  const name = H.u.name;
  const stopped = SHOP_STOPS.includes(why) ? why : null; // null: released
  if (!H.n) {
    // nothing bought: what stopped it, as before
    if (stopped && stopped !== 'leave') {
      sfx.deny();
      toast(t(`main.shop.err.${stopped}`), stopped === 'changed' ? C.cyan : C.red);
    }
  } else {
    const r = H.btn.isConnected ? H.btn.getBoundingClientRect() : null;
    if (H.n === 1 && !stopped) {
      if (r && !calmFx()) fx.text(r.left + r.width / 2, r.top - 8, `${name} UP!`, { color: C.mint, size: 18 });
    } else {
      const sum = t('main.shop.held', { name, n: fmt(H.n), cr: fmtBig(H.spent) });
      if (r && !calmFx()) {
        fx.burst(r.left + r.width / 2, r.top + r.height / 2, { count: 40 + Math.min(60, H.n * 3), colors: [C.lemon, C.mint, C.pink, '#fff'], speed: 380, life: 0.8 });
        fx.text(r.left + r.width / 2, r.top - 22, `${name} +${fmt(H.n)} LV`, { color: C.lemon, size: 20 });
      }
      if (H.n > 1) {
        sfx.tone({ f: 1046, type: 'triangle', dur: 0.12, vol: 0.06, wet: 0.3 });
        sfx.tone({ t: 0.09, f: 1568, type: 'triangle', dur: 0.3, vol: 0.06, wet: 0.45 });
      }
      toast(stopped ? `${sum} · ${t(`main.shop.stop.${stopped}`)}` : sum, stopped === 'changed' ? C.cyan : stopped && stopped !== 'leave' ? C.lemon : C.mint);
    }
  }
  renderShop(true);
  refreshShopBadge();
}

// RECORDS → STATS (written again only when a number changed)
let statsKey = '';
function renderStats() {
  const s = econ.stats;
  const rows = [
    ['KEYS', fmt(s.keys)],
    ['LINES', fmt(s.lines)],
    ['BEST COMBO', fmt(s.bestCombo)],
    ['BEST MULT', `x${(s.bestMult || 1).toFixed(2)}`],
    ['BEST STREAK', `${fmt(econ.streak.best || 0)}${econ.streakNow() ? ` · NOW ${econ.streakNow()}` : ''}`],
    ['CRITS', fmt(s.crits)],
    ['TURNS', fmt(s.turns)],
    ['TOOLS', fmt(s.tools)],
    ['TOKENS', `${fmtBig(s.tokensIn)} in / ${fmtBig(s.tokensOut)} out`],
    ['LIFETIME', `◆ ${fmtBig(econ.lifetime)}`],
    // the best of every shared battle (server/progress.js records)
    ['BEST BATTLE', `×${fmtMult(econ.records.battle || 1)}`],
    ['BEST BATTLE COMBO', fmtBig(econ.records.combo || 0)],
    ['MOST AT ONCE', fmt(econ.records.parallel || 0)],
    ['LONGEST RAINBOW', durText(econ.records.rainbow || 0)],
    ['LONGEST BATTLE', durText(econ.records.marathon || 0)],
    // the idle ARENA's games (server/casino.js)
    ['BEST DOUBLE UP', econ.records.doubleUp ? `×${fmtBig(2 ** econ.records.doubleUp)} · ${t('main.goal.unit.wins', { n: fmt(econ.records.doubleUp) })}` : '—'],
    ['TABLE CLEAR', fmt(econ.records.tableClears || 0)],
    ['MOST Cr HELD', `◆ ${fmtBig(econ.records.peakCr || 0)}`], // the idle ARENA's games bet up to it (server/progress.js)
  ]
    .map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`)
    .join('');
  if (rows === statsKey) return;
  statsKey = rows;
  $('rec-stats').innerHTML = rows;
}

// RECORDS → TOOL DEX: each tool is a card that levels up with use; the bar shows the way to the next star
// (written again only when a card changed)
let dexKey = '';
function renderDex() {
  const dex = $('rec-dex');
  const key = JSON.stringify(econ.cards);
  if (key === dexKey && dex.childElementCount) return;
  dexKey = key;
  const names = Object.keys(econ.cards).sort((a, b) => rarityOf(b).tier - rarityOf(a).tier || econ.cards[b].uses - econ.cards[a].uses);
  if (!names.length) {
    dex.innerHTML = `<div class="dex-empty">${t('main.dex.empty')}</div>`;
    return;
  }
  dex.innerHTML = '';
  for (const name of names) {
    const c = econ.cards[name];
    const r = rarityOf(name);
    const lvl = cardLevel(c.uses);
    const prev = CARD_LEVELS[lvl - 1] || 0;
    const next = CARD_LEVELS[lvl];
    const frac = next ? (c.uses - prev) / (next - prev) : 1;
    const tile = document.createElement('div');
    tile.className = 'dex-card';
    tile.style.setProperty('--rar', toVar(r.color));
    tile.innerHTML = `
      <div class="dex-top"><span class="dex-ico">${r.icon}</span><span class="dex-rar">${r.label}</span></div>
      <div class="dex-name"></div>
      <div class="dex-stars">${'★'.repeat(lvl)}<span>${'☆'.repeat(Math.max(0, CARD_LEVELS.length - lvl))}</span></div>
      <div class="dex-bar"><i style="transform:scaleX(${frac.toFixed(3)})"></i></div>
      <div class="dex-meta">${fmt(c.uses)} uses · ${next ? `next ★ at ${next}` : 'MAX'} · ✓${fmt(c.ok)} ✗${fmt(c.fail)}</div>`;
    tile.querySelector('.dex-name').textContent = name;
    dex.appendChild(tile);
  }
}

function refreshShopBadge() {
  const affordable = UPGRADES.some((u) => !econ.maxed(u.id) && econ.dopa >= econ.cost(u.id));
  $('btn-shop').classList.toggle('has-deal', affordable);
}

function openShop(open) {
  const m = $('shop');
  m.hidden = !open;
  if (open) {
    renderShop(true);
    sfx.tick();
  } else focusInput();
}

// RECORDS (the button next to the SHOP): GOALS, STATS and TOOL DEX, one page at a time. Only the page in sight is
// written; the tab of TOOL DEX shows how many cards there are
const REC_PAGES = ['goals', 'stats', 'dex'];
let recPage = 'goals';
function renderRecords() {
  for (const b of document.querySelectorAll('#records .rec-tab')) {
    const on = b.dataset.page === recPage;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  }
  for (const p of document.querySelectorAll('#records .rec-page')) p.hidden = p.dataset.page !== recPage;
  $('dex-count').textContent = fmt(Object.keys(econ.cards).length);
  if (recPage === 'goals') renderGoals();
  else if (recPage === 'stats') renderStats();
  else renderDex();
}

function openRecords(open, page = '') {
  $('records').hidden = !open;
  if (open) {
    if (REC_PAGES.includes(page)) recPage = page;
    renderRecords();
    sfx.tick();
  } else focusInput();
}

// this browser's record from before it moved to the server: sent once (choice A: the larger record is used), and
// kept where it was (economy.js importOld)
async function importOldSave() {
  const r = await econ.importOld();
  if (!r) return;
  quest('◆', t(r.used ? 'main.progress.imported' : 'main.progress.notUsed', { lv: r.level || 1, cr: fmtBig(r.dopa || 0) }), r.used ? C.lemon : C.dim);
}

// ── demo / attract mode ───────────────────────────────────────────────
const DEMO_TEXT = t('main.demo.text');
let demoRunning = false;

// during a demo turn a bot plays the raid: rush, throw glyphs, LINE BREAKER, rockets
const demoBot = {
  on: false,
  t: 0,
  acc: 0,
  n: 0,
  beamAt: -1,
  step(dt) {
    if (!this.on) return;
    if (encounter.active && !params.has('hold') && performance.now() > encounter.armedAt + 1100) {
      decide('allow', true);
      return;
    }
    // SKILL CAST: hit the gold zone (mostly perfect, sometimes just good)
    const cast = arena.scene === 'tool' && arena.focusCast();
    if (cast && arena.t >= cast.lockUntil) {
      const d = Math.abs(((((cast.needle - cast.zone.a) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      if (d <= cast.zone.core * (Math.random() < 0.75 ? 0.35 : 1.4)) {
        const r = $('arena').getBoundingClientRect();
        arena.click({ clientX: r.left + cast.px, clientY: r.top + cast.py }, true);
      }
    }
    if (!arena.raidAlive()) return;
    this.t += dt;
    this.acc += dt;
    const bp = arena.bossPos();
    const c = this.t % 6.5;
    const jx = () => bp.x + (Math.random() - 0.5) * bp.R;
    const jy = () => bp.y + (Math.random() - 0.5) * bp.R;
    if (c < 2.4) {
      if (this.acc >= 0.085) {
        this.acc = 0;
        if (this.n++ % 12 === 0) arena.playerSmash(jx(), jy(), Math.random() < 0.15);
        else arena.playerFlurry(jx(), jy());
      }
    } else if (c < 3.8) {
      if (this.acc >= 0.1) {
        this.acc = 0;
        arena.typeAttack(DEMO_TEXT[this.n++ % DEMO_TEXT.length], Math.random() < 0.08);
      }
    } else if (c < 4.4) {
      const cycle = Math.floor(this.t / 6.5);
      if (this.beamAt !== cycle) {
        this.beamAt = cycle;
        arena.lineAttack(28);
      }
    } else if (c < 5.4 && this.acc >= 0.05) {
      this.acc = 0;
      arena.wheelAttack(110 + Math.random() * (arena.h - 160));
    }
  },
};
async function runDemo() {
  if (busy || demoRunning) return;
  demoRunning = true;
  const el = $('input');
  el.focus();
  el.value = '';
  for (const ch of Array.from(DEMO_TEXT)) {
    composer.simulate(ch);
    await new Promise((r) => setTimeout(r, ch === '\n' ? 420 : 45 + Math.random() * 70));
  }
  await new Promise((r) => setTimeout(r, 500));
  demoRunning = false;
  demoBot.on = true;
  demoBot.t = 0;
  composer.send();
}

// ── toast ─────────────────────────────────────────────────────────────
function toast(msg, color = C.lemon, onClick = null) {
  const el = $('toast');
  el.textContent = msg;
  el.style.borderColor = toVar(color);
  el.classList.toggle('clickable', !!onClick);
  el.onclick = onClick
    ? () => {
        el.getAnimations().forEach((a) => a.cancel());
        el.classList.remove('clickable');
        onClick();
      }
    : null;
  el.getAnimations().forEach((a) => a.cancel());
  const anim = el.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'translateY(0)', offset: 0.08 }, { opacity: 1, offset: 0.9 }, { opacity: 0 }], { duration: onClick ? 5200 : 3200 });
  anim.onfinish = () => el.classList.remove('clickable');
}

// ── attachments ───────────────────────────────────────────────────────
const attachments = new Attachments({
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
      if (it.kind === 'todo') {
        // GameMaster's TODO item (gm-todo.js): its mark, its words, TODO (or the question's ?), ×
        chip.classList.add('chip-todo');
        if (it.todoKind === 'ask') chip.classList.add('ask');
        // (its words cut shorter than a file's name: two tags fit beside the buttons; the whole text is its tooltip)
        chip.innerHTML = `${ic(it.todoKind === 'ask' ? 'question' : 'scroll')}<span></span><small></small>`;
        chip.querySelector('span').textContent = it.name.length > 14 ? `${it.name.slice(0, 13)}…` : it.name;
        chip.querySelector('small').textContent = t(it.todoKind === 'ask' ? 'gmaster.todo.tag.ask' : 'gmaster.todo.tag.later');
        chip.title = it.name;
        const x = document.createElement('button');
        x.type = 'button';
        x.textContent = '×';
        x.title = t('gmaster.todo.tag.remove');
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
    gmTodo.sync(); // (the TODO marks the items on the input)
    // a phone's composer: a file wakes it; the last one taken off lets it rest (after the tap: composerRest)
    if (items.length) setTimeout(() => wakeComposer(), 0);
    else setTimeout(() => composerRest(), 650);
  },
});
// the character studio (studio.js) does not use the input box: no files, no drop, no voice while html.studio-mode is on
const studioLocked = () => root.classList.contains('studio-mode');
$('btn-attach').addEventListener('click', () => !studioLocked() && $('file-input').click());
$('file-input').addEventListener('change', (e) => {
  if (!studioLocked()) attachments.addFiles(e.target.files);
  e.target.value = '';
});
// the input's draft per session: what is typed (and the files attached) stays with its session, and a switch puts
// the other session's own draft in the box (focusSession). The text also stays over a reload (localStorage, the 30
// newest sessions); the files only on this page. Sending empties the session's draft.
const DRAFTS_KEY = 'crunch:drafts';
try {
  for (const [id, text] of Object.entries(JSON.parse(localStorage.getItem(DRAFTS_KEY) || '{}'))) if (typeof text === 'string' && text.trim()) drafts.set(id, { text, items: [] });
} catch {
  /* none kept */
}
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
function stashDraft(id) {
  if (!id) return;
  const had = drafts.has(id);
  const text = $('input').value;
  drafts.delete(id); // a changed draft moves to the newest place
  if (text.trim() || attachments.count) drafts.set(id, { text, items: attachments.items.slice() });
  keepDrafts();
  if (had !== drafts.has(id)) bar.render(); // the pencil on the session's tab comes or goes
}
// session id's draft goes into the box (no draft: the box empties)
function restoreDraft(id) {
  const d = drafts.get(id);
  $('input').value = d ? d.text : '';
  const items = d ? d.items.slice() : [];
  if (items.length || attachments.count) {
    attachments.items = items;
    attachments.onChange(items);
  }
}
function dropDraft(id) {
  if (!id || !drafts.delete(id)) return;
  keepDrafts();
  bar.render();
}
let draftTimer = 0;
$('input').addEventListener('input', () => {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => stashDraft(focusId), 400);
});
window.addEventListener('pagehide', () => stashDraft(focusId));
const composerEl = document.querySelector('.composer');
let dragDepth = 0;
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
let lastVoiceKick = 0;
const voice = new Voice({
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
// Until you tap the input, a phone's composer takes one line: the input is one line high, a mic stands where SEND
// is, and only the model is shown under it, so the LOG gets the room. It wakes when you tap the input, speak, or
// attach something, and stays awake while there is text, a file, or the voice is on. A tap outside the composer, or
// the input losing focus with nothing in it, puts it back to rest. A running turn still shows STOP.
// A tap on a composer button (FILE, the model…) never makes the buttons move under the finger: losing focus that way
// waits until the tap is over. (composerEl: the composer, declared with the file drop above)
let composerTouchAt = 0;
function composerRest() {
  const rest = mobile.on && document.activeElement !== $('input') && !$('input').value.trim() && !attachments.count && !voice.on && !queueEditId; // a queued prompt being fixed keeps it awake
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
composerEl.classList.toggle('voiceless', !voice.supported); // no voice input: SEND stays in its place
// a tap on the input wakes the composer only after the finger is up: waking moves the input up, and the tap's click
// must not land on the button that comes under the finger (the model, PARTY…). Focus without a finger (a key, a
// script) wakes it at once
let inputPressed = false;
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
$('input').addEventListener('input', () => $('input').value && casino.toTap()); // typing: the usual arena again
// "/" at the start of the input: the skills this session can call by name (slash.js; server/skills/command.js)
new SlashMenu({ input: $('input'), host: $('input').closest('.input-wrap'), session: () => focusId, touch: () => mobile.on });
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
    if (!mobile.on || composerEl.contains(e.target)) return;
    setTimeout(() => composerRest(), 0); // after the input has lost its focus
  },
  true,
);
$('btn-mic').addEventListener('click', () => {
  sfx.init();
  if (!studioLocked() || voice.on) voice.toggle(); // the voice turns on: the composer wakes (voice onState)
});

// ── approval: BOSS ENCOUNTER ──────────────────────────────────────────
const BOSS_OF = {
  write_file: { name: 'FILE GOLEM', color: '#ff8a3d' },
  edit_file: { name: 'PATCH HYDRA', color: '#a37bff' },
  run_command: { name: 'SHELL DRAGON', color: '#ff3b5c' },
  merge_worktree: { name: 'MERGE TITAN', color: '#4fd8ff' }, // orchestrator: merge the RAID's branches
};
// what a request is called on screen: an equipment tool without its internal prefix ("use_equipment:calc/add" → "calc/add");
// a GameMaster tool by its name in the page's language ("gm:session_delete" → "Delete sessions": web/js/gm-tool-names.js)
const toolShown = (tool) => gmToolName(tool) || String(tool || '').replace(/^(use_equipment|mcp):/, '');
// the tool and what it acts on, once (an equipment tool's target is its own name)
const toolAndTarget = (ev) => {
  const shown = toolShown(ev.tool);
  return ev.target && ev.target !== shown ? `${shown} ${ev.target}` : shown;
};
// the boss for a request: the built-in ones by tool; an equipment's tool meets the RELIC WARDEN in the
// equipment's colour
function bossOf(ev) {
  if (BOSS_OF[ev.tool]) return BOSS_OF[ev.tool];
  if (isGmTool(ev.tool)) return GM_BOSS;
  if (/^(use_equipment|mcp):/.test(String(ev.tool || ''))) return { name: isKrakenEquip(ev.equip) ? 'REPO KRAKEN' : 'RELIC WARDEN', color: (ev.equip && ev.equip.color) || '#00e5ff' };
  return { name: 'UNKNOWN BEAST', color: C.red };
}
// the worker that asked (orchestrator mode): an extra line under the boss name
const encWorker = document.createElement('div');
encWorker.className = 'enc-worker';
encWorker.hidden = true;
$('enc-name').after(encWorker);
// the backstage model's one line on what the command does (server/boss-line.js): "writing…" while it is written, then
// the line. It comes a moment after the BOSS opens; the BOSS never waits for it
const encExplain = document.createElement('div');
encExplain.className = 'enc-explain';
encExplain.hidden = true;
encWorker.after(encExplain);
const explainOf = new Map(); // approval id → its last approval.explain event
function paintExplain(ev) {
  encExplain.classList.toggle('pending', !!ev && ev.state === 'pending');
  if (!ev || ev.state === 'failed') {
    encExplain.hidden = true;
    encExplain.textContent = '';
    return;
  }
  encExplain.hidden = false;
  encExplain.textContent = ev.state === 'pending' ? t('main.enc.explainPending', { model: (ev.model && ev.model.label) || '' }) : `🤖 ${ev.text}`;
  encExplain.title = ev.state === 'done' ? t('main.enc.explainTitle') : '';
  requestAnimationFrame(encMore);
}
function onExplain(ev) {
  explainOf.set(ev.id, ev);
  if (explainOf.size > 200) explainOf.delete(explainOf.keys().next().value);
  if (encounter.active && encounter.active.id === ev.id) paintExplain(ev);
}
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
// what ALWAYS would allow, just above the buttons: a command by its heads (the program and its first
// argument, server/tools.js commandHeads), any other tool as a whole — or why ALWAYS is not offered
const encScope = document.createElement('div');
encScope.className = 'enc-scope';
encScope.hidden = true;
$('enc-body').appendChild(encScope); // the last thing in the part that scrolls; the buttons stay below it
// the scrolling part fades out at its bottom while more of the request is below (style.css .enc-body.more)
function encMore() {
  const b = $('enc-body');
  b.classList.toggle('more', b.scrollHeight - b.scrollTop - b.clientHeight > 2);
}
$('enc-body').addEventListener('scroll', encMore, { passive: true });
window.addEventListener('resize', () => !$('encounter').hidden && encMore());
// "… {heads} …" with each head as <code>, joined by "or"; a read-only command's head says so (ro: a Set of them)
function headsInto(node, key, heads, ro = new Set()) {
  const [before, after = ''] = t(key, { heads: '\u0000' }).split('\u0000');
  node.append(before);
  heads.forEach((h, i) => {
    if (i) node.append(t('main.enc.headsOr'));
    const c = document.createElement('code');
    c.textContent = h;
    node.append(c);
    if (ro.has(h)) node.append(t('main.enc.headRo'));
  });
  node.append(after);
}
const headsText = (heads) => heads.join(t('main.enc.headsOr'));
function renderScope(ev) {
  encScope.textContent = '';
  encScope.classList.toggle('warn', false);
  const high = ev.risk === 'high';
  // GameMaster's dangerous tools: what ALL (held) lets through, instead of ALWAYS
  if (ev.turnAll) {
    encScope.textContent = t('main.enc.scopeTurn', { tool: toolShown(ev.tool) });
  } else if (ev.tool === 'run_command' && high) {
    encScope.textContent = t('main.enc.scopeHigh');
    encScope.classList.add('warn');
  } else if (ev.tool === 'run_command' && Array.isArray(ev.heads) && ev.heads.length && !ev.noAlways) {
    headsInto(encScope, 'main.enc.scopeCmd', ev.heads, new Set(Array.isArray(ev.headsReadOnly) ? ev.headsReadOnly : []));
  } else if (ev.tool === 'run_command' && ev.headsWhy) {
    encScope.textContent = t(`main.enc.scopeWhy.${ev.headsWhy}`);
    encScope.classList.add('warn');
  } else if (ev.tool !== 'run_command' && !high && !ev.noAlways) {
    encScope.textContent = t('main.enc.scopeTool', { tool: toolShown(ev.tool) });
  }
  encScope.hidden = !encScope.textContent;
}
const encounter = { active: null, queue: [], armedAt: 0, holdStart: 0, holding: false };
const nativeModalOpen = () => !!document.querySelector('dialog[open]');
// a prohibition's warning is not a BOSS: its own full-screen alarm (web/js/hazard.js), shown before any BOSS
const hazard = new Hazard({ sfx, quest, toast, calm: () => settings.fx === 2 || matchMedia('(prefers-reduced-motion: reduce)').matches, sessionId: () => (turn && turn.sessionId) || focusId });
// the review of the prohibition suggestions from CLAUDE.md / AGENTS.md (web/js/rules-review.js): a first prompt's gate
const rulesReview = new RulesReview({ sfx, quest, toast });
// a skill session's "install it?" (web/js/skill-smith.js, server/skills/smith.js)
const smithUI = new SkillSmithUI({ openSession: (id) => focusSession(id), celebrate, quest, toast, sfx, off: REPLAY });

function renderPreview(text) {
  const pre = $('enc-preview');
  pre.textContent = '';
  for (const line of String(text || '').split('\n')) {
    const span = document.createElement('span');
    span.className = /^\+/.test(line) ? 'add' : /^-/.test(line) ? 'del' : /^\$/.test(line) ? 'cmd' : '';
    span.textContent = `${line}\n`;
    pre.appendChild(span);
  }
}

// the small line under PARRY / ALWAYS / DODGE, in two forms: what the button does with its key (.enc-long), and what
// it does only (.enc-short; a high-risk PARRY keeps "hold"). style.css shows the short one on a phone and on a
// narrow BOSS card (an open foldable, where English with the key was pressed into a column). Painted when a BOSS
// opens
function paintEncKeys() {
  const high = $('enc-allow-key').dataset.high === '1';
  const put = (id, long, short) => {
    const span = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text });
    $(id).replaceChildren(span('enc-long', long), span('enc-short', short));
  };
  put('enc-allow-key', t(high ? 'main.enc.allowHold' : 'main.enc.allowKey'), t(high ? 'main.enc.allowHoldTouch' : 'main.enc.allowTouch'));
  put('enc-always-key', t('html.enc.alwaysKey'), t('main.enc.alwaysTouch'));
  put('enc-turn-key', t('main.enc.turnKey'), t('main.enc.turnTouch'));
  put('enc-deny-key', t('html.enc.denyKey'), t('main.enc.denyTouch'));
}

function openEncounter(ev) {
  diffView.close({ quiet: true }); // the BOSS is in the arena: the DIFF panel makes way
  if (ev.prohibited) return hazard.open(ev);
  if (encounter.active) {
    encounter.queue.push(ev);
    $('enc-queue').textContent = `+${encounter.queue.length} more waiting`;
    return;
  }
  encounter.active = ev;
  encounter.armedAt = performance.now() + 450; // ignore keys typed just before it appeared
  const boss = bossOf(ev);
  const high = ev.risk === 'high';
  const el = $('encounter');
  el.style.setProperty('--enc', toVar(high ? '#ff3b5c' : boss.color));
  $('enc-name').textContent = `${boss.name} · ${toolShown(ev.tool)}`;
  // (a GameMaster tool: its own name too, small, to look it up)
  if (gmToolName(ev.tool)) $('enc-name').appendChild(Object.assign(document.createElement('small'), { className: 'enc-raw', textContent: ev.tool }));
  $('enc-risk').textContent = `RISK ${String(ev.risk || 'medium').toUpperCase()}`;
  $('enc-note').textContent = [ev.target, ev.note].filter(Boolean).join(' — ');
  // who asks: a RAID worker, and / or the equipment whose tool it is
  const asks = [ev.worker && ev.worker.label ? t('party.enc.worker', { label: ev.worker.label }) : '', ev.equip ? t('main.enc.equip', { name: `${equipGlyph(ev.equip.icon)} ${ev.equip.name || ev.equip.id}` }) : ''].filter(Boolean);
  encWorker.hidden = !asks.length;
  encWorker.textContent = asks.join(' · ');
  paintExplain(explainOf.get(ev.id) || null);
  paintGmNote();
  renderPreview(ev.preview);
  $('enc-preview').classList.toggle('wrap', (Array.isArray(ev.list) && ev.list.length > 0) || ev.wrap === true);
  $('enc-always').hidden = high || !!ev.noAlways; // never offer "always" for destructive commands, nor where the server takes no "always" (a merge)
  // "allow all in this prompt": only GameMaster's dangerous tools offer it (server/gm/host.js permit), held 0.9 s
  $('enc-turn').hidden = !ev.turnAll;
  $('enc-turn-hold').style.transform = 'scaleX(0)';
  renderScope(ev);
  $('enc-body').scrollTop = 0; // a long request scrolls inside the card; it opens at its top
  $('enc-allow-key').dataset.high = high ? '1' : '';
  paintEncKeys();
  $('enc-queue').textContent = encounter.queue.length ? `+${encounter.queue.length} more waiting` : '';
  $('enc-hold').style.transform = 'scaleX(0)';
  el.hidden = false;
  requestAnimationFrame(encMore);
  setTimeout(encMore, 400); // again after the arena has grown (phones) and the card's entrance
  el.classList.add('arming');
  setTimeout(() => el.classList.remove('arming'), 450);
  if (!nativeModalOpen()) document.activeElement?.blur?.();
  // a decision must never sit behind a celebration: clear the banner (its resting state is hidden)
  $('banner').getAnimations({ subtree: true }).forEach((a) => a.cancel());
  arena.encounterStart({ tool: ev.tool, name: boss.name, color: high ? '#ff3b5c' : boss.color, risk: ev.risk, target: ev.target, worker: ev.worker || null, id: ev.id, equip: ev.equip || null });
  sfx.encounterStart(ev.risk);
  mobile.showStatus(); // on a phone the BOSS lives on the STATUS page: go there, and back once it is answered
  quest('☠', `BOSS: ${boss.name} · ${ev.worker && ev.worker.label ? `${ev.worker.label} · ` : ''}${toolAndTarget(ev)}`, boss.color);
}

// hide without deciding (you switched to another session; the request keeps waiting there)
function hideEncounter() {
  encounter.active = null;
  encounter.queue = [];
  encounter.holding = false;
  $('encounter').hidden = true;
  arena.encounterDismiss();
  hazard.hide();
}

// hide the dialog; `local` = the user decided here (vs. resolved by the stream / turn end)
function closeEncounter(decision, local) {
  const ev = encounter.active;
  if (!ev) return;
  mobile.restore();
  encounter.active = null;
  encounter.holding = false;
  $('encounter').hidden = true;
  // ('turn': allowed, and the same GameMaster tool for the rest of its turn)
  arena.encounterResolve(decision === 'turn' ? 'allow' : decision);
  if (turn) turn.view.approvalDone(ev.id, decision);
  if (local) {
    if (decision === 'deny') {
      sfx.dodge();
      celebrate(1, 'DODGE!', { kind: 'raid', color: C.cyan, sub: t('main.enc.deniedSub', { tool: toolShown(ev.tool) }) });
    } else {
      sfx.parry();
      const alwaysSub = Array.isArray(ev.heads) && ev.heads.length && ev.tool === 'run_command' ? t('main.enc.alwaysSubCmd', { heads: headsText(ev.heads) }) : t('main.enc.alwaysSub', { tool: toolShown(ev.tool) });
      const sub = decision === 'always' ? alwaysSub : decision === 'turn' ? t('main.enc.turnSub', { tool: toolShown(ev.tool) }) : t('main.enc.allowedSub', { tool: toolShown(ev.tool) });
      celebrate(1, decision === 'always' ? 'TRUSTED PARRY!' : 'PARRY!', { kind: 'raid', color: C.lemon, sub });
    }
  }
  quest(decision === 'deny' ? '↯' : '⚔', `${decision === 'deny' ? 'DODGE' : 'PARRY'} · ${toolShown(ev.tool)}${decision === 'always' ? ' (always)' : decision === 'turn' ? ` (${t('main.enc.turnQuest')})` : ''}`, decision === 'deny' ? C.cyan : C.lemon);
  focusInput();
  // the next waiting BOSS (it may have been answered elsewhere in the meantime)
  if (encounter.queue.length) setTimeout(() => encounter.queue.length && !encounter.active && openEncounter(encounter.queue.shift()), 450);
}

function decide(decision, force = false) {
  const ev = encounter.active;
  if (!ev || (!force && performance.now() < encounter.armedAt)) return;
  if (decision === 'always' && (ev.risk === 'high' || ev.noAlways)) decision = 'allow'; // Shift+Enter where ALWAYS is not offered
  if (!REPLAY) {
    api('POST', '/api/approval', { id: ev.id, decision }).catch(() => {}); // (api: with the page pass, server/pass.js)
  }
  closeEncounter(decision, true);
}

// high-risk actions need Enter (or the button) held down for 0.9 s; ALL (kind 'turn') is held the same way, on its
// own button only
function startHold(kind = 'allow') {
  if (!encounter.active || encounter.holding || performance.now() < encounter.armedAt) return;
  encounter.holding = kind;
  encounter.holdStart = performance.now();
  const bar = $(kind === 'turn' ? 'enc-turn-hold' : 'enc-hold');
  const tick = () => {
    if (encounter.holding !== kind || !encounter.active) return;
    const k = Math.min(1, (performance.now() - encounter.holdStart) / 900);
    bar.style.transform = `scaleX(${k})`;
    if (Math.floor(k * 9) !== Math.floor((k - 0.02) * 9)) sfx.tick();
    if (k >= 1) {
      encounter.holding = false;
      decide(kind);
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function cancelHold() {
  if (!encounter.holding) return;
  encounter.holding = false;
  $('enc-hold').style.transform = 'scaleX(0)';
  $('enc-turn-hold').style.transform = 'scaleX(0)';
}

$('enc-allow').addEventListener('pointerdown', () => {
  if (encounter.active && encounter.active.risk === 'high') startHold();
});
['pointerup', 'pointerleave'].forEach((t) => $('enc-allow').addEventListener(t, cancelHold));
$('enc-allow').addEventListener('click', () => {
  if (encounter.active && encounter.active.risk !== 'high') decide('allow');
});
$('enc-always').addEventListener('click', () => decide('always'));
$('enc-turn').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  if (encounter.active && encounter.active.turnAll) startHold('turn');
});
['pointerup', 'pointerleave', 'pointercancel'].forEach((n) => $('enc-turn').addEventListener(n, cancelHold));
$('enc-turn').addEventListener('contextmenu', (e) => e.preventDefault());
$('enc-deny').addEventListener('click', () => decide('deny'));
// while a decision is pending the dialog owns Enter / Esc (capture phase, before the composer)
window.addEventListener(
  'keydown',
  (e) => {
    if (!encounter.active || hazard.isOpen || e.isComposing || e.keyCode === 229) return; // the warning has its own keys
    if (nativeModalOpen()) return;
    if (document.activeElement && document.activeElement.closest('#queue-list')) return; // a queued prompt being fixed has its own keys
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      decide('deny');
    } else if (e.key === 'Enter') {
      // Enter inside the prompt box stays a newline: approving needs focus outside of it
      if (document.activeElement === $('input')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (encounter.active.risk === 'high') startHold();
      else decide(e.shiftKey ? 'always' : 'allow');
    }
  },
  true,
);
window.addEventListener('keyup', (e) => {
  if (e.key === 'Enter') cancelHold();
}, true);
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
  sfx.init();
  composer.send();
});
// TELL NOW: shown only while the AI works and its agent can take a message in the middle of a turn (paintSendBtn)
$('btn-steer').addEventListener('click', () => {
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
    recPage = b.dataset.page;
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
function applyPref(key) {
  saveSettings();
  if (key === 'volume') sfx.setVolume(settings.volume);
  else if (key === 'muted') {
    sfx.setMuted(settings.muted);
    paintSound();
  } else if (key === 'music') applyMusic();
  else if (key === 'fx') applyFx();
  else if (key === 'typingSound') sfx.typingOff = !settings.typingSound;
  else if (key === 'titleBadge') updateBadge();
  else if (key === 'voiceLang') voice.lang = settings.voiceLang;
  else if (key === 'crossCard') xboss.sync({ quiet: true });
  else if (key === 'colorFix' || key === 'colorOff') applyLook();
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
// SETUP: the first-run setup (web/js/setup.js). It opens by itself on a new data folder (boot), from OPTIONS' SETUP
// chip, and with ?setup. A default model picked there also goes to the first session while it is still empty
const setup = new SetupGuide($('setup'), {
  prefs: settings,
  onPref: (key) => applyPref(key),
  onDefaultModel: async (ref) => {
    const cur = hub.get(focusId);
    if (!cur || cur.kind || cur.turns || isRunning(cur) || cur.modelRef === ref) return;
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
  if (e.key !== 'Escape' || e.isComposing || nativeModalOpen()) return;
  if (party.isOpen) {
    if (party.mode === 'formation') party.endFormation();
    else party.minimize();
  } else if (guild.isOpen) guild.close();
  else if (usage.isOpen) usage.close();
  else if (grimoire.isOpen) grimoire.close();
  else if (workerLog.isOpen) workerLog.close();
  else if (openPopover()) openPopover().close();
  else if (options.isOpen) options.close();
  else if (switcher.isOpen) switcher.close();
  else if (!$('shop').hidden) openShop(false);
  else if (!$('records').hidden) openRecords(false);
  else if (busy) stopTurn();
});
// session + menu shortcuts (Alt+letters use the physical key so IME / layouts don't matter)
window.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229 || nativeModalOpen()) return;
  const mod = e.ctrlKey || e.metaKey;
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
    bar.rename(focusId);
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
    permMenu.toggle(hub.get(focusId));
  } else if (code === 'KeyM') {
    e.preventDefault();
    modelMenu.toggle(hub.get(focusId));
  } else if (code === 'KeyO') {
    e.preventDefault();
    toggleOrchMenu();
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
sfx.typingOff = !settings.typingSound;
voice.lang = settings.voiceLang;
paintSound();
applyFx();
applyMusic();
applyLook();
refreshShopBadge();

async function boot() {
  let setupNow = false;
  try {
    const cfg = await api('GET', '/api/config');
    setupNow = !!cfg.setup; // the first-run setup is pending (server/settings.js setupPending)
    model = REPLAY ? 'replay' : cfg.model;
    serverVision = cfg.vision !== false;
    // a computer gets the keys; a phone (html.is-mobile, style.css) gets only what is done by tapping
    readyHtml =
      `<b>◆ READY</b> — ${cfg.provider === 'mock' ? t('main.ready.mock') : t('main.ready.model', { model: escHtml(cfg.model) })}<br>` +
      `<span class="kb-only">${t('main.ready.line1')}<br>${t('main.ready.line2')}<br>${t('main.ready.line3')}</span>` +
      `<span class="touch-only">${t('main.ready.touch1')}<br>${t('main.ready.touch2')}</span>`;
  } catch {
    transcript.addSystem(t('main.sys.noServer'));
    return;
  }
  if (REPLAY) {
    transcript.addSystem(readyHtml);
    return;
  }
  restartUi.init(); // this server's boot id (a restart reloads the page when it changes), and a restart that waits
  updates.init(); // a new version the server already knows of
  hub.start();
  loadOrchConfig();
  await hub.ready;
  let last = null;
  try {
    last = localStorage.getItem(LAST_FOCUS_KEY);
  } catch {
    last = null;
  }
  const open = hub.open();
  const fromHash = hub.get(location.hash.slice(1));
  const pick = fromHash || (last && open.find((s) => s.id === last)) || [...open].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (pick) await focusSession(pick.id);
  else await ensureSession();
  // the first-run setup: pending, asked for (?setup), or the page reloaded by its language switch (on that step)
  const again = SetupGuide.reopenStep();
  if (setupNow || params.has('setup') || again != null) setup.open({ step: again != null ? again : Number(params.get('setup')) - 1 || 0 });
}
boot();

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
  if (mobile.on || fingerPointer) {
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
  if (mobile.on || fingerPointer) {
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
  if (mobile.on && mobileSyncT <= 0) {
    mobileSyncT = 0.25;
    mobile.sync({ combo: composer.combo });
  }
  arena.setDraft({ power: composer.power + Math.round(composer.combo * composer.mult), mult: composer.mult, combo: composer.combo });
  demoBot.step(dt);
  if (!settings.shake) {
    arena.shake = 0;
    appShake = 0;
  }
  if (settings.lowFlash) arena.flashAll = Math.min(arena.flashAll, 0.08);
  arena.lowFlash = !!settings.lowFlash;
  fx.flashScale = settings.lowFlash ? 0.2 : 1;
  arena.frame(dt);
  fx.frame(dt);
  hudFrame(dt);
  if (appShake > 0.3) {
    appEl.style.transform = `translate(${((Math.random() - 0.5) * appShake).toFixed(1)}px, ${((Math.random() - 0.5) * appShake).toFixed(1)}px)`;
    appShake *= Math.pow(0.003, dt);
  } else if (appEl.style.transform) {
    appEl.style.transform = '';
    appShake = 0;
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
// the Swarm's scripted demo (dev: ?swarm; mock agents, every move through the enforced kernel;
// server/swarm/index.js): its board takes the arena, its words and the kernel's answers go to the quest log. The real
// Swarm is a session turn (⚔ PARTY → SWARM; swarmEvent)
let swarmRun = null;
async function startSwarm() {
  if (swarmRun) swarmRun.abort();
  const lang = document.documentElement.lang === 'en' ? 'en' : 'ja';
  let id;
  try {
    ({ id } = await api('POST', '/api/swarm/runs', { lang, speed: 1 }));
  } catch {
    toast(t('main.swarm.noKernel'), C.red);
    return;
  }
  const board = new SwarmBoard(arena);
  arena.swarmBoard = board;
  arena.setScene('swarm');
  mobile.showStatus();
  sfx.raidStart?.();
  const ac = new AbortController();
  swarmRun = ac;
  quest('▶', t('main.swarm.start'), C.mint);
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
    quest('■', t('main.swarm.failed', { why: 'stopped' }), C.dim);
  });
  (document.querySelector('.arena-wrap') || document.body).append(stopBtn);
  try {
    await readSSE(`/api/swarm/runs/${id}/stream?from=0`, {
      signal: ac.signal,
      onEvent: (ev) => {
        board.onEvent(ev);
        if (ev.type === 'swarm.say') quest('›', `${ev.agent}: ${ev.text}`, C.ink);
        else if (ev.type === 'swarm.post') quest('+', `${ev.agent} → t${ev.task} ${ev.title}`, C.lemon);
        else if (ev.type === 'swarm.refused') {
          const why = refusalText(ev.error);
          arena.shield(why);
          sfx.shield();
          quest('✗', t('main.kernel.refusedBy', { agent: ev.agent, op: ev.move, why }), C.mint);
        } else if (ev.type === 'swarm.end') {
          stopBtn.remove();
          if (ev.status === 'done') quest('★', t('main.swarm.clear', { moves: ev.moves, refused: ev.refused }), C.mint);
          else quest('✗', t('main.swarm.failed', { why: ev.status }), C.red);
          if (ev.status === 'done') cutin.show('win', { stage: Number(root.dataset.tier || 0), text: 'SWARM CLEAR' });
        }
      },
    });
  } catch {
    /* stopped */
  }
  stopBtn.remove();
  if (swarmRun === ac) swarmRun = null;
}

// dev: ?swarm plays the Swarm demo on the arena
if (params.has('swarm')) setTimeout(() => startSwarm(), 1500);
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
if (params.has('finale')) setTimeout(() => payoutFinale(12345, Math.max(1, Math.min(3, Number(params.get('finale')) || 3)), 'S'), 500);
if (params.has('celebrate')) {
  const lv = Number(params.get('celebrate')) || 3;
  setTimeout(() => celebrate(lv, ['', 'NICE', 'GREAT', 'JACKPOT!', 'MEGA WIN!!', 'HYPERFOCUS'][Math.min(5, lv)], { sub: `LEVEL ${lv} PREVIEW`, color: TIERS[Math.min(5, lv)].color, rainbow: lv >= 5 }), 400);
}
