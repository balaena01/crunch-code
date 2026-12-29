// UI language. Every user-facing string lives in web/js/locales/<namespace>.js as
//   export default { ja: { 'ns.key': '日本語' }, en: { 'ns.key': 'English' } }
// and is read with t('ns.key', { var: 1 }). A value may also be a function of the vars (plurals).
// {name} in a string is replaced by vars.name. Strings that contain markup are used with
// innerHTML by their caller, so anything user-provided must be escaped before it goes in vars.
//
// The language is picked once at load: the saved choice (OPTIONS → LANGUAGE), else the
// browser's language (Japanese → ja, anything else → en). Changing it reloads the page.

import settingsNs from './locales/settings.js';
import mainNs from './locales/main.js';
import htmlNs from './locales/html.js';
import sessionsNs from './locales/sessions.js';
import newsessionNs from './locales/newsession.js';
import grimoireNs from './locales/grimoire.js';
import miscNs from './locales/misc.js';
import serverNs from './locales/server.js';
import partyNs from './locales/party.js';
import studioNs from './locales/studio.js';
import guildNs from './locales/guild.js';
import usageNs from './locales/usage.js';
import rulesNs from './locales/rules.js';
import skillsNs from './locales/skills.js';
import casinoNs from './locales/casino.js';
import questionNs from './locales/question.js';
import gmasterNs from './locales/gmaster.js';
import setupNs from './locales/setup.js';
import restartNs from './locales/restart.js';
import updateNs from './locales/update.js';
import groupsNs from './locales/groups.js';
import tailnetNs from './locales/tailnet.js';
import trajectoryNs from './locales/trajectory.js';
import computerUseNs from './locales/computer-use.js';
import extensionsNs from './locales/extensions.js';
import workflowNs from './locales/workflow.js';
import ultimateNs from './locales/ultimate.js';
import musicNs from './locales/music.js';
import bookmarksNs from './locales/bookmarks.js';

export const LANGS = [
  { id: 'ja', label: '日本語' },
  { id: 'en', label: 'English' },
];
const PREF_KEY = 'adhd-herness:lang'; // old app name kept on purpose: saved progress and settings carry over
const NAMESPACES = [settingsNs, mainNs, htmlNs, sessionsNs, newsessionNs, grimoireNs, miscNs, serverNs, partyNs, guildNs, studioNs, usageNs, rulesNs, skillsNs, casinoNs, questionNs, gmasterNs, setupNs, restartNs, updateNs, groupsNs, tailnetNs, trajectoryNs, computerUseNs, extensionsNs, workflowNs, ultimateNs, musicNs, bookmarksNs];

const dicts = { ja: {}, en: {} };
for (const ns of NAMESPACES) for (const id of Object.keys(dicts)) Object.assign(dicts[id], (ns && ns[id]) || {});

function readPref() {
  try {
    return localStorage.getItem(PREF_KEY) || 'auto';
  } catch {
    return 'auto';
  }
}

function browserLang() {
  const list = typeof navigator !== 'undefined' ? navigator.languages || [navigator.language] : [];
  return list.some((l) => /^ja\b/i.test(l || '')) ? 'ja' : 'en';
}

// 'auto' | 'ja' | 'en' as chosen in OPTIONS
export const langPref = readPref();
export const lang = dicts[langPref] ? langPref : typeof navigator === 'undefined' ? 'ja' : browserLang();
if (typeof document !== 'undefined') document.documentElement.lang = lang;

export function t(key, vars) {
  let s = dicts[lang][key];
  if (s == null) s = dicts.ja[key];
  if (s == null) return key;
  if (typeof s === 'function') return s(vars || {});
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m)) : s;
}

export function hasKey(key) {
  return dicts.ja[key] != null;
}

// save the choice and reload so every panel is rebuilt in the new language
export function setLang(pref) {
  try {
    if (pref === 'auto') localStorage.removeItem(PREF_KEY);
    else localStorage.setItem(PREF_KEY, pref);
  } catch {
    /* non-persistent */
  }
  location.reload();
}

// static markup: data-i18n (text), data-i18n-html, data-i18n-title, data-i18n-placeholder,
// data-i18n-aria-label
export function applyStatic(root = document) {
  for (const n of root.querySelectorAll('[data-i18n]')) n.textContent = t(n.dataset.i18n);
  for (const n of root.querySelectorAll('[data-i18n-html]')) n.innerHTML = t(n.dataset.i18nHtml);
  for (const n of root.querySelectorAll('[data-i18n-title]')) n.title = t(n.dataset.i18nTitle);
  for (const n of root.querySelectorAll('[data-i18n-placeholder]')) n.placeholder = t(n.dataset.i18nPlaceholder);
  for (const n of root.querySelectorAll('[data-i18n-aria-label]')) n.setAttribute('aria-label', t(n.dataset.i18nAriaLabel));
}

// for tests / the checker
export const _dicts = dicts;
