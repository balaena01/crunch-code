// Deterministic mock stdio JSON-RPC 2.0 server matching crunch-mouse-mcp (Phase 3).
// Used by scripts/computer-use-test.mjs so tests run cross-platform with zero live window disruption.
import readline from 'node:readline';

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
  if (!tupleOwners) return Object.fromEntries(windowOwners.entries());
  return [...windowOwners.entries()].map(([wid, aid]) => [parseCanonicalWinId(wid), aid]);
}

function textResult(obj) {
  let raw = JSON.stringify(obj);
  if (tupleOwners) {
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
          cursors: [...cursorsByAgent.values()],
          window_owners: serializeWindowOwners(),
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
      // 1x1 transparent PNG (valid PNG signature + IHDR/IDAT/IEND)
      const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const metaJson = {
        untrusted_external_data: true,
        status: { Captured: { method: 'Wgc' } },
        meta: {
          snapshot_id: 'snap-mock-1',
          window_id: args.window_id || null,
          image_size: { width: 1, height: 1 },
          window_rect: { left: 0, top: 0, right: 800, bottom: 600 },
          client_rect: { left: 8, top: 32, right: 792, bottom: 592 },
        },
        agent_id: agentId,
        cursor_id: args.cursor_id || null,
        grid: args.grid === true,
        grid_step: args.grid_step !== undefined ? Number(args.grid_step) : 100,
        mime_type: 'image/png',
        png_bytes_len: Buffer.from(pngBase64, 'base64').length,
      };
      const content = [{ type: 'text', text: JSON.stringify(metaJson) }];
      if (args.include_image !== false) {
        content.push({ type: 'image', mimeType: 'image/png', data: pngBase64 });
      }
      return { content };
    }
    case 'get_ui_tree': {
      const agentId = String(args.agent_id || '');
      const windowId = String(args.window_id || '');
      if (!agentId || !windowId) return errResult('missing agent_id or window_id');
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
    case 'invoke_element': {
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
      return textResult({
        ok: true,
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
rl.on('line', (raw) => {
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
        serverInfo: { name: 'crunch-mouse-mock', version: '0.3.0-mock' },
      },
    };
  } else if (msg.method === 'ping') {
    response = { jsonrpc: '2.0', id: msg.id, result: {} };
  } else if (msg.method === 'tools/list') {
    response = { jsonrpc: '2.0', id: msg.id, result: { tools: [] } };
  } else if (msg.method === 'tools/call') {
    const p = msg.params || {};
    response = { jsonrpc: '2.0', id: msg.id, result: handleToolCall(p.name, p.arguments || {}) };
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
