// The storage: what Crunch Code's work leaves on the disk, its size on the screen (OPTIONS → DATA), the deleting of
// what is no longer used, and the free space of the drives (docs/guide/storage.md). The places:
//   scratch    DATA_DIR/scratch/<session id>: a session's temporary files (test copies, screenshots, browser
//              profiles). Deleted by itself when its session has not been used for settings.cleanupDays days (7 by
//              default; 0 = never), and with "clean now"
//   claude     <temp>/claude/<project>/<Claude session id>: Claude Code's own scratchpad and the output of its
//              background tasks. Deleted by itself with its session's scratch, and when its session was deleted (the
//              ids Crunch Code saw are kept in DATA_DIR/storage.json); "clean now" also offers the folders of Claude
//              Code sessions Crunch Code does not know (run outside it), when they were not used for the days asked
//   leftovers  <temp>/crunch-*: folders the test scripts left (throwaway worlds, browser profiles). Only "clean now",
//              when not touched for a day. Files a browser wrote there may refuse to be deleted (docs/testing.md)
//   wsl        <temp>/wsl-crashes: the dumps WSL writes when a program in it crashes. Only "clean now"
//   v1         DATA_DIR/sessions-v1: the sessions as one file each, copied when they were moved to the new form
//              (server/session-disk.js). Only "clean now", whatever the days, and only when ticked (unticked at first)
//   trash      DATA_DIR/sessions-trash/<id>: a session folder whose head was gone (deleted by an older Crunch Code, or a
//              delete that stopped part-way). The same as v1
// The test browsers' shared profile folders (scratch/_test-browsers, scripts/lib/cdp.mjs) are only measured: they are
// used again, and the security software may keep them from being deleted (docs/testing.md)
// Never deleted: the scratch of a session that runs a turn, waits for the user (BOSS, a gate, a skill review), makes a
// skill (its draft is in its scratch) or is GameMaster; a folder with a file written within the days asked; anything
// outside these places. Links and junctions inside a folder are removed as links: what they point to stays.
// The free space: the drives of the data folder and of the temp folder, every 5 minutes. Under settings.lowDiskGb GB
// (5 by default; 0 = off) every page hears { type: 'storage' } (a bar at the top, web/js/storage-bar.js) and GameMaster
// gets a notice of kind 'disk' (once a day per drive); 1 GB above the line again ends it.
// What was deleted is written to the server's log ("storage: deleted 1.2 GB …") and kept in storage.json (the last
// ones show in OPTIONS → DATA).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { backupDirOf, trashDirOf } from './session-files.js';
import { isCrunchShAvailable, getSharedShClient } from './sh/client.js';

function useRustFs() {
  if (String(process.env.CRUNCH_FS || '').trim().toLowerCase() === 'off') return false;
  if (String(process.env.CRUNCH_SH || '').trim().toLowerCase() === 'off') return false;
  return isCrunchShAvailable();
}

export const GROUPS = ['scratch', 'claude', 'leftovers', 'wsl', 'v1', 'trash'];
export const MANUAL_DAYS = [1, 3, 7, 14, 30]; // "clean now": not used for this many days
const AUTO_GROUPS = ['scratch', 'claude'];
const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const GB = 1024 ** 3;
const SESSION_ID = /^[0-9a-f]{12}$/;
const CLAUDE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLAUDE_HARNESS = 'claude-code';
const LEFTOVER = /^crunch-/; // <temp>/crunch-*: the test scripts' folders (os.tmpdir() + 'crunch-…')
const LEFTOVER_AGE = DAY;
const GONE_GRACE = DAY; // a deleted session's Claude Code folder, when not touched for this long
const WSL_FRESH = 10 * MIN; // a crash dump written within this is left (WSL may still write it)
const WALK_MAX = 500000; // entries looked at in one folder (a copy with node_modules in it)
const HISTORY_MAX = 20;
const OWNERS_MAX = 3000;
const REPORT_TTL = 60000;

const testHooks = () => process.env.CRUNCH_TEST_HOOKS === '1';
const hookMs = (name, dflt) => {
  const v = testHooks() ? Number(process.env[name]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : dflt;
};
// a test server looks at a temp folder of its own (CRUNCH_TEST_TEMP_ROOT: scripts/lib/testserver.mjs, server-test.js
// and sweep.mjs give one), never at this PC's real one
const defaultTempRoot = () => (process.env.CRUNCH_TEST_TEMP_ROOT ? path.resolve(process.env.CRUNCH_TEST_TEMP_ROOT) : os.tmpdir());

// is p inside root (not root itself)?
const inside = (p, root) => {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// the size of a folder, its file count and its newest time (a file's, or the folder's own). Links and junctions are
// not followed (their own size is not counted). cut: more entries than max (the numbers are then a part)
export async function measure(dir, { max = WALK_MAX } = {}) {
  if (useRustFs()) {
    try {
      const client = getSharedShClient();
      await client.ensureReady();
      if (client.hasFeature('crunch_fs')) {
        const res = await client.fsMeasure(dir, { max });
        if (res && typeof res.bytes === 'number') {
          return { bytes: res.bytes, files: res.files, newest: Math.round(res.newest || 0), cut: !!res.cut };
        }
      }
    } catch {
      /* fall back to Node walker */
    }
  }
  let bytes = 0;
  let files = 0;
  let newest = 0;
  let seen = 0;
  let cut = false;
  const stack = [dir];
  while (stack.length && !cut) {
    const d = stack.pop();
    let ents;
    try {
      ents = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    const plain = [];
    for (const e of ents) {
      if (++seen > max) {
        cut = true;
        break;
      }
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(p);
      else plain.push(p);
    }
    for (let i = 0; i < plain.length; i += 64) {
      const sts = await Promise.all(plain.slice(i, i + 64).map((p) => fsp.lstat(p).catch(() => null)));
      for (const st of sts) {
        if (!st) continue;
        bytes += st.size;
        files++;
        if (st.mtimeMs > newest) newest = st.mtimeMs;
      }
    }
  }
  try {
    const st = await fsp.stat(dir);
    if (st.mtimeMs > newest) newest = st.mtimeMs;
  } catch {
    /* gone */
  }
  return { bytes, files, newest: Math.round(newest), cut };
}

// delete a folder and everything in it, going on past what refuses (a file another program holds, a browser's file
// the security software keeps): → { failed (entries left), error (the first error's code) }. A link or a junction is
// removed itself, never followed. A read-only file (git's objects on Windows) is made writable first
export async function removeTree(dir) {
  let failed = 0;
  let error = null;
  const fail = (e) => {
    failed++;
    if (!error) error = (e && e.code) || String(e && e.message);
  };
  const unlinkFile = async (p) => {
    try {
      await fsp.unlink(p);
    } catch (e) {
      if (e.code === 'ENOENT') return;
      if (e.code === 'EPERM' || e.code === 'EACCES') {
        try {
          await fsp.chmod(p, 0o666);
          await fsp.unlink(p);
          return;
        } catch {
          /* still refused */
        }
      }
      fail(e);
    }
  };
  const walk = async (d) => {
    let ents;
    try {
      ents = await fsp.readdir(d, { withFileTypes: true });
    } catch (e) {
      if (e.code !== 'ENOENT') fail(e);
      return;
    }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) {
        // a link to a file, or a link / junction to a folder (rmdir removes the junction, not its target)
        try {
          await fsp.unlink(p);
        } catch {
          try {
            await fsp.rmdir(p);
          } catch (er) {
            if (er.code !== 'ENOENT') fail(er);
          }
        }
      } else if (e.isDirectory()) await walk(p);
      else await unlinkFile(p);
    }
    try {
      await fsp.rmdir(d);
    } catch (e) {
      // not empty: what is left inside was counted already
      if (e.code !== 'ENOENT' && e.code !== 'ENOTEMPTY' && e.code !== 'EEXIST') fail(e);
    }
  };
  let st = null;
  try {
    st = await fsp.lstat(dir);
  } catch {
    return { failed: 0, error: null };
  }
  if (st.isSymbolicLink()) {
    try {
      await fsp.unlink(dir);
    } catch {
      await fsp.rmdir(dir).catch(fail);
    }
  } else if (st.isDirectory()) await walk(dir);
  else await unlinkFile(dir);
  return { failed, error };
}

const run = (cmd, args, opts) =>
  new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 20000, maxBuffer: 64 * 1024, ...opts }, (err, stdout) => resolve(err ? null : String(stdout || '')));
  });

// the free space of the drive that holds dir → { drive, free, total } in bytes, or null. Node 18.15+ has statfs; on
// Node 16 Windows asks PowerShell (System.IO.DriveInfo), elsewhere df. Tests: CRUNCH_TEST_DISK_FREE (bytes)
export async function diskFree(dir) {
  const abs = path.resolve(dir);
  const drive = process.platform === 'win32' ? path.parse(abs).root.replace(/\\$/, '') : '/';
  if (testHooks() && process.env.CRUNCH_TEST_DISK_FREE) {
    const free = Number(process.env.CRUNCH_TEST_DISK_FREE);
    if (Number.isFinite(free) && free >= 0) return { drive, free, total: Math.max(free * 4, 100 * GB) };
  }
  if (useRustFs()) {
    try {
      const client = getSharedShClient();
      await client.ensureReady();
      if (client.hasFeature('crunch_fs')) {
        const res = await client.fsDiskFree(abs);
        if (res && Number.isFinite(res.free) && Number.isFinite(res.total) && res.total > 0) {
          return { drive: res.drive || drive, free: Number(res.free), total: Number(res.total) };
        }
        // Network share or non-drive path on Windows returns null directly without spawning PowerShell.
        if (res === null && process.platform === 'win32' && !/^([A-Za-z]):$/.test(drive)) return null;
      }
    } catch {
      /* fall back to Node / PowerShell / df */
    }
  }
  if (typeof fsp.statfs === 'function') {
    try {
      const s = await fsp.statfs(abs);
      return { drive, free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) };
    } catch {
      /* the next way */
    }
  }
  if (process.platform === 'win32') {
    const m = /^([A-Za-z]):$/.exec(drive);
    if (!m) return null; // a network path (\\server\share)
    const ps = `$d = New-Object System.IO.DriveInfo('${m[1].toUpperCase()}'); Write-Output ('' + $d.AvailableFreeSpace + ' ' + $d.TotalSize)`;
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
    const [free, total] = String(out || '').trim().split(/\s+/).map(Number);
    return Number.isFinite(free) && Number.isFinite(total) && total > 0 ? { drive: `${m[1].toUpperCase()}:`, free, total } : null;
  }
  const out = await run('df', ['-kP', abs]);
  const line = String(out || '').trim().split('\n')[1];
  if (!line) return null;
  const f = line.trim().split(/\s+/);
  const total = Number(f[1]) * 1024;
  const free = Number(f[3]) * 1024;
  return Number.isFinite(free) && Number.isFinite(total) && total > 0 ? { drive: f[5] || '/', free, total } : null;
}

const day = (t) => new Date(t).toISOString().slice(0, 10);
const mb = (b) => (b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.round(b / 1024 / 1024)} MB`);

export class Storage {
  // store: the sessions (server/sessions.js); settings: cleanupDays, lowDiskGb (server/settings.js); gm: GameMaster
  // (server/gm/host.js addNotice), set later when it is made after this; tell(ev): every page; log(line): the server's log.
  // The places can be given (tests): scratchRoot, tempRoot (claude, crunch-*, wsl-crashes are in it), stateFile
  constructor({ store, settings, gm = null, tell = () => {}, log = (line) => console.log(line), scratchRoot, tempRoot = defaultTempRoot(), dataDir, stateFile, now = () => Date.now(), disk = diskFree } = {}) {
    Object.assign(this, { store, settings, gm, tell, log, now, disk });
    this.scratchRoot = path.resolve(scratchRoot);
    this.tempRoot = path.resolve(tempRoot);
    this.dataDir = path.resolve(dataDir || path.dirname(this.scratchRoot));
    this.stateFile = stateFile || path.join(this.dataDir, 'storage.json');
    this.claudeRoot = path.join(this.tempRoot, 'claude');
    this.wslRoot = path.join(this.tempRoot, 'wsl-crashes');
    // the sessions' old copies and the folders of deleted sessions (server/session-files.js)
    this.v1Root = backupDirOf(path.join(this.dataDir, 'sessions'));
    this.trashRoot = trashDirOf(path.join(this.dataDir, 'sessions'));
    this.state = this.readState();
    this.busy = Promise.resolve(); // deletes one after another (the pass by itself and "clean now")
    this.cache = null; // the last report and its time
    this.diskState = null; // the last look at the free space
    this.lowKey = ''; // the drives under the line, as told
    this.timers = [];
  }

  readState() {
    try {
      const s = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      return { claude: s && typeof s.claude === 'object' && s.claude ? s.claude : {}, history: Array.isArray(s && s.history) ? s.history.slice(-HISTORY_MAX) : [] };
    } catch {
      return { claude: {}, history: [] };
    }
  }

  writeState() {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 1));
      fs.renameSync(tmp, this.stateFile);
    } catch {
      /* kept in memory; written with the next change */
    }
  }

  // ── on its own: the pass every hour (the first 10 minutes after the start), the free space every 5 minutes ──
  start() {
    const first = hookMs('CRUNCH_TEST_STORAGE_FIRST_MS', 10 * MIN);
    const every = hookMs('CRUNCH_TEST_STORAGE_EVERY_MS', HOUR);
    const diskEvery = hookMs('CRUNCH_TEST_DISK_EVERY_MS', 5 * MIN);
    const t1 = setTimeout(() => {
      this.autoPass().catch(() => {});
      const t2 = setInterval(() => this.autoPass().catch(() => {}), every);
      t2.unref?.();
      this.timers.push(t2);
    }, first);
    const t3 = setTimeout(() => this.checkDisk().catch(() => {}), hookMs('CRUNCH_TEST_DISK_FIRST_MS', 20000));
    const t4 = setInterval(() => this.checkDisk().catch(() => {}), diskEvery);
    for (const t of [t1, t3, t4]) {
      t.unref?.();
      this.timers.push(t);
    }
  }

  stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  // ── the sessions ──
  // why a session's scratch is kept whatever its age: running (a turn), waiting (BOSS, a gate, a skill review), skill
  // (a skill session: its draft is in its scratch), gm (GameMaster) → null when none
  keepReason(s) {
    if (!s) return null;
    if (this.store.runs && this.store.runs.has(s.id)) return 'running';
    let state = null;
    try {
      state = this.store.meta(s).state;
    } catch {
      state = null;
    }
    if (state === 'working') return 'running';
    if (state === 'blocked') return 'waiting';
    if (s.kind === 'skill') return 'skill';
    if (s.kind === 'gm') return 'gm';
    return null;
  }

  sessionLabel(s) {
    return s ? { id: s.id, seq: s.seq || 0, title: String(s.title || '').slice(0, 80), kind: s.kind || null } : null;
  }

  // the Claude Code conversations Crunch Code's sessions have now: kept in storage.json, so a session deleted later
  // still names its folder → Map(Claude session id → session id)
  owners() {
    const map = this.state.claude;
    let changed = false;
    for (const s of this.store.sessions.values()) {
      const cid = (s.harnessSessions || {})[CLAUDE_HARNESS];
      if (typeof cid === 'string' && CLAUDE_ID.test(cid) && map[cid] !== s.id) {
        delete map[cid]; // (moved to the end: the newest are kept)
        map[cid] = s.id;
        changed = true;
      }
    }
    const keys = Object.keys(map);
    if (keys.length > OWNERS_MAX) {
      for (const k of keys.slice(0, keys.length - OWNERS_MAX)) delete map[k];
      changed = true;
    }
    if (changed) this.writeState();
    return new Map(Object.entries(map));
  }

  async subdirs(root) {
    try {
      return (await fsp.readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => e.name);
    } catch {
      return [];
    }
  }

  // every scratch folder → [{ name, dir, session, keep, orphan, lastUsed, bytes, files }]. light: sessions used within
  // `skipNewerThan` ms are not measured (the pass by itself: only what may go is walked)
  async scratchItems({ skipNewerThan = 0 } = {}) {
    const out = [];
    const t = this.now();
    for (const name of await this.subdirs(this.scratchRoot)) {
      const dir = path.join(this.scratchRoot, name);
      if (!SESSION_ID.test(name)) {
        out.push({ name, dir, other: true, ...(skipNewerThan ? { bytes: 0, files: 0, lastUsed: t } : await this.measured(dir)) });
        continue;
      }
      const s = this.store.sessions.get(name) || null;
      const keep = this.keepReason(s);
      const used = s ? Number(s.updatedAt) || 0 : 0;
      if (skipNewerThan && (keep || t - used < skipNewerThan)) {
        out.push({ name, dir, session: s, keep, orphan: !s, lastUsed: used, bytes: 0, files: 0, unmeasured: true });
        continue;
      }
      const m = await this.measured(dir);
      out.push({ name, dir, session: s, keep, orphan: !s, lastUsed: Math.max(used, m.lastUsed), bytes: m.bytes, files: m.files, cut: m.cut });
    }
    return out;
  }

  async measured(dir) {
    const m = await measure(dir);
    return { bytes: m.bytes, files: m.files, lastUsed: m.newest, cut: m.cut };
  }

  // Claude Code's folders: <temp>/claude/<project>/<Claude session id> → [{ name, project, dir, owner (session or
  // null), ownerId, gone (its session was deleted), keep, lastUsed, bytes }]
  async claudeItems() {
    const owners = this.owners();
    const out = [];
    for (const project of await this.subdirs(this.claudeRoot)) {
      for (const name of await this.subdirs(path.join(this.claudeRoot, project))) {
        if (!CLAUDE_ID.test(name)) continue;
        const dir = path.join(this.claudeRoot, project, name);
        const ownerId = owners.get(name.toLowerCase()) || owners.get(name) || null;
        const owner = ownerId ? this.store.sessions.get(ownerId) || null : null;
        const m = await this.measured(dir);
        out.push({ name, project, dir, owner, ownerId, gone: !!ownerId && !owner, keep: this.keepReason(owner), lastUsed: m.lastUsed, bytes: m.bytes, files: m.files });
      }
    }
    return out;
  }

  // DATA_DIR/sessions-v1: one item, the whole folder (or none)
  async v1Items() {
    try {
      if (!(await fsp.lstat(this.v1Root)).isDirectory()) return [];
    } catch {
      return [];
    }
    return [{ name: path.basename(this.v1Root), dir: this.v1Root, ...(await this.measured(this.v1Root)) }];
  }

  // DATA_DIR/sessions-trash/<id>: one item per folder
  async trashItems() {
    const out = [];
    for (const name of await this.subdirs(this.trashRoot)) {
      const dir = path.join(this.trashRoot, name);
      out.push({ name, dir, ...(await this.measured(dir)) });
    }
    return out;
  }

  // <temp>/crunch-*: the test scripts' folders
  async leftoverItems() {
    const out = [];
    for (const name of await this.subdirs(this.tempRoot)) {
      if (!LEFTOVER.test(name)) continue;
      const dir = path.join(this.tempRoot, name);
      out.push({ name, dir, ...(await this.measured(dir)) });
    }
    return out;
  }

  // <temp>/wsl-crashes: WSL's crash dumps (files)
  async wslItems() {
    const out = [];
    let ents = [];
    try {
      ents = await fsp.readdir(this.wslRoot, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;
      const dir = path.join(this.wslRoot, e.name);
      if (e.isDirectory()) out.push({ name: e.name, dir, ...(await this.measured(dir)) });
      else {
        try {
          const st = await fsp.lstat(dir);
          out.push({ name: e.name, dir, bytes: st.size, files: 1, lastUsed: Math.round(st.mtimeMs) });
        } catch {
          /* gone */
        }
      }
    }
    return out;
  }

  // ── what goes ──
  // → [{ group, name, dir, bytes, label }] for the days and groups asked. auto: the pass by itself (only folders whose
  // session Crunch Code knows: never a Claude Code folder of a conversation it did not see)
  async plan({ days, groups = GROUPS, auto = false } = {}) {
    const t = this.now();
    const age = days * DAY;
    const items = [];
    const want = new Set(groups);
    if (want.has('scratch')) {
      for (const x of await this.scratchItems({ skipNewerThan: auto ? age : 0 })) {
        if (x.other || x.keep || x.unmeasured) continue;
        if (t - x.lastUsed < age) continue;
        items.push({ group: 'scratch', name: x.name, dir: x.dir, bytes: x.bytes, files: x.files, lastUsed: x.lastUsed, session: this.sessionLabel(x.session), orphan: x.orphan });
      }
    }
    if (want.has('claude')) {
      for (const x of await this.claudeItems()) {
        if (x.keep) continue;
        const ownerUsed = x.owner ? Number(x.owner.updatedAt) || 0 : 0;
        const lastUsed = Math.max(x.lastUsed, ownerUsed);
        // the folder of a session it cleans (not used for the days), or of a deleted session (not touched for a day);
        // by itself never one of a conversation Crunch Code did not see, by hand also those (not used for the days)
        if (auto && !x.ownerId) continue;
        if (x.gone ? t - x.lastUsed < GONE_GRACE : t - lastUsed < age) continue;
        items.push({ group: 'claude', name: x.name, project: x.project, dir: x.dir, bytes: x.bytes, files: x.files, lastUsed, session: this.sessionLabel(x.owner), gone: x.gone, unknown: !x.ownerId });
      }
    }
    if (!auto && want.has('leftovers')) {
      for (const x of await this.leftoverItems()) {
        if (t - x.lastUsed < LEFTOVER_AGE) continue;
        items.push({ group: 'leftovers', name: x.name, dir: x.dir, bytes: x.bytes, files: x.files, lastUsed: x.lastUsed });
      }
    }
    if (!auto && want.has('wsl')) {
      for (const x of await this.wslItems()) {
        if (t - x.lastUsed < WSL_FRESH) continue;
        items.push({ group: 'wsl', name: x.name, dir: x.dir, bytes: x.bytes, files: x.files, lastUsed: x.lastUsed });
      }
    }
    // the sessions' old copies and the folders of deleted sessions: by hand only, whatever the days
    if (!auto && want.has('v1')) for (const x of await this.v1Items()) items.push({ group: 'v1', name: x.name, dir: x.dir, bytes: x.bytes, files: x.files, lastUsed: x.lastUsed });
    if (!auto && want.has('trash')) for (const x of await this.trashItems()) items.push({ group: 'trash', name: x.name, dir: x.dir, bytes: x.bytes, files: x.files, lastUsed: x.lastUsed });
    return items;
  }

  // a folder may only be deleted when it is in one of the places (never the place itself)
  allowed(item) {
    const d = item.dir;
    if (item.group === 'scratch') return inside(d, this.scratchRoot) && path.dirname(path.resolve(d)) === this.scratchRoot && SESSION_ID.test(path.basename(d));
    if (item.group === 'claude') return inside(d, this.claudeRoot) && CLAUDE_ID.test(path.basename(d));
    if (item.group === 'leftovers') return path.dirname(path.resolve(d)) === this.tempRoot && LEFTOVER.test(path.basename(d));
    if (item.group === 'wsl') return path.dirname(path.resolve(d)) === this.wslRoot;
    if (item.group === 'v1') return path.resolve(d) === this.v1Root;
    if (item.group === 'trash') return inside(d, this.trashRoot) && path.dirname(path.resolve(d)) === this.trashRoot;
    return false;
  }

  // delete what the plan names (asked again here: what the page saw may be old). by: 'auto' | 'user'
  // → { at, by, days, bytes, count, failed: [{ group, name, error, left }] }
  async clean({ days, groups = GROUPS, by = 'user' } = {}) {
    const job = this.busy.then(() => this.cleanNow({ days, groups, by }));
    this.busy = job.catch(() => {});
    return job;
  }

  async cleanNow({ days, groups, by }) {
    const items = await this.plan({ days, groups, auto: by === 'auto' });
    let bytes = 0;
    let count = 0;
    const failed = [];
    const perGroup = {};
    for (const it of items) {
      if (!this.allowed(it)) continue;
      // the session may have started a turn since the plan was made
      if (it.group === 'scratch' && this.keepReason(this.store.sessions.get(it.name))) continue;
      const r = await removeTree(it.dir);
      let left = 0;
      if (r.failed) left = (await measure(it.dir)).bytes;
      const freed = Math.max(0, it.bytes - left);
      bytes += freed;
      if (freed > 0 || !r.failed) count++;
      perGroup[it.group] = (perGroup[it.group] || 0) + freed;
      if (r.failed) failed.push({ group: it.group, name: it.name, error: r.error, left, files: r.failed });
    }
    const result = { at: this.now(), by, days, bytes, count, groups: perGroup, failed: failed.slice(0, 50), failedCount: failed.length };
    if (count || failed.length) {
      this.state.history = [...this.state.history, { at: result.at, by, days, bytes, count, groups: perGroup, failed: failed.length }].slice(-HISTORY_MAX);
      this.writeState();
      const parts = Object.entries(perGroup).map(([g, b]) => `${g} ${mb(b)}`).join(', ');
      this.log(`  ▶ storage: deleted ${mb(bytes)} in ${count} folder(s)${parts ? ` (${parts})` : ''}, ${by === 'auto' ? `by itself (not used for ${days} days)` : `asked on the screen (not used for ${days} days)`}${failed.length ? `; ${failed.length} could not be deleted completely (first: ${failed[0].error})` : ''}`);
    }
    this.cache = null;
    return result;
  }

  // the pass by itself: settings.cleanupDays (0 = off)
  async autoPass() {
    const days = this.settings.cleanupDays;
    if (!days) return null;
    return this.clean({ days, groups: AUTO_GROUPS, by: 'auto' });
  }

  // ── the screen ──
  // GET /api/storage: the sizes. Measured again after a minute (or after a delete)
  async report({ fresh = false } = {}) {
    if (!fresh && this.cache && this.now() - this.cache.at < REPORT_TTL) return this.cache.value;
    const t = this.now();
    const [scratch, claude, leftovers, wsl, v1, trash] = await Promise.all([this.scratchItems(), this.claudeItems(), this.leftoverItems(), this.wslItems(), this.v1Items(), this.trashItems()]);
    await this.checkDisk().catch(() => {});
    const sum = (xs) => xs.reduce((a, x) => a + (x.bytes || 0), 0);
    const bySize = (a, b) => b.bytes - a.bytes;
    const sessionItems = scratch.filter((x) => !x.other);
    const value = {
      at: t,
      disk: this.status(),
      settings: { cleanupDays: this.settings.cleanupDays, lowDiskGb: this.settings.lowDiskGb },
      scratch: {
        root: this.scratchRoot,
        bytes: sum(scratch),
        count: sessionItems.length,
        other: sum(scratch.filter((x) => x.other)),
        items: sessionItems.sort(bySize).slice(0, 30).map((x) => ({ ...this.sessionLabel(x.session), id: x.name, orphan: x.orphan, keep: x.keep, lastUsed: x.lastUsed, bytes: x.bytes, files: x.files, cut: !!x.cut })),
      },
      claude: {
        root: this.claudeRoot,
        bytes: sum(claude),
        count: claude.length,
        mine: sum(claude.filter((x) => x.ownerId)),
        items: claude.sort(bySize).slice(0, 10).map((x) => ({ id: x.name.slice(0, 8), session: this.sessionLabel(x.owner), gone: x.gone, unknown: !x.ownerId, keep: x.keep, lastUsed: x.lastUsed, bytes: x.bytes })),
      },
      leftovers: { root: this.tempRoot, bytes: sum(leftovers), count: leftovers.length, old: leftovers.filter((x) => t - x.lastUsed >= LEFTOVER_AGE).length },
      // the test browsers' shared profile folders (scripts/lib/cdp.mjs): used again, never deleted from here
      browsers: await this.browsersSize(),
      wsl: { root: this.wslRoot, bytes: sum(wsl), count: wsl.length },
      // (count: v1 the files in the copy; trash the folders)
      v1: { root: this.v1Root, bytes: sum(v1), count: v1.reduce((a, x) => a + (x.files || 0), 0) },
      trash: { root: this.trashRoot, bytes: sum(trash), count: trash.length },
      history: this.state.history.slice(-5).reverse(),
      days: MANUAL_DAYS,
    };
    this.cache = { at: t, value };
    return value;
  }

  // scratch/_test-browsers: the profile folders the test browsers use again (scripts/lib/cdp.mjs) → { root, bytes, count }
  async browsersSize() {
    const root = path.join(this.scratchRoot, '_test-browsers');
    let count = 0;
    for (const kind of await this.subdirs(root)) count += (await this.subdirs(path.join(root, kind))).length;
    return { root, bytes: (await measure(root)).bytes, count };
  }

  // POST /api/storage/plan and /clean: { days, groups } from the page, checked (a refusal has status 400: the route
  // answers with it)
  parseAsk(body = {}) {
    const no = (text) => Object.assign(new Error(text), { status: 400 });
    const days = Number(body && body.days);
    if (!MANUAL_DAYS.includes(days)) throw no(`days must be one of ${MANUAL_DAYS.join(', ')}`);
    const groups = Array.isArray(body.groups) ? [...new Set(body.groups.map(String))] : [];
    if (!groups.length || groups.some((g) => !GROUPS.includes(g))) throw no(`groups must be some of ${GROUPS.join(', ')}`);
    return { days, groups };
  }

  async preview(body) {
    const { days, groups } = this.parseAsk(body);
    const items = (await this.plan({ days, groups })).filter((x) => this.allowed(x));
    const bytes = items.reduce((a, x) => a + x.bytes, 0);
    return { days, groups, bytes, count: items.length, items: items.map(({ dir, ...x }) => ({ ...x, place: path.relative(this.tempRoot, dir).startsWith('..') ? path.relative(this.dataDir, dir) : path.relative(this.tempRoot, dir) })) };
  }

  // ── the free space ──
  async drives() {
    const seen = new Map();
    for (const [what, dir] of [['data', this.dataDir], ['temp', this.tempRoot]]) {
      const d = await this.disk(dir).catch(() => null);
      if (!d) continue;
      const key = d.drive;
      if (seen.has(key)) seen.get(key).holds.push(what);
      else seen.set(key, { ...d, holds: [what] });
    }
    return [...seen.values()];
  }

  status() {
    const gb = this.settings.lowDiskGb;
    const drives = (this.diskState && this.diskState.drives) || [];
    return { at: this.diskState ? this.diskState.at : null, threshold: gb, drives, low: gb > 0 ? drives.filter((d) => d.free < gb * GB).map((d) => d.drive) : [] };
  }

  // every 5 minutes: under the line → every page hears it, and GameMaster (once a day per drive); 1 GB above it → the
  // pages hear that it ended
  async checkDisk() {
    const drives = await this.drives();
    this.diskState = { at: this.now(), drives };
    const gb = this.settings.lowDiskGb;
    const low = gb > 0 ? drives.filter((d) => d.free < gb * GB) : [];
    const key = low.map((d) => d.drive).sort().join(',');
    if (key && key !== this.lowKey) {
      this.lowKey = key;
      this.tell({ type: 'storage', storage: this.status() });
      for (const d of low) {
        this.log(`  ⚠ storage: ${d.drive} has ${mb(d.free)} free (less than ${gb} GB). OPTIONS → DATA → STORAGE shows what can be deleted`);
        this.tellGm(d, gb);
      }
    } else if (!key && this.lowKey) {
      const clear = gb === 0 || drives.every((d) => d.free >= gb * GB + GB);
      if (clear) {
        this.lowKey = '';
        this.tell({ type: 'storage', storage: this.status() });
      }
    }
    return this.status();
  }

  // GameMaster's inbox (server/gm/host.js addNotice), kind 'disk': it decides whether the phone hears it. The inbox
  // keeps one notice per key; the key holds the day, so it is told again the next day while the drive stays low
  tellGm(d, gb) {
    const gm = this.gm;
    if (!gm || typeof gm.addNotice !== 'function') return null;
    try {
      return gm.addNotice({ key: `disk:${d.drive}:${day(this.now())}`, kind: 'disk', id: gm.session ? gm.session.id : null, drive: d.drive, free: d.free, total: d.total, threshold: gb, holds: d.holds });
    } catch {
      return null;
    }
  }
}
