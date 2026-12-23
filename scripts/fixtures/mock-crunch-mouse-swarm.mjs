// Deterministic mock crunch-mouse stdio JSON-RPC 2.0 server for multi-window Swarm tests.
// Matches the real Rust crunch-mouse-core / crunch-mouse-mcp JSON schemas:
//   - tuple-array window_owners with unquoted 64-bit u64 process_start_time_100ns (from anonymous Windows sample)
//   - screenshot pixel_digest as unquoted JSON u64 integer or null (CaptureResult::pixel_digest: Option<u64>)
//   - get_ui_tree compact=true omits enabled/offscreen (mirrors collect_compact_ui_elements in tools.rs)
//   - get_ui_tree compact=false emits full UiTreeSnapshot root/children with enabled, offscreen, bounding_rect
import crypto from 'node:crypto';
import readline from 'node:readline';
import { blank, encodePNG } from '../../server/characters/png.js';

process.env.CRUNCH_IMG = 'off';

const SAME_PID = 42920;
const SAME_START_TIME = '134412141438256530';

// Three windows from the same process (seats A, B, C) + one separate window (parent session).
const MOCK_WINDOWS = [
  {
    canonical_id: `win:28b0bc6:${SAME_PID}:${SAME_START_TIME}`,
    hwnd: 0x28b0bc6,
    pid: SAME_PID,
    app_name: 'CardTable.exe',
    title: 'Table Window 1',
    class_name: 'Chrome_WidgetWin_1',
    dpi: 96,
    minimized: false,
    available_backends: ['PostMessage', 'UiAutomation'],
    seat: 'A',
  },
  {
    canonical_id: `win:28b0bc7:${SAME_PID}:${SAME_START_TIME}`,
    hwnd: 0x28b0bc7,
    pid: SAME_PID,
    app_name: 'CardTable.exe',
    title: 'Table Window 2',
    class_name: 'Chrome_WidgetWin_1',
    dpi: 96,
    minimized: false,
    available_backends: ['PostMessage', 'UiAutomation'],
    seat: 'B',
  },
  {
    canonical_id: `win:28b0bc8:${SAME_PID}:${SAME_START_TIME}`,
    hwnd: 0x28b0bc8,
    pid: SAME_PID,
    app_name: 'CardTable.exe',
    title: 'Table Window 3',
    class_name: 'Chrome_WidgetWin_1',
    dpi: 96,
    minimized: false,
    available_backends: ['PostMessage', 'UiAutomation'],
    seat: 'C',
  },
  {
    canonical_id: 'win:28b0bc9:5151:1700000001',
    hwnd: 0x28b0bc9,
    pid: 5151,
    app_name: 'Notes.exe',
    title: 'Parent Session Window',
    class_name: 'Notepad',
    dpi: 96,
    minimized: false,
    available_backends: ['PostMessage', 'UiAutomation'],
    seat: null,
  },
];

let emergencyStopped = false;
let emergencyStopReason = null;
let cursorSeq = 1;
let snapshotSeq = 0;
let treeSeq = 0;
let lockAcquiredSeq = 100000;
let checksTotal = 0;

// window_id -> { agentId, acquiredAtMs }
const windowOwners = new Map();
// agent_id -> Map<window_id, cursor>
const cursorsByAgent = new Map();
const pausedAgents = new Set();
const humanPausedAgents = new Map(); // agent_id -> { agent_id, reason }
const foregroundWindows = new Set(); // windows currently in foreground -> observe_only

// Test overrides for deterministic edge-case verification.
const pixelDigestOverrides = new Map(); // window_id -> { mode: 'u64'|'raw'|'omit', value }
const buttonOverrides = new Map(); // seat -> { enabled?: bool, offscreen?: bool, emptyRect?: bool }
let observeDelayMs = 0;

// Synthetic card-table state (lives purely in this test fixture, never in product code).
const table = {
  round: 1,
  turnSeq: 1,
  activeSeat: 'A',
  lastPlayedSeat: null,
  consecutivePasses: 0,
  pile: 'empty',
  gameOver: false,
  transitionDelayMs: 0,
  hands: {
    A: ['8-cut', 'King'],
    B: ['Pass-only'],
    C: ['Pass-only'],
  },
  pendingTimer: null,
  actionLog: [],
  resumeCalls: [],
  emergencyResetCalls: 0,
  pollCounts: new Map(), // window_id -> count
  treeModes: [], // { window_id, compact }
};

const SEATS = ['A', 'B', 'C'];
const seatOfWindow = (wid) => MOCK_WINDOWS.find((w) => w.canonical_id === wid)?.seat || null;
const nextSeat = (s) => SEATS[(SEATS.indexOf(s) + 1) % SEATS.length];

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
  return [...windowOwners.entries()].map(([wid, rec]) => [parseCanonicalWinId(wid), rec.agentId]);
}

// Emit unquoted JSON u64 literals for process_start_time_100ns and marked __U64__:<digits> pixel_digest values
// to match Rust serde_json byte-for-byte.
function textResult(obj) {
  let raw = JSON.stringify(obj);
  raw = raw.replace(/"process_start_time_100ns":"(\d+)"/g, '"process_start_time_100ns":$1');
  raw = raw.replace(/"__U64__:(\d+)"/g, '$1');
  return { content: [{ type: 'text', text: raw }] };
}

function errResult(message) {
  return { content: [{ type: 'text', text: JSON.stringify({ error: message }) }], isError: true };
}

function rectIsEmpty(r) {
  return !r || r.right <= r.left || r.bottom <= r.top;
}

// Build full Rust UiElementNode tree (crates/crunch-mouse-core/src/ui.rs:31-45).
function buildUiTreeRoot(wid) {
  const win = MOCK_WINDOWS.find((w) => w.canonical_id === wid);
  const seat = win?.seat || null;
  if (!seat) {
    return {
      element_id: 'el-root',
      name: win ? win.title : 'Window',
      control_type: 'Window',
      automation_id: '',
      class_name: win ? win.class_name : 'Window',
      bounding_rect: { left: 0, top: 0, right: 640, bottom: 360 },
      enabled: true,
      offscreen: false,
      value: null,
      toggle_state: null,
      supported_patterns: [],
      parent_id: null,
      children: [
        {
          element_id: 'el-note',
          name: 'Parent Notes',
          control_type: 'Document',
          automation_id: 'notes-doc',
          class_name: 'Edit',
          bounding_rect: { left: 8, top: 32, right: 632, bottom: 352 },
          enabled: true,
          offscreen: false,
          value: 'Active',
          toggle_state: null,
          supported_patterns: ['Value'],
          parent_id: 'el-root',
          children: [],
        },
      ],
    };
  }
  const myTurn = !table.gameOver && table.activeSeat === seat;
  const hand = table.hands[seat] || [];
  const statusText = table.gameOver
    ? `Round ${table.round} Game Over`
    : myTurn
      ? `Round ${table.round} Turn ${table.turnSeq} Your Turn`
      : `Round ${table.round} Turn ${table.turnSeq} Waiting`;
  const ov = buttonOverrides.get(seat) || {};
  const playEnabled = ov.enabled !== undefined ? ov.enabled : (myTurn && hand.length > 0 && hand[0] !== 'Pass-only');
  const playOffscreen = ov.offscreen !== undefined ? ov.offscreen : false;
  const playRect = ov.emptyRect ? { left: 0, top: 0, right: 0, bottom: 0 } : { left: 20, top: 260, right: 160, bottom: 310 };
  return {
    element_id: 'el-root',
    name: win ? win.title : `Table Window ${seat}`,
    control_type: 'Window',
    automation_id: `table-win-${seat.toLowerCase()}`,
    class_name: 'Chrome_WidgetWin_1',
    bounding_rect: { left: 0, top: 0, right: 640, bottom: 360 },
    enabled: true,
    offscreen: false,
    value: null,
    toggle_state: null,
    supported_patterns: [],
    parent_id: null,
    children: [
      {
        element_id: 'el-status',
        name: statusText,
        control_type: 'Text',
        automation_id: 'turn-status',
        class_name: '',
        bounding_rect: { left: 20, top: 20, right: 400, bottom: 50 },
        enabled: true,
        offscreen: false,
        value: `Seat ${seat} Pile ${table.pile}`,
        toggle_state: null,
        supported_patterns: [],
        parent_id: 'el-root',
        children: [],
      },
      {
        element_id: 'el-hand',
        name: `Hand: ${hand.join(', ') || 'empty'}`,
        control_type: 'Text',
        automation_id: 'seat-hand',
        class_name: '',
        bounding_rect: { left: 20, top: 60, right: 400, bottom: 90 },
        enabled: true,
        offscreen: false,
        value: String(hand.length),
        toggle_state: null,
        supported_patterns: [],
        parent_id: 'el-root',
        children: [],
      },
      {
        element_id: 'el-play',
        name: 'Play',
        control_type: 'Button',
        automation_id: 'btn-play',
        class_name: '',
        bounding_rect: playRect,
        enabled: playEnabled,
        offscreen: playOffscreen,
        value: hand[0] || null,
        toggle_state: null,
        supported_patterns: ['Invoke'],
        parent_id: 'el-root',
        children: [],
      },
      {
        element_id: 'el-pass',
        name: 'Pass',
        control_type: 'Button',
        automation_id: 'btn-pass',
        class_name: '',
        bounding_rect: { left: 180, top: 260, right: 320, bottom: 310 },
        enabled: myTurn,
        offscreen: false,
        value: null,
        toggle_state: null,
        supported_patterns: ['Invoke'],
        parent_id: 'el-root',
        children: [],
      },
    ],
  };
}

// Exact mirror of Rust crates/crunch-mouse-mcp/src/tools.rs collect_compact_ui_elements (lines 1859-1905).
// Notice: enabled and offscreen are intentionally NOT emitted in compact=true elements!
function collectCompactUiElements(node, state, out) {
  state.totalNodes += 1;
  const isHiddenEmpty = node.offscreen && rectIsEmpty(node.bounding_rect);
  const hasPatterns = Array.isArray(node.supported_patterns) && node.supported_patterns.length > 0;
  const hasName = String(node.name || '').trim().length > 0;
  const hasAutoId = String(node.automation_id || '').trim().length > 0;
  const hasValue = typeof node.value === 'string' && node.value.trim().length > 0;

  if (!isHiddenEmpty && (hasPatterns || hasName || hasAutoId || hasValue)) {
    const obj = {
      element_id: node.element_id,
      control_type: node.control_type,
    };
    if (node.name) obj.name = node.name;
    if (node.automation_id) obj.automation_id = node.automation_id;
    if (hasPatterns) obj.patterns = node.supported_patterns;
    if (typeof node.value === 'string' && node.value.length > 0) obj.value = node.value;
    if (typeof node.toggle_state === 'string' && node.toggle_state.length > 0) obj.toggle_state = node.toggle_state;
    if (!rectIsEmpty(node.bounding_rect)) {
      const r = node.bounding_rect;
      obj.rect = [r.left, r.top, r.right, r.bottom];
    }
    out.push(obj);
  }
  for (const child of node.children || []) {
    collectCompactUiElements(child, state, out);
  }
}

function countTreeNodes(node) {
  let n = 1;
  for (const child of node.children || []) n += countTreeNodes(child);
  return n;
}

function frameForWindow(wid, args = {}) {
  const scale = Math.min(1, (args.max_width || 640) / 640, (args.max_height || 360) / 360);
  const width = Math.max(1, Math.round(640 * scale));
  const height = Math.max(1, Math.round(360 * scale));
  const seat = seatOfWindow(wid);
  const seed = `${wid}:${table.round}:${table.turnSeq}:${table.activeSeat}:${table.pile}:${table.gameOver}`;
  const hash = crypto.createHash('sha256').update(seed).digest();
  const frame = blank(width, height);
  const pixels = new Uint32Array(frame.data.buffer);
  const fill = 0xff000000 | (hash[0] << 16) | (hash[1] << 8) | hash[2];
  pixels.fill(fill);
  if (seat && table.activeSeat === seat && !table.gameOver) {
    pixels.fill(0xff00cc44, 0, Math.min(pixels.length, width * 20));
  }
  const png = encodePNG(frame);
  // Real Rust CaptureResult::pixel_digest is Option<u64> (64-bit unsigned integer).
  const u64Digest = crypto.createHash('sha256').update(png).digest().readBigUInt64BE(0).toString(10);
  return { width, height, data: png.toString('base64'), bytes: png.length, u64Digest };
}

function applyTableMove(seat, action) {
  if (table.gameOver) return;
  if (table.activeSeat !== seat) return;
  const commit = () => {
    table.pendingTimer = null;
    if (action === 'play') {
      const hand = table.hands[seat] || [];
      const card = hand.shift() || 'Card';
      table.pile = `${seat}:${card}`;
      table.lastPlayedSeat = seat;
      table.consecutivePasses = 0;
      table.turnSeq++;
      if (hand.length === 0) {
        table.gameOver = true;
      } else if (card === '8-cut') {
        table.activeSeat = seat;
      } else {
        table.activeSeat = nextSeat(seat);
      }
    } else if (action === 'pass') {
      table.consecutivePasses++;
      table.turnSeq++;
      if (table.consecutivePasses >= 2 && table.lastPlayedSeat) {
        table.pile = 'cleared';
        table.consecutivePasses = 0;
        table.activeSeat = table.lastPlayedSeat;
      } else {
        table.activeSeat = nextSeat(seat);
      }
    }
  };
  if (table.transitionDelayMs > 0) {
    const prevActive = table.activeSeat;
    table.activeSeat = 'TRANSITION';
    if (table.pendingTimer) clearTimeout(table.pendingTimer);
    table.pendingTimer = setTimeout(() => {
      table.activeSeat = prevActive;
      commit();
    }, table.transitionDelayMs);
    if (table.pendingTimer.unref) table.pendingTimer.unref();
  } else {
    commit();
  }
}

function getAllCursors() {
  const out = [];
  for (const map of cursorsByAgent.values()) {
    for (const c of map.values()) {
      out.push({
        ...c,
        target_window: parseCanonicalWinId(c.window_id),
        status: 'working',
        permissions: {
          allowed_ops: c.allowed_ops || ['move', 'click', 'drag', 'scroll', 'type_text', 'press_key', 'invoke_element', 'screenshot', 'read_ui_tree'],
        },
      });
    }
  }
  return out;
}

function findCursor(agentId, cursorId, windowId) {
  const map = cursorsByAgent.get(agentId);
  if (!map) return null;
  if (windowId && map.has(windowId)) {
    const c = map.get(windowId);
    return !cursorId || c.cursor_id === cursorId ? c : null;
  }
  if (cursorId) {
    for (const c of map.values()) if (c.cursor_id === cursorId) return c;
  }
  return null;
}

function handleToolCall(name, args = {}) {
  switch (name) {
    case 'mock_control': {
      const op = String(args.op || '');
      if (op === 'reset_table') {
        if (table.pendingTimer) clearTimeout(table.pendingTimer);
        table.pendingTimer = null;
        table.round = Number(args.round || 1);
        table.turnSeq = Number(args.turnSeq || 1);
        table.activeSeat = String(args.activeSeat || 'A');
        table.lastPlayedSeat = args.lastPlayedSeat || null;
        table.consecutivePasses = 0;
        table.pile = String(args.pile || 'empty');
        table.gameOver = Boolean(args.gameOver);
        table.transitionDelayMs = Number(args.transitionDelayMs || 0);
        if (args.hands) table.hands = JSON.parse(JSON.stringify(args.hands));
        if (args.clearOverrides !== false) {
          pixelDigestOverrides.clear();
          buttonOverrides.clear();
          observeDelayMs = 0;
        }
        return textResult({ ok: true, table: { round: table.round, turnSeq: table.turnSeq, activeSeat: table.activeSeat } });
      }
      if (op === 'set_delay') {
        table.transitionDelayMs = Math.max(0, Number(args.ms || 0));
        return textResult({ ok: true, transitionDelayMs: table.transitionDelayMs });
      }
      if (op === 'set_observe_delay') {
        observeDelayMs = Math.max(0, Number(args.ms || 0));
        return textResult({ ok: true, observeDelayMs });
      }
      if (op === 'set_pixel_digest') {
        const wid = String(args.window_id || '');
        if (args.value === '__auto__') {
          pixelDigestOverrides.delete(wid);
        } else if (args.value === '__omit__') {
          pixelDigestOverrides.set(wid, { mode: 'omit' });
        } else if (typeof args.value === 'string' && /^\d+$/.test(args.value)) {
          pixelDigestOverrides.set(wid, { mode: 'u64', value: args.value });
        } else {
          pixelDigestOverrides.set(wid, { mode: 'raw', value: args.value });
        }
        return textResult({ ok: true });
      }
      if (op === 'set_button_state') {
        const seat = String(args.seat || '');
        if (args.clear) {
          buttonOverrides.delete(seat);
        } else {
          buttonOverrides.set(seat, {
            ...(args.enabled !== undefined ? { enabled: !!args.enabled } : {}),
            ...(args.offscreen !== undefined ? { offscreen: !!args.offscreen } : {}),
            ...(args.emptyRect !== undefined ? { emptyRect: !!args.emptyRect } : {}),
          });
        }
        return textResult({ ok: true });
      }
      if (op === 'force_reassign') {
        const wid = String(args.window_id || '');
        const aid = String(args.agent_id || '');
        const prev = windowOwners.get(wid);
        if (prev) {
          const prevMap = cursorsByAgent.get(prev.agentId);
          if (prevMap) {
            prevMap.delete(wid);
            if (prevMap.size === 0) cursorsByAgent.delete(prev.agentId);
          }
        }
        windowOwners.set(wid, { agentId: aid, acquiredAtMs: ++lockAcquiredSeq });
        let map = cursorsByAgent.get(aid);
        if (!map) {
          map = new Map();
          cursorsByAgent.set(aid, map);
        }
        const cur = {
          cursor_id: `cur-${cursorSeq++}`,
          agent_id: aid,
          window_id: wid,
          task_id: 'reassigned',
          task_progress: 0,
          activity_label: null,
          allowed_ops: null,
          character: { character_id: 'kujira', character_name: null, icon_path: null },
          color: '#4CC9F0',
        };
        map.set(wid, cur);
        return textResult({ ok: true, cursor_id: cur.cursor_id, acquired_at_ms: lockAcquiredSeq });
      }
      if (op === 'set_foreground') {
        if (args.foreground) foregroundWindows.add(String(args.window_id));
        else foregroundWindows.delete(String(args.window_id));
        return textResult({ ok: true, foreground: [...foregroundWindows] });
      }
      if (op === 'human_pause') {
        const aid = String(args.agent_id || '');
        if (args.paused) humanPausedAgents.set(aid, { agent_id: aid, reason: 'human_input' });
        else humanPausedAgents.delete(aid);
        return textResult({ ok: true, human_paused_agents: [...humanPausedAgents.values()] });
      }
      if (op === 'agent_pause') {
        const aid = String(args.agent_id || '');
        if (args.paused) pausedAgents.add(aid);
        else pausedAgents.delete(aid);
        return textResult({ ok: true, paused_agents: [...pausedAgents] });
      }
      if (op === 'stats') {
        return textResult({
          actionLog: table.actionLog,
          resumeCalls: table.resumeCalls,
          emergencyResetCalls: table.emergencyResetCalls,
          pollCounts: Object.fromEntries(table.pollCounts.entries()),
          treeModes: table.treeModes.slice(-40),
          owners: Object.fromEntries([...windowOwners.entries()].map(([k, v]) => [k, v.agentId])),
          table: {
            round: table.round,
            turnSeq: table.turnSeq,
            activeSeat: table.activeSeat,
            pile: table.pile,
            gameOver: table.gameOver,
            hands: table.hands,
          },
        });
      }
      return errResult(`unknown mock_control op: ${op}`);
    }
    case 'list_windows': {
      const windows = MOCK_WINDOWS.map(({ seat, ...w }) => ({
        ...w,
        owner: windowOwners.get(w.canonical_id)?.agentId || null,
      }));
      return textResult({
        untrusted_external_data: true,
        notice: 'Window titles originate from external processes.',
        verbose: args.verbose === true,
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
          human_paused_agents: [...humanPausedAgents.values()],
          cursors: getAllCursors(),
          window_owners: serializeWindowOwners(),
          locks: [...windowOwners.entries()].map(([wid, rec]) => ({
            holder: rec.agentId,
            resource: { kind: 'window', window_id: parseCanonicalWinId(wid) },
            mode: 'exclusive_write',
            acquired_at_ms: rec.acquiredAtMs,
          })),
        },
        overlay: { enabled: false, frames_rendered: 1 },
        kernel_mode: 'rust_mirror',
        hotkey_registered: false,
      });
    }
    case 'get_kernel_status': {
      return textResult({
        kernel_mode: 'rust_mirror',
        binary_path: null,
        checks_total: checksTotal,
        checks_accepted: checksTotal,
        checks_rejected: 0,
        proven_theorems: 0,
      });
    }
    case 'assign_window': {
      checksTotal++;
      if (emergencyStopped) return errResult('operation rejected: global emergency stop is active');
      const agentId = String(args.agent_id || '');
      const windowId = String(args.window_id || '');
      if (!agentId || !windowId) return errResult('missing agent_id or window_id');
      const curOwner = windowOwners.get(windowId);
      if (curOwner && curOwner.agentId !== agentId) {
        return errResult(`window ${windowId} is exclusively owned by ${curOwner.agentId}`);
      }
      const win = MOCK_WINDOWS.find((w) => w.canonical_id === windowId);
      if (!win) return errResult(`unknown window_id ${windowId}`);
      windowOwners.set(windowId, { agentId, acquiredAtMs: ++lockAcquiredSeq });
      let agentCursors = cursorsByAgent.get(agentId);
      if (!agentCursors) {
        agentCursors = new Map();
        cursorsByAgent.set(agentId, agentCursors);
      }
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
      agentCursors.set(windowId, cursor);
      table.actionLog.push({ tool: 'assign_window', agent_id: agentId, window_id: windowId, character_name: cursor.character.character_name, cursor_id: cursor.cursor_id });
      return textResult({
        assigned: true,
        kernel_mode: 'rust_mirror',
        cursor,
        window: { ...win, owner: agentId },
      });
    }
    case 'unassign_window': {
      checksTotal++;
      const agentId = String(args.agent_id || '');
      const windowId = String(args.window_id || '');
      const curOwner = windowOwners.get(windowId);
      if (!curOwner || curOwner.agentId !== agentId) return errResult(`agent ${agentId} does not own ${windowId}`);
      windowOwners.delete(windowId);
      const map = cursorsByAgent.get(agentId);
      if (map) {
        map.delete(windowId);
        if (map.size === 0) cursorsByAgent.delete(agentId);
      }
      table.actionLog.push({ tool: 'unassign_window', agent_id: agentId, window_id: windowId });
      return textResult({ unassigned: true, agent_id: agentId, window_id: windowId });
    }
    case 'wait_until': {
      const { agent_id, window_id, cursor_id, condition, timeout_ms = 5000 } = args;
      const cursor = cursorsByAgent.get(agent_id)?.get(window_id);
      if (!cursor || cursor.cursor_id !== cursor_id || windowOwners.get(window_id)?.agentId !== agent_id) {
        return { ...textResult({ error_code: 'window_not_owned', message: 'Invalid owner or cursor' }), isError: true };
      }
      if ('sensitive' in args || !['text_appears', 'text_disappears'].includes(condition?.kind) ||
          typeof condition.text !== 'string' || !condition.text.trim() || [...condition.text].length > 256) {
        return errResult('Invalid wait arguments');
      }
      const normalize = text => condition.case_sensitive ? text : text.toLowerCase();
      const needle = normalize(condition.text);
      const found = node => {
        const name = normalize(node.name || '');
        return (condition.match_mode === 'exact' ? name === needle : name.includes(needle)) ||
          (node.children || []).some(found);
      };
      const met = found(buildUiTreeRoot(window_id)) === (condition.kind === 'text_appears');
      return textResult({
        untrusted_external_data: true, window_id, condition_kind: condition.kind,
        status: met ? 'met' : 'timeout', stop_required: false, error_code: null,
        timeout_reason: met ? null : 'condition_not_met', pause_reason: null,
        elapsed_ms: met ? 0 : timeout_ms, polls: 1, incomplete_polls: 0, last_error: null,
      });
    }
    case 'get_ui_tree': {
      const agentId = String(args.agent_id || '');
      const windowId = String(args.window_id || '');
      if (!agentId || !windowId) return errResult('missing agent_id or window_id');
      table.pollCounts.set(windowId, (table.pollCounts.get(windowId) || 0) + 1);
      const compact = args.compact !== false;
      table.treeModes.push({ window_id: windowId, compact });
      const root = buildUiTreeRoot(windowId);
      const inFg = foregroundWindows.has(windowId);
      const tid = `tree-${++treeSeq}`;
      if (compact) {
        const state = { totalNodes: 0 };
        const elements = [];
        collectCompactUiElements(root, state, elements);
        return textResult({
          window_id: parseCanonicalWinId(windowId),
          tree_id: tid,
          captured_at_ms: Date.now(),
          untrusted_external_data: true,
          compact: true,
          total_nodes: state.totalNodes,
          shown_nodes: elements.length,
          elements,
          ...(inFg ? { next_step: 'observe_only', retry_automatically: false } : {}),
        });
      }
      return textResult({
        window_id: parseCanonicalWinId(windowId),
        tree_id: tid,
        captured_at_ms: Date.now(),
        untrusted_external_data: true,
        element_count: countTreeNodes(root),
        root,
        ...(inFg ? { next_step: 'observe_only', retry_automatically: false } : {}),
      });
    }
    case 'screenshot': {
      const agentId = String(args.agent_id || '');
      const windowId = String(args.window_id || '');
      if (!agentId || !windowId) return errResult('missing agent_id or window_id');
      table.pollCounts.set(windowId, (table.pollCounts.get(windowId) || 0) + 1);
      const f = frameForWindow(windowId, args);
      const inFg = foregroundWindows.has(windowId);
      const rect = { left: 0, top: 0, right: 640, bottom: 360 };
      const ov = pixelDigestOverrides.get(windowId);
      const metaJson = {
        untrusted_external_data: true,
        status: { status: 'captured', method: 'wgc_hw_pooled' },
        transfer: { kind: 'full' },
        base64_bytes_len: f.data.length,
        image_bytes_len: f.bytes,
        png_bytes_len: f.bytes,
        mime_type: 'image/png',
        meta: {
          snapshot_id: `snap-${++snapshotSeq}`,
          generation: snapshotSeq,
          dpi: 96,
          captured_at_ms: Date.now(),
          window_id: parseCanonicalWinId(windowId),
          window_rect: rect,
          capture_rect: rect,
          image_size: { width: f.width, height: f.height },
        },
        ...(inFg ? { next_step: 'observe_only', retry_automatically: false } : {}),
      };
      if (!ov) {
        metaJson.pixel_digest = `__U64__:${f.u64Digest}`;
      } else if (ov.mode === 'u64') {
        metaJson.pixel_digest = `__U64__:${ov.value}`;
      } else if (ov.mode === 'raw') {
        metaJson.pixel_digest = ov.value;
      }
      // ov.mode === 'omit' leaves pixel_digest absent.
      const { content } = textResult(metaJson);
      if (args.include_image !== false) {
        content.push({ type: 'image', mimeType: 'image/png', data: f.data });
      }
      return { content };
    }
    case 'click':
    case 'drag':
    case 'scroll':
    case 'move':
    case 'type_text':
    case 'press_key':
    case 'invoke_element': {
      checksTotal++;
      if (emergencyStopped) return errResult('operation rejected: global emergency stop is active');
      const agentId = String(args.agent_id || '');
      const cursorId = String(args.cursor_id || '');
      const windowId = String(args.window_id || '');
      if (!agentId || !cursorId || !windowId) return errResult(`missing required agent_id/cursor_id/window_id for ${name}`);
      if (windowOwners.get(windowId)?.agentId !== agentId) return errResult(`unauthorized: ${agentId} does not own ${windowId}`);
      if (!findCursor(agentId, cursorId, windowId)) return errResult(`invalid cursor_id ${cursorId} for ${agentId}`);
      if (pausedAgents.has(agentId) || humanPausedAgents.has(agentId)) return errResult(`agent ${agentId} is paused`);
      if (foregroundWindows.has(windowId)) {
        return {
          ...textResult({ error: 'window in foreground', delivery: 'not_sent', next_step: 'observe_only_until_background', retry_automatically: false }),
          isError: true,
        };
      }
      const seat = seatOfWindow(windowId);
      const act = name === 'invoke_element'
        ? (args.element_id === 'el-pass' ? 'pass' : 'play')
        : (args.x >= 300 ? 'pass' : 'play');
      table.actionLog.push({
        tool: name,
        agent_id: agentId,
        cursor_id: cursorId,
        window_id: windowId,
        seat,
        act,
        turnSeq: table.turnSeq,
        round: table.round,
        activeSeatAtCall: table.activeSeat,
      });
      if (seat && (name === 'click' || name === 'invoke_element')) {
        applyTableMove(seat, act);
      }
      return textResult({
        ok: true,
        dispatched: true,
        verification: { status: 'verified', evidence: 'synthetic event' },
        side_effects: {
          moved_physical_cursor: false,
          changed_foreground_window: false,
          modified_clipboard: false,
          dispatched_to_target: true,
          may_have_executed: true,
        },
        action: name,
        agent_id: agentId,
        cursor_id: cursorId,
        window_id: windowId,
        kernel_mode: 'rust_mirror',
      });
    }
    case 'update_task_progress': {
      const agentId = String(args.agent_id || '');
      const cur = findCursor(agentId, args.cursor_id || null, null);
      if (!cur) return errResult(`no active cursor for agent ${agentId}`);
      if (args.task_id !== undefined) cur.task_id = args.task_id;
      if (args.progress !== undefined) cur.task_progress = Math.max(0, Math.min(100, Number(args.progress)));
      if (args.activity_label !== undefined) cur.activity_label = args.activity_label;
      return textResult({ cursor: cur });
    }
    case 'resume': {
      const agentId = String(args.agent_id || '');
      table.resumeCalls.push(agentId);
      if (emergencyStopped) return errResult('cannot resume while global emergency stop is active');
      pausedAgents.delete(agentId);
      humanPausedAgents.delete(agentId);
      return textResult({ resumed: agentId });
    }
    case 'emergency_stop': {
      checksTotal++;
      if (args.reset === true) {
        table.emergencyResetCalls++;
        emergencyStopped = false;
        emergencyStopReason = null;
        return textResult({ emergency_stopped: false });
      }
      emergencyStopped = true;
      emergencyStopReason = String(args.reason || 'emergency stop');
      return textResult({ emergency_stopped: true, reason: emergencyStopReason, released_held_inputs: getAllCursors().length });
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
  if (msg.id === undefined || msg.id === null) return;
  let response;
  if (msg.method === 'initialize') {
    response = {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'crunch-mouse-swarm-mock', version: '0.1.0' },
      },
    };
  } else if (msg.method === 'ping') {
    response = { jsonrpc: '2.0', id: msg.id, result: {} };
  } else if (msg.method === 'tools/list') {
    response = { jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'wait_until', inputSchema: { type: 'object' } }] } };
  } else if (msg.method === 'tools/call') {
    const p = msg.params || {};
    if (observeDelayMs > 0 && ['get_ui_tree', 'screenshot', 'wait_until'].includes(p.name)) {
      const d = observeDelayMs;
      await new Promise((resolve) => setTimeout(resolve, d));
    }
    response = { jsonrpc: '2.0', id: msg.id, result: handleToolCall(p.name, p.arguments || {}) };
  } else {
    response = { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
  process.stdout.write(`${JSON.stringify(response)}\n`);
});

rl.on('close', () => {
  if (table.pendingTimer) clearTimeout(table.pendingTimer);
  windowOwners.clear();
  cursorsByAgent.clear();
  process.exit(0);
});
