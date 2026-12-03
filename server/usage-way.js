// How USAGE reads a provider of our own loop (server/usage.js providerItem), by the host of its base URL — not by
// its name, so a custom provider pointed at an official host is read the official way. OPTIONS → MODELS shows the
// same answer on each provider's card (server/settings.js public()).
//   'mock'        the mock: nothing to read
//   'local'       this computer (127.0.0.1, localhost, [::1]): no limit
//   'ollama'      ollama.com with a key: GET https://ollama.com/api/balance and /api/usage
//   'deepseek'    api.deepseek.com with a key: GET https://api.deepseek.com/user/balance
//   'openrouter'  openrouter.ai with a key: GET https://openrouter.ai/api/v1/key
//   'needKey'     one of those three hosts, but no key yet
//   'headers'     any other host: the x-ratelimit-* headers of the last answer, when the provider sends them
export const isLocalURL = (u) => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(u || '');
const OFFICIAL = { 'ollama.com': 'ollama', 'api.deepseek.com': 'deepseek', 'openrouter.ai': 'openrouter' };

export function hostOf(u) {
  try {
    return new URL(u).host.toLowerCase();
  } catch {
    return '';
  }
}

export function usageWayOf({ kind = '', baseURL = '', hasKey = false } = {}) {
  if (kind === 'mock') return 'mock';
  if (isLocalURL(baseURL)) return 'local';
  const official = OFFICIAL[hostOf(baseURL)];
  if (official) return hasKey ? official : 'needKey';
  return 'headers';
}
