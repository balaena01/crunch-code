// Languages the AI can be told to reply in (OPTIONS → LANGUAGE → AI reply language).
// `name` goes into the system prompt; `native` is what the menu shows.
export const REPLY_LANGS = [
  { id: 'ja', name: 'Japanese', native: '日本語' },
  { id: 'en', name: 'English', native: 'English' },
  { id: 'zh-Hans', name: 'Simplified Chinese', native: '简体中文' },
  { id: 'zh-Hant', name: 'Traditional Chinese', native: '繁體中文' },
  { id: 'ko', name: 'Korean', native: '한국어' },
  { id: 'es', name: 'Spanish', native: 'Español' },
  { id: 'fr', name: 'French', native: 'Français' },
  { id: 'de', name: 'German', native: 'Deutsch' },
  { id: 'pt', name: 'Portuguese', native: 'Português' },
  { id: 'it', name: 'Italian', native: 'Italiano' },
  { id: 'ru', name: 'Russian', native: 'Русский' },
  { id: 'uk', name: 'Ukrainian', native: 'Українська' },
  { id: 'pl', name: 'Polish', native: 'Polski' },
  { id: 'nl', name: 'Dutch', native: 'Nederlands' },
  { id: 'tr', name: 'Turkish', native: 'Türkçe' },
  { id: 'ar', name: 'Arabic', native: 'العربية' },
  { id: 'hi', name: 'Hindi', native: 'हिन्दी' },
  { id: 'id', name: 'Indonesian', native: 'Bahasa Indonesia' },
  { id: 'vi', name: 'Vietnamese', native: 'Tiếng Việt' },
  { id: 'th', name: 'Thai', native: 'ไทย' },
];

// the setting: 'ui' (same as the UI language, the default), 'match' (the language the user
// writes in), or one of REPLY_LANGS
export const REPLY_LANG_MODES = ['ui', 'match'];
export const isReplyLang = (v) => REPLY_LANG_MODES.includes(v) || REPLY_LANGS.some((l) => l.id === v);

// setting + the requester's UI language (ja | en) → what the system prompt says
export function resolveReplyLang(setting, uiLang = 'ja') {
  const ui = REPLY_LANGS.find((l) => l.id === uiLang) || REPLY_LANGS[0];
  if (setting === 'match') return { mode: 'match', fallback: ui };
  const fixed = REPLY_LANGS.find((l) => l.id === setting) || ui;
  return { mode: 'fixed', lang: fixed };
}
