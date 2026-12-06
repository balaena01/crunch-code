// GameMaster's tools as the screens name them (web/js/locales/gmaster.js gmaster.ask.*): "gm:session_delete" →
// "Delete sessions". Its BOSS (the BOSS screen, the cards, the BOSS QUEUE, the QUEST LOG and the LOG) shows this name;
// the tool's own name stays beside it, small, to look it up.
import { t } from './i18n.js';

// the BOSS of GameMaster's tools (the other BOSSes: boss-ui.js BOSS_OF)
export const GM_BOSS = { name: 'OVERLORD', color: '#ffd23f' };

export const isGmTool = (tool) => /^gm:[a-z_]+$/.test(String(tool || ''));

// its name in the page's language, or null (not a GameMaster tool, or one with no name yet)
export function gmToolName(tool) {
  if (!isGmTool(tool)) return null;
  const key = `gmaster.ask.${String(tool).slice(3)}`;
  const name = t(key);
  return name && name !== key ? name : null;
}
