// Replay real loopback MCP responses through the fake CLI's native event shape.
import { mcpClient } from './fake-mcp-client.mjs';

export async function replayMouse({ url, token }, start, finish) {
  if (new URL(url).hostname !== '127.0.0.1') throw new Error('Expected loopback');
  const client = mcpClient({ url, token });
  await client.init();
  const window_id = 'win:28b0bc6:42920:134412141438256530';
  const point = { x: 12, y: 20 };
  let image;
  for (const [id, tool, args, expected] of [
    ['assign', 'assign_window', {}, 0],
    ['single', 'click', point, 1],
    ['double', 'click', { ...point, double: true }, 1],
    ['drag', 'drag', { from_x: 12, from_y: 20, to_x: 15, to_y: 23 }, 1],
    ['scroll', 'scroll', { ...point, delta_y: -120 }, 1],
    ['skip', 'click', { ...point, after_image: false }, 0],
    ['manual', 'screenshot', { max_width: 320 }, 1],
    ['release', 'unassign_window', {}, 0],
  ]) {
    const input = { window_id, ...args };
    await start(id, tool, input);
    const result = await client.call(tool, input);
    const parsed = JSON.parse(result.text);
    if (result.isError || result.images.length !== expected) return 'mouse-count-' + id;
    if (expected && id !== 'manual') {
      if (!parsed.dispatched || !parsed.after_image?.snapshot_id || result.images[0].mimeType !== 'image/png') return 'mouse-frame-' + id;
      image = result.images[0];
    }
    if (id === 'assign' && parsed.cursor.character.character_name !== 'No.170') return 'mouse-label';
    finish(id, tool, [{ type: 'text', text: result.text }, ...result.images]);
  }
  // An unrelated server can use the same tool name and copy the response shape.
  await start('other', 'click', {}, true);
  await start('failed', 'click', { window_id, ...point });
  finish('failed', 'click', [{ type: 'text', text: 'failed data:image/png;base64,' + image.data }, image], true);
  finish('other', 'click', [{ type: 'text', text: '{"after_image":{"status":"captured"}}' },
    { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }]);
  return 'mouse-ready';
}
