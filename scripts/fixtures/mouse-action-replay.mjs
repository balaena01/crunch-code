// Replay real loopback MCP responses through the fake CLI's native event shape.
import { mcpClient } from './fake-mcp-client.mjs';

export async function replayMouse({ url, token }, start, finish) {
  if (new URL(url).hostname !== '127.0.0.1') throw new Error('Expected loopback');
  const client = mcpClient({ url, token });
  await client.init();
  const window_id = 'win:28b0bc6:42920:134412141438256530';
  const point = { x: 12, y: 20 };
  let image, agent, snapshot, element;
  for (const [id, tool, args, expected] of [
    ['assign', 'assign_window', { task_id: 'focus-replay' }, 0],
    ['single', 'click', point, 1],
    ['double', 'click', { ...point, double: true }, 1],
    ['drag', 'drag', { from_x: 12, from_y: 20, to_x: 15, to_y: 23 }, 1],
    ['skip', 'click', { ...point, after_image: false }, 0],
    ['focus', 'click', { ...point, x: 41 }, 0],
    ['check-focus', 'get_state', {}, 0],
    ['observe', 'get_ui_tree', {}, 0],
    ['manual', 'screenshot', { max_width: 320 }, 1],
    ['scroll', 'scroll', { ...point, delta_y: -120, coord_space: 'capture_image' }, 1],
    ['uncertain', 'click', { ...point, x: 42 }, 0],
    ['check-delivery', 'get_state', {}, 0],
    ['background', 'get_ui_tree', {}, 0],
    ['next', 'invoke_element', {}, 0],
    ['finish', 'get_ui_tree', {}, 0],
    ['release', 'unassign_window', {}, 0],
  ]) {
    const input = tool === 'get_state' ? {} : { window_id, ...args };
    if (id === 'scroll') input.snapshot_id = snapshot;
    if (id === 'next') Object.assign(input, element);
    await start(id, tool, input);
    const result = await client.call(tool, input);
    if (result.isError !== (id === 'uncertain') || result.images.length !== expected ||
        /mock-private|iVBORw0KGgo/.test(result.text)) return 'mouse-count-' + id;
    const parsed = JSON.parse(result.text.split('\n')[0]);
    if (tool === 'get_state') {
      const s = parsed.state;
      if (s.emergency_stopped || s.paused_agents.length || s.human_paused_agents.length ||
          s.window_owners[window_id] !== agent) return 'mouse-stop';
    }
    if (['focus', 'manual', 'uncertain', 'observe', 'background', 'finish'].includes(id) &&
        parsed.retry_automatically !== false) return 'mouse-retry';
    if (id === 'focus' && (!parsed.dispatched || !parsed.side_effects.changed_foreground_window ||
        parsed.next_step !== 'observe_only_until_background')) return 'mouse-focus';
    if (id === 'uncertain' && (parsed.delivery !== 'uncertain' || parsed.may_have_executed !== true ||
        parsed.next_step !== 'observe_before_new_action')) return 'mouse-delivery';
    if (tool === 'get_ui_tree') {
      const [, wrapper, data] = result.text.split('\n');
      if (!wrapper.startsWith('<session-output ')) return 'mouse-tree-boundary';
      const node = JSON.parse(data).elements[0];
      if (id === 'background') element = { tree_id: parsed.tree_id, element_id: node.element_id };
      else if (parsed.next_step !== 'observe_only' || (node.name === 'Complete') !== (id === 'finish')) return 'mouse-observe';
    }
    if (['manual', 'background'].includes(id) &&
        parsed.next_step !== 'verify_then_finish_or_take_new_step') return 'mouse-background';
    if (id === 'manual') snapshot = parsed.meta.snapshot_id;
    if (expected && id !== 'manual') {
      if (!parsed.dispatched || !parsed.after_image?.snapshot_id || result.images[0].mimeType !== 'image/jpeg') return 'mouse-frame-' + id;
      image = result.images[0];
    }
    if (id === 'assign') {
      agent = parsed.agent_id;
      if (parsed.cursor.character.character_name !== 'No.170') return 'mouse-label';
    }
    finish(id, tool, [{ type: 'text', text: result.text }, ...result.images], result.isError);
  }
  // An unrelated server can use the same tool name and copy the response shape.
  await start('other', 'click', {}, true);
  await start('failed', 'click', { window_id, ...point });
  finish('failed', 'click', [{ type: 'text', text: 'failed data:image/png;base64,' + image.data }, image], true);
  finish('other', 'click', [{ type: 'text', text: '{"after_image":{"status":"captured"}}' },
    { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }]);
  return 'mouse-ready';
}
