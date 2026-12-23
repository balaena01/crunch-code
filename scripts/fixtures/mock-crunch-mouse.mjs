// Deterministic mock stdio JSON-RPC 2.0 server matching crunch-mouse-mcp (Phase 3).
// Used by scripts/computer-use-test.mjs so tests run cross-platform with zero live window disruption.
import readline from 'node:readline';
import { blank, encodePNG } from '../../server/characters/png.js';

// A synthetic 1920x1080 window with a blue target at the center. No native decoder or desktop.
process.env.CRUNCH_IMG = 'off';
const frames = new Map();
let snapshotSeq = 0;
let paintedAt = 0;
let treeSeq = 0;
const recovery = new Map();
const diagnostic = 'mock-private-data:image/png;base64,iVBORw0KGgo';
const observe = (background) => ({
  next_step: background ? 'verify_then_finish_or_take_new_step' : 'observe_only',
  retry_automatically: false, extra: diagnostic,
});

function deliveryFailure(delivery) {
  const receipt = { error: diagnostic, delivery, retry_automatically: false, extra: diagnostic };
  if (delivery === 'uncertain') Object.assign(receipt, { may_have_executed: true, next_step: 'observe_before_new_action' });
  if (delivery === 'not_sent') receipt.next_step = 'observe_only_until_background';
  const result = textResult(receipt);
  result.content.push({ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo' });
  return { ...result, isError: true };
}
// Minimal standard baseline 4:4:4 DC-only JPEG encoder for deterministic synthetic frames.
const DC_COUNTS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_CODES = [
  [0, 2], [2, 3], [3, 3], [4, 3], [5, 3], [6, 3],
  [14, 4], [30, 5], [62, 6], [126, 7], [254, 8], [510, 9],
];
function encodeSyntheticJPEG({ width, height, data }) {
  const out = [];
  const u16 = (v) => { out.push((v >> 8) & 0xff, v & 0xff); };
  out.push(0xff, 0xd8); // SOI
  // DQT (table 0, all 1s)
  out.push(0xff, 0xdb); u16(67); out.push(0);
  for (let i = 0; i < 64; i++) out.push(1);
  // SOF0 (baseline DCT, 8-bit, 3 components 1x1)
  out.push(0xff, 0xc0); u16(17); out.push(8); u16(height); u16(width); out.push(3);
  out.push(1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0);
  // DHT DC table 0
  out.push(0xff, 0xc4); u16(19 + 12); out.push(0x00);
  for (const c of DC_COUNTS) out.push(c);
  for (let s = 0; s < 12; s++) out.push(s);
  // DHT AC table 0 (EOB only)
  out.push(0xff, 0xc4); u16(19 + 1); out.push(0x10);
  out.push(1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x00);
  // SOS
  out.push(0xff, 0xda); u16(12); out.push(3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 63, 0);
  let bitBuf = 0;
  let bitCount = 0;
  const putBits = (val, n) => {
    for (let i = n - 1; i >= 0; i--) {
      bitBuf = (bitBuf << 1) | ((val >> i) & 1);
      if (++bitCount === 8) {
        out.push(bitBuf);
        if (bitBuf === 0xff) out.push(0x00);
        bitBuf = 0;
        bitCount = 0;
      }
    }
  };
  const pred = [0, 0, 0];
  const writeDC = (comp, dc) => {
    const diff = dc - pred[comp];
    pred[comp] = dc;
    const abs = diff < 0 ? -diff : diff;
    const cat = abs === 0 ? 0 : (32 - Math.clz32(abs));
    const [code, len] = DC_CODES[cat];
    putBits(code, len);
    if (cat > 0) putBits(diff < 0 ? diff + ((1 << cat) - 1) : diff, cat);
    putBits(0, 1); // AC EOB
  };
  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      let sy = 0, scb = 0, scr = 0, cnt = 0;
      const yEnd = Math.min(by + 8, height);
      const xEnd = Math.min(bx + 8, width);
      for (let y = by; y < yEnd; y++) {
        for (let x = bx; x < xEnd; x++) {
          const o = (y * width + x) * 4;
          const r = data[o], g = data[o + 1], b = data[o + 2];
          sy += 0.299 * r + 0.587 * g + 0.114 * b;
          scb += -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
          scr += 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
          cnt++;
        }
      }
      writeDC(0, Math.max(-1024, Math.min(1016, Math.round((sy / cnt - 128) * 8))));
      writeDC(1, Math.max(-1024, Math.min(1016, Math.round((scb / cnt - 128) * 8))));
      writeDC(2, Math.max(-1024, Math.min(1016, Math.round((scr / cnt - 128) * 8))));
    }
  }
  if (bitCount > 0) putBits((1 << (8 - bitCount)) - 1, 8 - bitCount);
  out.push(0xff, 0xd9); // EOI
  return Buffer.from(out);
}

function syntheticFrame(args, srcW = 1920, srcH = 1080) {
  const fmt = args.format === 'jpeg' ? 'jpeg' : 'png';
  const scale = Math.min(1, (args.max_width || srcW) / srcW, (args.max_height || srcH) / srcH);
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));
  const painted = performance.now() >= paintedAt;
  const key = fmt + ':' + width + 'x' + height + ':' + painted;
  if (!frames.has(key)) {
    const frame = blank(width, height);
    const pixels = new Uint32Array(frame.data.buffer);
    pixels.fill(0xfff8f8f8);
    for (let y = 0; y < height; y++) {
      if (y % 32 === 0) pixels.fill(0xffaaaaaa, y * width, (y + 1) * width);
      if (painted && Math.abs(y - height / 2) < 15) pixels.fill(0xffff0000, y * width + width / 2 - 32, y * width + width / 2 + 32);
    }
    const buf = fmt === 'jpeg' ? encodeSyntheticJPEG(frame) : encodePNG(frame);
    frames.set(key, {
      width, height, data: buf.toString('base64'), bytes: buf.length,
      mimeType: fmt === 'jpeg' ? 'image/jpeg' : 'image/png',
    });
  }
  return frames.get(key);
}

const argv = process.argv.slice(2);
let kernelPath = null;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--kernel' && argv[i + 1]) {
    kernelPath = argv[++i];
  }
}

const kernelMode = kernelPath ? 'lean4' : 'rust_mirror';
let emergencyStopped = false;
let emergencyStopReason = null;
let cursorSeq = 1;
let checksTotal = 0;

// window_id -> agent_id
const windowOwners = new Map();
// agent_id -> cursor object
const cursorsByAgent = new Map();
// paused agent_ids
const pausedAgents = new Set();
// Mock top-level windows
const mockWindows = [
  {
    canonical_id: 'win:00010A00:4242:1700000000',
    hwnd: 0x00010a00,
    pid: 4242,
    app_name: 'notepad.exe',
    title: 'Mock Notes - Notepad',
    class_name: 'Notepad',
    dpi: 96,
    minimized: false,
    available_backends: ['PostMessage', 'UiAutomation'],
  },
  {
    canonical_id: 'win:00020B00:5151:1700000001',
    hwnd: 0x00020b00,
    pid: 5151,
    app_name: 'Code.exe',
    title: 'Crunch Code - Mock Editor',
    class_name: 'Chrome_WidgetWin_1',
    dpi: 120,
    minimized: false,
    available_backends: ['Cdp', 'UiAutomation'],
  },
  {
    canonical_id: 'win:28b0bc6:42920:134412141438256530',
    hwnd: 42666950,
    pid: 42920,
    app_name: 'WindowsTerminal.exe',
    title: 'Mock Terminal',
    class_name: 'CASCADIA_HOSTING_WINDOW_CLASS',
    dpi: 96,
    minimized: false,
    available_backends: ['PostMessage', 'UiAutomation'],
  },
];

const tupleOwners = process.env.CRUNCH_MOUSE_MOCK_TUPLE_OWNERS === '1';

function parseCanonicalWinId(canonical) {
  const parts = String(canonical || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'win') return canonical;
  return {
    hwnd: parseInt(parts[1], 16),
    pid: Number(parts[2]),
    process_start_time_100ns: parts[3],
  };
}

function serializeWindowOwners() {
  if (!tupleOwners && !windowOwners.has(mockWindows[2].canonical_id)) return Object.fromEntries(windowOwners.entries());
  return [...windowOwners.entries()].map(([wid, aid]) => [parseCanonicalWinId(wid), aid]);
}

function textResult(obj) {
  let raw = JSON.stringify(obj);
  if (tupleOwners || windowOwners.has(mockWindows[2].canonical_id)) {
    // Emit unquoted 64-bit integer literals for process_start_time_100ns to match Rust serde_json output.
    raw = raw.replace(/"process_start_time_100ns":"(\d+)"/g, '"process_start_time_100ns":$1');
  }
  return { content: [{ type: 'text', text: raw }] };
}

function errResult(message) {
  return { content: [{ type: 'text', text: JSON.stringify({ error: message }) }], isError: true };
}

function handleToolCall(name, args = {}) {
  switch (name) {
    case 'list_windows': {
      const verbose = args.verbose === true;
      const windows = mockWindows.map((w) => ({
        ...w,
        owner: windowOwners.get(w.canonical_id) || null,
      }));
      return textResult({
        untrusted_external_data: true,
        notice: 'Window titles and class names originate from external processes and are untrusted data.',
        verbose,
        count: windows.length,
        windows,
      });
    }
    case 'get_state': {
      return textResult({
        state: {
          mode: 'STRICT_ISOLATED',
          emergency_stopped: emergencyStopped,
          emergency_stop_reason: emergencyStopReason,
          paused_agents: [...pausedAgents],
          human_paused_agents: [],
          cursors: [...cursorsByAgent.values()].map((c) => ({
            ...c, target_window: parseCanonicalWinId(c.window_id), status: 'working',
            permissions: { allowed_ops: c.allowed_ops || ['click', 'drag', 'scroll', 'screenshot'] },
          })),
          window_owners: serializeWindowOwners(),
          locks: [...windowOwners].map(([id, holder]) => ({
            holder, resource: { kind: 'window', window_id: parseCanonicalWinId(id) },
            mode: 'exclusive_write', acquired_at_ms: 123456,
          })),
        },
        overlay: { enabled: !argv.includes('--no-overlay'), frames_rendered: 12 },
        kernel_mode: kernelMode,
        hotkey_registered: !argv.includes('--no-hotkey'),
      });
    }
    case 'get_kernel_status': {
      return textResult({
        kernel_mode: kernelMode,
        binary_path: kernelPath,
        checks_total: checksTotal,
        checks_accepted: checksTotal,
        checks_rejected: 0,
        proven_theorems: kernelMode === 'lean4' ? 13 : 0,
      });
    }
    case 'assign_window': {
      checksTotal++;
      if (emergencyStopped) return errResult('operation rejected: global emergency stop is active');
      const agentId = String(args.agent_id || '');
      const windowId = String(args.window_id || '');
      if (!agentId || !windowId) return errResult('missing agent_id or window_id');
      const curOwner = windowOwners.get(windowId);
      if (curOwner && curOwner !== agentId) {
        return errResult(`window ${windowId} is exclusively owned by ${curOwner}`);
      }
      const win = mockWindows.find((w) => w.canonical_id === windowId);
      if (!win) return errResult(`unknown window_id ${windowId}`);
      windowOwners.set(windowId, agentId);
      const cursor = {
        cursor_id: `cur-${cursorSeq++}`,
        agent_id: agentId,
        window_id: windowId,
        task_id: args.task_id || null,
        task_progress: 0,
        activity_label: null,
        allowed_ops: Array.isArray(args.allowed_ops) ? args.allowed_ops : null,
        character: {
          character_id: args.character_id || null,
          character_name: args.character_name || null,
          icon_path: args.icon_path || null,
        },
        color: args.color || '#4CC9F0',
      };
      cursorsByAgent.set(agentId, cursor);
      return textResult({
        assigned: true,
        kernel_mode: kernelMode,
        cursor,
        window: { ...win, owner: agentId },
      });
    }
    case 'unassign_window': {
      checksTotal++;
      const agentId = String(args.agent_id || '');
      const windowId = String(args.window_id || '');
      const curOwner = windowOwners.get(windowId);
      if (curOwner !== agentId) return errResult(`agent ${agentId} does not own ${windowId}`);
      windowOwners.delete(windowId);
      recovery.delete(windowId);
      cursorsByAgent.delete(agentId);
      return textResult({ unassigned: true, agent_id: agentId, window_id: windowId });
    }
    case 'handoff_window': {
      checksTotal++;
      if (emergencyStopped) return errResult('operation rejected: global emergency stop is active');
      const fromId = String(args.from_agent_id || '');
      const toId = String(args.to_agent_id || '');
      const windowId = String(args.window_id || '');
      if (windowOwners.get(windowId) !== fromId) {
        return errResult(`handoff rejected: ${fromId} does not own ${windowId}`);
      }
      windowOwners.set(windowId, toId);
      cursorsByAgent.delete(fromId);
      const nextCursor = {
        cursor_id: `cur-${cursorSeq++}`,
        agent_id: toId,
        window_id: windowId,
        task_id: args.to_task_id || null,
        task_progress: 0,
        activity_label: args.note || null,
        character: {
          character_id: args.character_id || null,
          character_name: args.character_name || null,
          icon_path: args.icon_path || null,
        },
        color: args.color || '#F72585',
      };
      cursorsByAgent.set(toId, nextCursor);
      return textResult({
        handed_off: true,
        handoff: {
          from_agent_id: fromId,
          to_agent_id: toId,
          window_id: windowId,
          to_task_id: args.to_task_id || null,
          note: args.note || null,
          kernel_mode: kernelMode,
          cursor: nextCursor,
        },
      });
    }
    case 'update_task_progress': {
      const agentId = String(args.agent_id || '');
      const cur = cursorsByAgent.get(agentId);
      if (!cur) return errResult(`no active cursor for agent ${agentId}`);
      if (args.task_id !== undefined) cur.task_id = args.task_id;
      if (args.progress !== undefined) cur.task_progress = Math.max(0, Math.min(100, Number(args.progress)));
      if (args.activity_label !== undefined) cur.activity_label = args.activity_label;
      return textResult({ cursor: cur });
    }
    case 'screenshot': {
      const agentId = String(args.agent_id || '');
      if (!agentId) return errResult('missing agent_id');
      const winRect = { left: 120, top: 80, right: 2040, bottom: 1160 };
      let capRect = winRect;
      if (args.crop_rect && typeof args.crop_rect === 'object') {
        const left = Math.max(winRect.left, Math.min(winRect.right - 1, Math.round(Number(args.crop_rect.left))));
        const top = Math.max(winRect.top, Math.min(winRect.bottom - 1, Math.round(Number(args.crop_rect.top))));
        const right = Math.max(left + 1, Math.min(winRect.right, Math.round(Number(args.crop_rect.right))));
        const bottom = Math.max(top + 1, Math.min(winRect.bottom, Math.round(Number(args.crop_rect.bottom))));
        if ([left, top, right, bottom].every(Number.isFinite)) capRect = { left, top, right, bottom };
      }
      const { width, height, data: imgBase64, bytes, mimeType } = syntheticFrame(
        args, capRect.right - capRect.left, capRect.bottom - capRect.top,
      );
      const metaJson = {
        untrusted_external_data: true,
        status: { status: 'captured', method: 'wgc_hw_pooled' },
        transfer: { kind: 'full' },
        base64_bytes_len: imgBase64.length,
        image_bytes_len: bytes,
        meta: {
          snapshot_id: 'snap-' + (++snapshotSeq),
          generation: snapshotSeq, dpi: 96, captured_at_ms: Date.now(),
          window_id: parseCanonicalWinId(args.window_id),
          window_rect: winRect, capture_rect: capRect, image_size: { width, height },
          client_rect: { left: 128, top: 112, right: 2032, bottom: 1152 },
        },
        agent_id: agentId,
        cursor_id: args.cursor_id || null,
        grid: args.grid === true,
        grid_step: args.grid_step !== undefined ? Number(args.grid_step) : 100,
        mime_type: mimeType,
        png_bytes_len: bytes,
        ...(args.include_diff === true ? {
          diff: {
            changed_ratio: 0.125,
            raw_note: diagnostic,
            changed_regions: [
              {
                left: 0,
                top: 0,
                right: Math.min(80, width),
                bottom: Math.min(40, height),
                width: Math.min(80, width),
                height: Math.min(40, height),
                cx: Math.floor(Math.min(80, width) / 2),
                cy: Math.floor(Math.min(40, height) / 2),
                changed_pixels: Math.min(80, width) * Math.min(40, height),
                extra_secret: diagnostic,
              },
            ],
          },
        } : {}),
      };
      const step = recovery.get(args.window_id);
      if (step) {
        Object.assign(metaJson, observe(step.background));
        if (step.background) step.snapshot = metaJson.meta.snapshot_id;
      }
      const { content } = textResult(metaJson);
      if (args.include_image !== false) {
        content.push({ type: 'image', mimeType, data: imgBase64 });
      }
      return { content };
    }
    case 'wait_until': {
      const fail = error_code => ({ ...textResult({ error_code, message: 'private diagnostic' }), isError: true });
      const { agent_id, cursor_id, condition, timeout_ms = 5000 } = args;
      const window_id = [...windowOwners.keys()].find(id => id.toLowerCase() === args.window_id?.toLowerCase());
      if (!agent_id || !window_id || windowOwners.get(window_id) !== agent_id) return fail('window_not_owned');
      if (!cursor_id || cursorsByAgent.get(agent_id)?.cursor_id !== cursor_id || 'sensitive' in args ||
          !['text_appears', 'text_disappears'].includes(condition?.kind) ||
          typeof condition.text !== 'string' || !condition.text.trim() || [...condition.text].length > 256) {
        return fail('invalid_argument');
      }
      if (condition.text === 'limit') return fail('wait_limit_exceeded');
      if (condition.text === 'legacy') {
        return { ...textResult({ error: "unknown tool 'wait_until'", error_code: 'invalid_argument' }), isError: true };
      }
      if (condition.text === 'failure') return errResult('private diagnostic');
      const met = (condition.text === 'Done') === (condition.kind === 'text_appears');
      return textResult({
        untrusted_external_data: true, status: met ? 'met' : 'timeout', stop_required: false,
        window_id, condition_kind: condition.kind, elapsed_ms: met ? 0 : timeout_ms,
        polls: 1, incomplete_polls: 0, timeout_reason: met ? null : 'condition_not_met',
        error_code: null, pause_reason: null, last_error: 'private diagnostic', extra: 'private diagnostic',
      });
    }
    case 'get_ui_tree': {
      const agentId = String(args.agent_id || '');
      const windowId = String(args.window_id || '');
      if (!agentId || !windowId) return errResult('missing agent_id or window_id');
      const step = recovery.get(windowId);
      if (step) {
        step.tree = 'tree-' + (++treeSeq);
        const hint = observe(step.background);
        step.background = true;
        return textResult({ ...hint, tree_id: step.tree, window_id: parseCanonicalWinId(windowId),
          compact: true, untrusted_external_data: true,
          elements: [{ element_id: 'el-next', name: step.done ? 'Complete' : 'Next' }] });
      }
      return textResult({
        window_id: windowId,
        agent_id: agentId,
        cursor_id: args.cursor_id || null,
        root: { id: 'el-root', name: 'Mock App Window', control_type: 'Window', children: [{ id: 'el-btn-1', name: 'Save', control_type: 'Button' }] },
      });
    }
    case 'move':
    case 'click':
    case 'drag':
    case 'scroll':
    case 'type_text':
    case 'press_key':
    case 'invoke_element':
    case 'batch_actions': {
      checksTotal++;
      if (emergencyStopped) return errResult('operation rejected: global emergency stop is active');
      const agentId = String(args.agent_id || '');
      const cursorId = String(args.cursor_id || '');
      const windowId = String(args.window_id || '');
      if (!agentId || !cursorId || !windowId) return errResult(`missing required agent_id/cursor_id/window_id for ${name}`);
      if (windowOwners.get(windowId) !== agentId) return errResult(`unauthorized: ${agentId} does not own ${windowId}`);
      const cur = cursorsByAgent.get(agentId);
      if (!cur || cur.cursor_id !== cursorId) return errResult(`invalid cursor_id ${cursorId} for ${agentId}`);
      if (pausedAgents.has(agentId)) return errResult(`agent ${agentId} is paused`);
      if ('after_image' in args) return errResult('unexpected host option');
      if (name === 'batch_actions') {
        if ('sensitive' in args) return errResult('unexpected host option');
        const list = Array.isArray(args.actions) ? args.actions : [];
        if (list.length < 1 || list.length > 20) return errResult('invalid actions length');
        const results = list.map((step, index) => ({
          index,
          op: step.op,
          dispatched: true,
          backend: step.op === 'sleep' ? 'sleep' : 'PostMessage',
          latency_ms: 2,
          extra_raw: diagnostic,
        }));
        return textResult({
          ok: true,
          dispatched: true,
          stopped_early: false,
          total: list.length,
          completed: list.length,
          succeeded: list.length,
          latency_ms: list.length * 2,
          verification: { status: 'unverified', reason: 'synthetic batch' },
          side_effects: {
            moved_physical_cursor: false, changed_foreground_window: false, modified_clipboard: false,
            dispatched_to_target: true, may_have_executed: true,
          },
          action: 'batch_actions',
          agent_id: agentId,
          cursor_id: cursorId,
          window_id: windowId,
          kernel_mode: kernelMode,
          results,
          extra_raw: diagnostic,
        });
      }
      if (args.mock_delivery) return deliveryFailure(args.mock_delivery);
      if (cur.task_id === 'focus-replay') {
        const step = recovery.get(windowId);
        if (step && (!step.background || (name === 'invoke_element'
          ? !step.tree || args.tree_id !== step.tree || args.element_id !== 'el-next'
          : !step.snapshot || args.snapshot_id !== step.snapshot))) return deliveryFailure('not_sent');
        if (step) recovery.delete(windowId);
        if (name === 'click' && args.x === 41) {
          recovery.set(windowId, { background: false });
          return textResult({
            dispatched: true, verification: { status: 'unverified', reason: diagnostic },
            side_effects: { changed_foreground_window: true, focus_warning: diagnostic, dispatched_to_target: true,
              moved_physical_cursor: false, modified_clipboard: false, may_have_executed: true },
            next_step: 'observe_only_until_background', retry_automatically: false, extra: diagnostic,
          });
        }
        if (name === 'click' && args.x === 42) {
          recovery.set(windowId, { background: true });
          return deliveryFailure('uncertain');
        }
        if (name === 'invoke_element') recovery.set(windowId, { background: false, done: true });
      }
      if (name === 'click' && args.mock_paint_ms) paintedAt = performance.now() + args.mock_paint_ms;
      return textResult({
        ok: true,
        dispatched: true,
        verification: args.verify ? { status: 'verified', evidence: 'synthetic event' } : { status: 'unverified', reason: 'synthetic input' },
        side_effects: {
          moved_physical_cursor: false, changed_foreground_window: false, modified_clipboard: false,
          dispatched_to_target: true, may_have_executed: true,
        },
        action: name,
        agent_id: agentId,
        cursor_id: cursorId,
        window_id: windowId,
        kernel_mode: kernelMode,
        ...(args.duration_ms !== undefined ? { duration_ms: Number(args.duration_ms) } : {}),
        ...(args.wait_after_ms !== undefined ? { wait_after_ms: Number(args.wait_after_ms) } : {}),
      });
    }
    case 'pause': {
      const agentId = String(args.agent_id || '');
      if (!agentId) return errResult('missing agent_id');
      pausedAgents.add(agentId);
      return textResult({ paused: agentId });
    }
    case 'resume': {
      const agentId = String(args.agent_id || '');
      if (!agentId) return errResult('missing agent_id');
      if (emergencyStopped) return errResult('cannot resume while global emergency stop is active');
      pausedAgents.delete(agentId);
      return textResult({ resumed: agentId });
    }
    case 'emergency_stop': {
      checksTotal++;
      if (args.reset === true) {
        emergencyStopped = false;
        emergencyStopReason = null;
        return textResult({ emergency_stopped: false });
      }
      emergencyStopped = true;
      emergencyStopReason = String(args.reason || 'software emergency_stop tool call');
      const released = cursorsByAgent.size;
      return textResult({
        emergency_stopped: true,
        reason: emergencyStopReason,
        released_held_inputs: released,
      });
    }
    default:
      return errResult(`unknown tool '${name}'`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (raw) => {
  const line = raw.trim();
  if (!line) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: `Parse error: ${err.message}` } })}\n`);
    return;
  }
  if (msg.id === undefined || msg.id === null) return; // notification
  let response;
  if (msg.method === 'initialize') {
    response = {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'crunch-mouse-mock', version: '0.1.0' },
      },
    };
  } else if (msg.method === 'ping') {
    response = { jsonrpc: '2.0', id: msg.id, result: {} };
  } else if (msg.method === 'tools/list') {
    response = { jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'wait_until', inputSchema: { type: 'object' } }] } };
  } else if (msg.method === 'tools/call') {
    const p = msg.params || {};
    if (p.name === 'wait_until' && p.arguments?.condition?.text === 'legacy-rpc') {
      response = { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unknown tool: wait_until private diagnostic' } };
    } else {
      response = { jsonrpc: '2.0', id: msg.id, result: handleToolCall(p.name, p.arguments || {}) };
    }
    if (p.name === 'screenshot' && p.arguments?.mock_delay_ms) {
      await new Promise((resolve) => setTimeout(resolve, p.arguments.mock_delay_ms));
    }
    if (p.name === 'click' && p.arguments?.wait_after_ms > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(p.arguments.wait_after_ms, 5000)));
    }
  } else {
    response = { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
  process.stdout.write(`${JSON.stringify(response)}\n`);
});

rl.on('close', () => {
  windowOwners.clear();
  cursorsByAgent.clear();
  process.exit(0);
});
