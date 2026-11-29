// Rough token estimate: ASCII ~4 chars/token, CJK and other scripts ~0.75 token/char.
// Only used for visuals (wall HP, coin drops) — never for billing.
export function estimateTokens(text = '') {
  let ascii = 0;
  let other = 0;
  for (const ch of String(text)) {
    if (ch.charCodeAt(0) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other * 0.75);
}

export const IMAGE_TOKENS = 1100;

// message content can be a string or an array of { type: 'text' | 'image_url' } parts
export function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((p) => p && p.type === 'text').map((p) => p.text || '').join('\n');
  return '';
}

export function imageCount(content) {
  return Array.isArray(content) ? content.filter((p) => p && p.type === 'image_url').length : 0;
}

export function messageTokens(msg) {
  if (!msg) return 0;
  let n = 4 + estimateTokens(contentText(msg.content)) + imageCount(msg.content) * IMAGE_TOKENS;
  if (Array.isArray(msg.tool_calls)) n += estimateTokens(JSON.stringify(msg.tool_calls));
  return n;
}

// split a user message into its typed prompt and its attachments (files + images)
export function splitAttachments(msg) {
  if (!msg) return { prompt: 0, attach: 0, files: 0, images: 0 };
  const text = contentText(msg.content);
  const blocks = text.match(/<attachment[\s\S]*?<\/attachment>/g) || [];
  const attachText = blocks.join('');
  const images = imageCount(msg.content);
  const attach = estimateTokens(attachText) + images * IMAGE_TOKENS;
  return { prompt: Math.max(1, messageTokens(msg) - attach), attach, files: blocks.length, images };
}
