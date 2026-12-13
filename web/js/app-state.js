// The state that main.js's parts share (Issue #8, stage M0; the plan is docs/internal/split-plan.md 4-5): the `let`s
// that two or more parts write, and the ones many parts read. An imported `let` can be read (it shows the current
// value) but not written, so each one has a setter here. A part that writes one calls its setter (setFocusId(id));
// a part that only reads it imports it by its name. Moved from main.js as they were: the same names, the same first
// values. This file imports nothing and runs nothing but these declarations.

// orchestrator mode: the global orchestrator config (party-ui.js loadOrchConfig, GUILD → SETTINGS)
export let orchConfig = { authority: 2, formationAnimation: true };
export let charList = []; // GET /api/characters → characters (faces in PARTY SELECT)
export let busy = false;
export let focusId = null; // the session on screen
export let streamCtl = null; // its live stream
export let abortCtl = null;
export let model = 'mock-agent';
export let serverVision = true;
export let turn = null;
// the settings of this browser: main.js adds the saved ones (localStorage) at start
export let settings = { volume: 0.7, muted: false, fx: 0, music: true, typingSound: true, shake: true, lowFlash: false, cutin: true, arenaOff: false, ultimate: false, kujira: true, mascot: 'kujira', cast: {}, autoArena: false, alertToast: true, alertSound: true, crossCard: true, alertOS: false, titleBadge: true, voiceLang: 'auto', colorFix: 'auto' };
// celebrations (celebrate.js since stage M6; main.js's loop plays the shake): the screen shake still to play, and the
// last moment shown
export let appShake = 0;
export let lastCelebration = { at: -1e9, level: 0 };
// what happened while the turn's connection was lost is being replayed (celebrate.js shows no banners meanwhile)
export let catchingUp = false;
export let logPage = null; // { id, from }: the focused session and the index of the oldest turn drawn
export let leverTurn = null; // { id: session, level }
export let recPage = 'goals';
export let lastScore = 0; // the last SCORE (the SHOP's Battle Payout line shows what it would pay)
export let queueEditId = null;

export function setOrchConfig(v) {
  orchConfig = v;
}
export function setCharList(v) {
  charList = v;
}
// (not setBusy: main.js setBusy(on) sets it and paints the screen)
export function setBusyState(v) {
  busy = v;
}
export function setFocusId(v) {
  focusId = v;
}
export function setStreamCtl(v) {
  streamCtl = v;
}
export function setAbortCtl(v) {
  abortCtl = v;
}
export function setModel(v) {
  model = v;
}
export function setServerVision(v) {
  serverVision = v;
}
export function setTurn(v) {
  turn = v;
}
export function setSettings(v) {
  settings = v;
}
export function setAppShake(v) {
  appShake = v;
}
export function setLastCelebration(v) {
  lastCelebration = v;
}
export function setLogPage(v) {
  logPage = v;
}
export function setLeverTurn(v) {
  leverTurn = v;
}
export function setRecPage(v) {
  recPage = v;
}
// (since stage M2: the SHOP, shop-panel.js, reads it; main.js showTurnResult writes it)
export function setLastScore(v) {
  lastScore = v;
}
// (since stage M3: composer-extras.js composerRest reads it; main.js renderQueue, queueEditStart and queueEditEnd
// write it)
export function setQueueEditId(v) {
  queueEditId = v;
}
// (since stage M6: celebrate.js celebrate reads it. Not setCatchingUp: main.js setCatchingUp(on) sets it and mutes
// the sound)
export function setCatchingUpState(v) {
  catchingUp = v;
}
