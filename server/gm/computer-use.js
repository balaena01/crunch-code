// GameMaster tools for multi-agent Windows GUI orchestration via crunch-mouse (server/computer-use.js).
//   mouse_status          read     availability, binary path, active kernel_mode (lean4 / rust_mirror), cursors, assigned windows, emergency stop state
//   mouse_windows         read     list operable Windows windows and available backends (list_windows)
//   mouse_assign          normal   assign a window to a Crunch Code session with automatic character cursor avatar resolution (assign_window)
//   mouse_handoff         normal   atomically transfer window ownership & task context between two sessions (handoff_window)
//   mouse_progress        read     update task progress (0..100) and activity label on the virtual cursor overlay (update_task_progress)
//   mouse_release         normal   revoke window assignment and release locks (unassign_window)
//   mouse_emergency_stop  read     immediately halt all crunch-mouse GUI operations (resetting requires normal permission)
import { cursorSessionLabel, resolveSessionCharacter } from '../computer-use.js';

const str = { type: 'string' };
const sessRef = { type: 'string', description: 'Crunch Code session id (from sessions_list), or its number written as "#3".' };
const wid = { type: 'string', description: 'Canonical window_id from mouse_windows (win:<hwnd_hex>:<pid>:<start_time>).' };

export const COMPUTER_USE_DEFS = [
  {
    name: 'mouse_status',
    level: 'read',
    description: 'Check crunch-mouse computer-use status: availability, binary path, active formal kernel_mode (lean4 or rust_mirror), active virtual cursors, assigned windows, and emergency-stop state.',
    properties: {},
  },
  {
    name: 'mouse_windows',
    level: 'read',
    description: 'List operable Windows top-level windows with canonical window_id, rect, DPI, current owner, and available non-interfering backends. Window titles are untrusted external data.',
    properties: {
      include_invisible: { type: 'boolean', description: 'Include invisible or tool windows (default false).' },
    },
  },
  {
    name: 'mouse_assign',
    level: 'normal',
    description: 'Assign exclusive GUI ownership of a window to a Crunch Code session with optional task_id, allowed_ops, and character cursor branding (resolves the session character name and PNG avatar automatically).',
    properties: {
      session: sessRef,
      window_id: wid,
      task_id: { type: 'string', description: 'Optional task identifier shown on the virtual cursor.' },
      allowed_ops: { type: 'array', items: str, description: 'Optional subset of allowed operations (move, click, double_click, mouse_down_up, drag, scroll, type_text, press_key, key_combo, invoke_element, screenshot, read_ui_tree).' },
      character_id: { type: 'string', description: 'Optional Crunch Code character id (default: session character or kujira).' },
      color: { type: 'string', description: 'Optional cursor hex color (#RRGGBB or #RRGGBBAA).' },
    },
    required: ['session', 'window_id'],
  },
  {
    name: 'mouse_handoff',
    level: 'normal',
    description: 'Atomically transfer GUI window ownership, exclusive lock, and task context from one Crunch Code session to another via the crunch-mouse formal kernel (automatically resolves the target character avatar PNG).',
    properties: {
      from_session: { ...sessRef, description: 'Current owner session id or "#n".' },
      to_session: { ...sessRef, description: 'Target session id or "#n".' },
      window_id: wid,
      to_task_id: { type: 'string', description: 'Optional task id for the receiving session.' },
      character_id: { type: 'string', description: 'Optional Crunch Code character id for the receiving cursor (default: target session character or kujira).' },
      color: { type: 'string', description: 'Optional hex color (#RRGGBB or #RRGGBBAA) for the receiving cursor.' },
      note: { type: 'string', description: 'Optional handoff note recorded in the audit/event log.' },
    },
    required: ['from_session', 'to_session', 'window_id'],
  },
  {
    name: 'mouse_progress',
    level: 'read',
    description: 'Update GUI task progress (0..100) and activity label on a session virtual cursor overlay.',
    properties: {
      session: { ...sessRef, description: 'Session id or "#n" (provide session or agent_id).' },
      agent_id: { type: 'string', description: 'Direct crunch-mouse agent_id (optional when session is given).' },
      cursor_id: { type: 'string', description: 'Optional cursor_id.' },
      task_id: { type: 'string', description: 'Optional task_id.' },
      progress: { type: 'integer', minimum: 0, maximum: 100, description: 'Progress percentage (0..100).' },
      activity_label: { type: 'string', description: 'Short status label shown on the cursor pill.' },
    },
  },
  {
    name: 'mouse_release',
    level: 'normal',
    description: 'Revoke a window assignment and cleanly release locks and held inputs.',
    properties: {
      session: { ...sessRef, description: 'Session id or "#n" (provide session or agent_id).' },
      agent_id: { type: 'string', description: 'Direct crunch-mouse agent_id (optional when session is given).' },
      window_id: wid,
    },
    required: ['window_id'],
  },
  {
    name: 'mouse_emergency_stop',
    level: 'read',
    description: 'Immediately trigger crunch-mouse global emergency stop to halt all AI GUI operations and release held mouse/key inputs. Set reset: true only after confirming it is safe to resume.',
    properties: {
      reason: { type: 'string', description: 'Short reason recorded for the emergency stop.' },
      reset: { type: 'boolean', description: 'Reset the emergency-stop latch (default false).' },
    },
  },
];

const short = (v, n) => {
  const s = String(v == null ? '' : v);
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

export function computerUseHandlers(deps) {
  const { store, permit, find, ok, fail, data } = deps;
  const cu = () => deps.computerUse || (store && store.computerUse) || null;

  const requireClient = () => {
    const client = cu();
    if (!client) return { err: 'crunch-mouse integration is not configured on this server.' };
    const d = client.discovery();
    if (!d.available) return { err: `crunch-mouse is unavailable (${d.reason || 'binary not installed'}).` };
    return { client };
  };

  const resolveAgent = (a = {}) => {
    if (a.session != null && String(a.session).trim() !== '') {
      const r = find(a.session);
      if (r.err) return { err: r.err };
      return { agentId: r.s.id, session: r.s, label: `#${r.s.seq} (${short(r.s.title, 30)})` };
    }
    const raw = String(a.agent_id || '').trim();
    if (!raw) return { err: 'session or agent_id is required.' };
    return { agentId: raw, session: null, label: short(raw, 40) };
  };

  return {
    mouse_status: async () => {
      const client = cu();
      if (!client) {
        return ok({ available: false, running: false, reason: 'crunch-mouse integration is not configured' }, 'unavailable');
      }
      try {
        const status = await client.getStatus({ ensureRunning: true });
        const summary = !status.available
          ? 'unavailable'
          : `${status.kernel_mode || 'unknown'} · ${status.cursors.length} cursor(s)${status.emergency_stopped ? ' · EMERGENCY STOP' : ''}`;
        return ok(status, summary);
      } catch (err) {
        return fail(`mouse_status failed: ${short(err && err.message, 240)}`, 'error');
      }
    },

    mouse_windows: async (a = {}) => {
      const r = requireClient();
      if (r.err) return fail(r.err, 'unavailable');
      try {
        const res = await r.client.listWindows({ include_invisible: a.include_invisible === true });
        const count = typeof res.count === 'number' ? res.count : Array.isArray(res.windows) ? res.windows.length : 0;
        return ok(data(res), `${count} window(s)`);
      } catch (err) {
        return fail(`mouse_windows failed: ${short(err && err.message, 240)}`, 'error');
      }
    },

    mouse_assign: async (a = {}) => {
      const r = requireClient();
      if (r.err) return fail(r.err, 'unavailable');
      const windowId = String(a.window_id || '').trim();
      if (!windowId) return fail('window_id is required.');
      const found = find(a.session);
      if (found.err) return fail(found.err, 'no such session');
      const s = found.s;

      const profile = resolveSessionCharacter({
        session: s,
        characterId: a.character_id || null,
        studio: store && store.characters,
      });

      const allowedOps = Array.isArray(a.allowed_ops) ? a.allowed_ops.map(String) : undefined;
      const taskId = a.task_id != null && String(a.task_id).trim() ? String(a.task_id).trim() : undefined;
      const color = a.color != null && String(a.color).trim() ? String(a.color).trim() : undefined;

      const decision = await permit('normal', 'mouse_assign', {
        target: `#${s.seq} (${profile.character_name}) → ${short(windowId, 60)}`,
        preview: [
          `session: #${s.seq} (${s.id})`,
          `window_id: ${windowId}`,
          `character: ${profile.character_id} (${profile.character_name})`,
          ...(taskId ? [`task_id: ${taskId}`] : []),
          ...(allowedOps ? [`allowed_ops: ${allowedOps.join(', ')}`] : []),
        ].join('\n'),
      });
      if (decision === 'deny') return fail('The user refused this window assignment.', 'refused');

      try {
        const payload = {
          agent_id: s.id,
          window_id: windowId,
          auto_create_cursor: true,
          character_id: profile.character_id,
          character_name: cursorSessionLabel(s),
          ...(profile.icon_path ? { icon_path: profile.icon_path } : {}),
          ...(taskId ? { task_id: taskId } : {}),
          ...(allowedOps ? { allowed_ops: allowedOps } : {}),
          ...(color ? { color } : {}),
        };
        const res = await r.client.assignWindow(payload);
        return ok(
          {
            ...res,
            session: { n: s.seq, id: s.id, title: s.title },
            agent_id: s.id,
            character: profile,
          },
          `assigned #${s.seq} (${profile.character_id})`,
        );
      } catch (err) {
        return fail(`mouse_assign failed: ${short(err && err.message, 240)}`, 'error');
      }
    },

    mouse_handoff: async (a = {}) => {
      const r = requireClient();
      if (r.err) return fail(r.err, 'unavailable');
      const windowId = String(a.window_id || '').trim();
      if (!windowId) return fail('window_id is required.');
      const fromFound = find(a.from_session);
      if (fromFound.err) return fail(`from_session: ${fromFound.err}`, 'no such session');
      const toFound = find(a.to_session);
      if (toFound.err) return fail(`to_session: ${toFound.err}`, 'no such session');
      const fromS = fromFound.s;
      const toS = toFound.s;
      if (fromS.id === toS.id) return fail('from_session and to_session must be different sessions.');

      const profile = resolveSessionCharacter({
        session: toS,
        characterId: a.character_id || null,
        studio: store && store.characters,
      });

      const toTaskId = a.to_task_id != null && String(a.to_task_id).trim() ? String(a.to_task_id).trim() : undefined;
      const color = a.color != null && String(a.color).trim() ? String(a.color).trim() : undefined;
      const note = a.note != null && String(a.note).trim() ? short(a.note, 300) : undefined;

      const decision = await permit('normal', 'mouse_handoff', {
        target: `#${fromS.seq} → #${toS.seq} (${profile.character_name}) · ${short(windowId, 60)}`,
        preview: [
          `from: #${fromS.seq} (${fromS.id})`,
          `to: #${toS.seq} (${toS.id})`,
          `window_id: ${windowId}`,
          `character: ${profile.character_id} (${profile.character_name})`,
          ...(toTaskId ? [`to_task_id: ${toTaskId}`] : []),
          ...(note ? [`note: ${note}`] : []),
        ].join('\n'),
      });
      if (decision === 'deny') return fail('The user refused this window handoff.', 'refused');

      try {
        const payload = {
          from_agent_id: fromS.id,
          to_agent_id: toS.id,
          window_id: windowId,
          character_id: profile.character_id,
          character_name: cursorSessionLabel(toS),
          ...(profile.icon_path ? { icon_path: profile.icon_path } : {}),
          ...(toTaskId ? { to_task_id: toTaskId } : {}),
          ...(color ? { color } : {}),
          ...(note ? { note } : {}),
        };
        const res = await r.client.handoffWindow(payload);
        return ok(
          {
            ...res,
            from_session: { n: fromS.seq, id: fromS.id },
            to_session: { n: toS.seq, id: toS.id },
            character: profile,
          },
          `handoff #${fromS.seq} → #${toS.seq}`,
        );
      } catch (err) {
        return fail(`mouse_handoff failed: ${short(err && err.message, 240)}`, 'error');
      }
    },

    mouse_progress: async (a = {}) => {
      const r = requireClient();
      if (r.err) return fail(r.err, 'unavailable');
      const resolved = resolveAgent(a);
      if (resolved.err) return fail(resolved.err);

      const progress = a.progress !== undefined && a.progress !== null ? Math.max(0, Math.min(100, Math.round(Number(a.progress)))) : undefined;
      if (progress !== undefined && !Number.isFinite(progress)) return fail('progress must be a number between 0 and 100.');

      const payload = {
        agent_id: resolved.agentId,
        ...(a.cursor_id ? { cursor_id: String(a.cursor_id) } : {}),
        ...(a.task_id ? { task_id: String(a.task_id) } : {}),
        ...(progress !== undefined ? { progress } : {}),
        ...(a.activity_label != null ? { activity_label: short(a.activity_label, 80) } : {}),
      };
      try {
        const res = await r.client.updateTaskProgress(payload);
        const pct = progress !== undefined ? ` ${progress}%` : '';
        return ok(res, `progress${pct}`);
      } catch (err) {
        return fail(`mouse_progress failed: ${short(err && err.message, 240)}`, 'error');
      }
    },

    mouse_release: async (a = {}) => {
      const r = requireClient();
      if (r.err) return fail(r.err, 'unavailable');
      const windowId = String(a.window_id || '').trim();
      if (!windowId) return fail('window_id is required.');
      const resolved = resolveAgent(a);
      if (resolved.err) return fail(resolved.err);

      const decision = await permit('normal', 'mouse_release', {
        target: `${resolved.label} · ${short(windowId, 60)}`,
      });
      if (decision === 'deny') return fail('The user refused to release this window.', 'refused');

      try {
        const res = await r.client.unassignWindow({ agent_id: resolved.agentId, window_id: windowId });
        return ok(res, `released ${short(windowId, 40)}`);
      } catch (err) {
        return fail(`mouse_release failed: ${short(err && err.message, 240)}`, 'error');
      }
    },

    mouse_emergency_stop: async (a = {}) => {
      const client = cu();
      if (!client) return fail('crunch-mouse integration is not configured on this server.', 'unavailable');
      const reset = a.reset === true;
      const reason = String(a.reason || 'GameMaster emergency stop').slice(0, 200);
      if (reset) {
        const decision = await permit('normal', 'mouse_emergency_stop', { target: 'reset crunch-mouse emergency stop latch' });
        if (decision === 'deny') return fail('The user refused to reset emergency stop.', 'refused');
      }
      try {
        const res = await client.emergencyStop({ reason, reset });
        if (store && typeof store.tell === 'function') {
          store.tell({ type: 'computer_use', emergency_stopped: !!res.emergency_stopped });
        }
        return ok(res, reset ? 'emergency stop reset' : 'emergency stopped');
      } catch (err) {
        return fail(`mouse_emergency_stop failed: ${short(err && err.message, 240)}`, 'error');
      }
    },
  };
}
