// Checks for the storage (server/storage.js, server/routes/storage.js). Called from scripts/server-test.js (also alone:
// node scripts/server-test.js --storage). Everything happens in a temp folder of its own: a fake data folder with its
// scratch, a fake temp folder (claude, crunch-*, wsl-crashes) and a fake store; the real ~/.crunch-code and the real
// temp folder are never looked at, and nothing outside the test folder is deleted.
//   unit:   an old unused session's scratch is deleted, with its Claude Code folder; a running session, one that waits
//           for the BOSS, a skill session, GameMaster and a session with a file written lately are kept; the days
//           count; OFF deletes nothing; a deleted session's Claude Code folder goes, an unknown one only by hand; the
//           test leftovers and WSL's dumps only by hand; a link inside is removed, not followed; a read-only file
//           goes; what was deleted is kept in storage.json and logged; a low free space is told once, to the pages and
//           to GameMaster, and its end too
//   server: GET /api/storage, /api/storage/status, the settings, a plan and a clean through the API (with the page pass)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const J = (v) => JSON.stringify(v);
const DAY = 24 * 3600 * 1000;
const GB = 1024 ** 3;
export const storageStats = { checks: 0, failed: 0 };

// a file of `size` bytes, and every folder on the way
function put(file, size = 1000) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(size, 120));
  return file;
}

// every file and folder under dir (dir too) gets this time
function age(dir, at) {
  const t = new Date(at);
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(p);
      fs.utimesSync(p, t, t);
    }
    fs.utimesSync(d, t, t);
  };
  walk(dir);
}

export async function storageUnitChecks({ check }) {
  const c = (ok, msg) => {
    storageStats.checks++;
    if (!ok) storageStats.failed++;
    check(ok, `storage: ${msg}`);
  };
  const { Storage, measure, removeTree, diskFree } = await import('../../server/storage.js');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-storage-'));
  try {
    const data = path.join(base, 'data');
    const scratch = path.join(data, 'scratch');
    const temp = path.join(base, 'temp');
    const outside = path.join(base, 'outside');
    put(path.join(outside, 'keep-me.txt'));
    const now = Date.now();
    const old = now - 10 * DAY;
    const ids = { a: 'aaaaaaaaaaa1', b: 'bbbbbbbbbbb1', w: 'ccccccccccc1', k: 'ddddddddddd1', g: 'eeeeeeeeeee1', f: 'fffffffffff1', t: '111111111111', orphan: '999999999999' };
    const uuid = (n) => `${String(n).repeat(8).slice(0, 8)}-1111-2222-3333-444444444444`;
    const cid = { a: uuid(1), b: uuid(2), unknown: uuid(3), gone: uuid(4) };
    const sessions = new Map();
    const ses = (id, extra = {}) => sessions.set(id, { id, seq: sessions.size + 1, title: `session ${id.slice(0, 2)}`, updatedAt: old, harnessSessions: {}, ...extra });
    ses(ids.a, { harnessSessions: { 'claude-code': cid.a } });
    ses(ids.b, { harnessSessions: { 'claude-code': cid.b } });
    ses(ids.w, { _state: 'blocked' });
    ses(ids.k, { kind: 'skill' });
    ses(ids.g, { kind: 'gm' });
    ses(ids.f);
    ses(ids.t, { updatedAt: now - 3 * DAY });
    const store = { sessions, runs: new Map([[ids.b, {}]]), meta: (s) => ({ state: s._state || (store.runs.has(s.id) ? 'working' : 'idle') }) };
    const settings = { cleanupDays: 7, lowDiskGb: 5 };
    // the scratch folders: each with a file; a's has a link to a folder outside and a read-only file
    for (const id of Object.values(ids)) put(path.join(scratch, id, 'shot.png'), 2000);
    put(path.join(scratch, 'notes', 'mine.txt'));
    const ro = put(path.join(scratch, ids.a, 'repo', '.git', 'objects', 'ab', 'cdef'), 500);
    fs.chmodSync(ro, 0o444);
    let linked = false;
    try {
      fs.symlinkSync(outside, path.join(scratch, ids.a, 'link-out'), process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch {
      linked = false;
    }
    // Claude Code's folders: a's and b's (known), one unknown, one of a session deleted earlier (named in storage.json)
    for (const k of Object.keys(cid)) put(path.join(temp, 'claude', 'proj1', cid[k], 'scratchpad', 'copy.txt'), 3000);
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'storage.json'), J({ claude: { [cid.gone]: '777777777777' }, history: [] }));
    // the test leftovers and WSL's dumps
    put(path.join(temp, 'crunch-sweep-old', 'chrome', '1', 'Default', 'Bookmarks'), 4000);
    put(path.join(temp, 'crunch-sweep-new', 'x.txt'), 4000);
    put(path.join(temp, 'other-app', 'x.txt'), 4000);
    put(path.join(temp, 'wsl-crashes', 'old.dmp'), 5000);
    // everything old, then: f's scratch got a file now, a new leftover and a new dump
    for (const d of [scratch, temp]) age(d, old);
    put(path.join(scratch, ids.f, 'fresh.log'), 100);
    age(path.join(temp, 'crunch-sweep-new'), now);
    put(path.join(temp, 'wsl-crashes', 'new.dmp'), 5000);
    fs.utimesSync(path.join(temp, 'claude', 'proj1', cid.gone), new Date(now - 2 * DAY), new Date(now - 2 * DAY));
    age(path.join(temp, 'claude', 'proj1', cid.gone), now - 2 * DAY);

    const told = [];
    const notices = [];
    const lines = [];
    let free = 50 * GB;
    const gm = { session: { id: 'gmgmgmgmgmgm' }, addNotice: (ev) => (notices.push(ev), ev) };
    const st = new Storage({ store, settings, gm, tell: (ev) => told.push(ev), log: (l) => lines.push(l), scratchRoot: scratch, tempRoot: temp, dataDir: data, disk: async () => ({ drive: 'X:', free, total: 500 * GB }) });

    // measure: the size of a's scratch (its link is not followed)
    const ma = await measure(path.join(scratch, ids.a));
    c(ma.bytes === 2500 && ma.files === 2, `measure counts a folder's files and not what a link points to (${J(ma)})`);

    // OFF: the pass by itself deletes nothing
    settings.cleanupDays = 0;
    c((await st.autoPass()) === null && fs.existsSync(path.join(scratch, ids.a)), 'OFF (0 days): the pass by itself deletes nothing');

    // the plan by hand (7 days, every group): what it offers
    const plan = await st.preview({ days: 7, groups: ['scratch', 'claude', 'leftovers', 'wsl'] });
    const names = (g) => plan.items.filter((x) => x.group === g).map((x) => x.name).sort();
    c(J(names('scratch')) === J([ids.a, ids.orphan].sort()), `by hand, 7 days: the scratch of the old unused session and of a session that no longer exists; not running, BOSS, skill, GameMaster, a fresh file, 3 days, or another folder (${J(names('scratch'))})`);
    c(J(names('claude')) === J([cid.a, cid.unknown, cid.gone].sort()), `by hand: the Claude Code folders of the old session, of a deleted one and of one Crunch Code does not know; not the running session's (${J(names('claude'))})`);
    c(J(names('leftovers')) === J(['crunch-sweep-old']) && J(names('wsl')) === J(['old.dmp']), `by hand: only the old crunch-* folder and the old WSL dump (${J(names('leftovers'))} ${J(names('wsl'))})`);
    c(!plan.items.some((x) => 'dir' in x) && plan.items.every((x) => typeof x.place === 'string'), 'the plan the page gets names places relative to the data or temp folder, not whole paths');
    const plan1 = await st.preview({ days: 1, groups: ['scratch'] });
    c(plan1.items.some((x) => x.name === ids.t) && !plan1.items.some((x) => x.name === ids.f), `the days count: 1 day also offers the session used 3 days ago, still not the one with a fresh file (${J(plan1.items.map((x) => x.name))})`);
    let bad = 0;
    for (const body of [{ days: 2, groups: ['scratch'] }, { days: 7, groups: ['x'] }, { days: 7, groups: [] }]) {
      try {
        st.parseAsk(body);
      } catch (e) {
        if (e.status === 400) bad++;
      }
    }
    c(bad === 3, `a day count or a group that is not offered is refused (${bad}/3)`);
    c(!st.allowed({ group: 'scratch', dir: outside }) && !st.allowed({ group: 'leftovers', dir: path.join(temp, 'other-app') }) && !st.allowed({ group: 'scratch', dir: scratch }), 'nothing outside the places is ever allowed (another folder, another app in the temp folder, the scratch folder itself)');

    // the pass by itself, 7 days: scratch and the Claude Code folders of known sessions only
    settings.cleanupDays = 7;
    const r = await st.autoPass();
    const ex = (...p) => fs.existsSync(path.join(...p));
    c(!ex(scratch, ids.a) && !ex(scratch, ids.orphan), `by itself: the old unused session's scratch and the orphan scratch are deleted (${J(r)})`);
    c(ex(scratch, ids.b) && ex(scratch, ids.w) && ex(scratch, ids.k) && ex(scratch, ids.g) && ex(scratch, ids.f) && ex(scratch, ids.t) && ex(scratch, 'notes', 'mine.txt'), 'by itself: running, BOSS, skill, GameMaster, a fresh file, 3 days and another folder stay');
    c(!ex(temp, 'claude', 'proj1', cid.a) && !ex(temp, 'claude', 'proj1', cid.gone) && ex(temp, 'claude', 'proj1', cid.b) && ex(temp, 'claude', 'proj1', cid.unknown), 'by itself: the Claude Code folder of the cleaned session and of the deleted one go; the running session\'s and the unknown one stay');
    c(ex(temp, 'crunch-sweep-old') && ex(temp, 'wsl-crashes', 'old.dmp'), 'by itself: the test leftovers and WSL dumps stay (only by hand)');
    c(!linked || fs.existsSync(path.join(outside, 'keep-me.txt')), `a link inside a deleted folder is removed, not followed: the folder it pointed to keeps its file${linked ? '' : ' (no link could be made here)'}`);
    c(r && r.bytes === 2500 + 2000 + 3000 * 2 && r.count === 4 && r.failedCount === 0, `the pass says what it deleted (${J(r && { bytes: r.bytes, count: r.count, failed: r.failedCount })})`);
    const saved = JSON.parse(fs.readFileSync(path.join(data, 'storage.json'), 'utf8'));
    c(saved.history.length === 1 && saved.history[0].by === 'auto' && saved.history[0].bytes === r.bytes && saved.claude[cid.a] === ids.a, `storage.json keeps the delete and the Claude Code ids it saw (${J(saved.history)})`);
    c(lines.some((l) => /storage: deleted .* in 4 folder\(s\)/.test(l) && /by itself/.test(l)), `the server's log says what was deleted (${J(lines)})`);

    // by hand: the leftovers and WSL's dumps
    const r2 = await st.clean({ days: 7, groups: ['leftovers', 'wsl'], by: 'user' });
    c(!ex(temp, 'crunch-sweep-old') && ex(temp, 'crunch-sweep-new') && ex(temp, 'other-app', 'x.txt') && !ex(temp, 'wsl-crashes', 'old.dmp') && ex(temp, 'wsl-crashes', 'new.dmp') && r2.bytes === 9000, `by hand: the old crunch-* folder and the old dump go; the new ones and another app's folder stay (${J({ bytes: r2.bytes, count: r2.count })})`);
    // the sessions' old copies (sessions-v1) and the folders of deleted sessions (sessions-trash): by hand only,
    // whatever the days; never the sessions folder itself
    put(path.join(data, 'sessions-v1', 'aaaaaaaaaaa1.json'), 6000);
    put(path.join(data, 'sessions-v1', 'bbbbbbbbbbb1.json'), 1000);
    put(path.join(data, 'sessions-trash', '888888888888', 'index.jsonl'), 700);
    put(path.join(data, 'sessions', 'aaaaaaaaaaa1.json'), 300);
    st.cache = null;
    const rep = await st.report({ fresh: true });
    await st.autoPass();
    const autoKept = ex(data, 'sessions-v1', 'aaaaaaaaaaa1.json') && ex(data, 'sessions-trash', '888888888888');
    const planV = await st.preview({ days: 30, groups: ['v1', 'trash'] });
    const onlyNew = planV.items.map((x) => `${x.group}:${x.name}:${x.bytes}`).sort();
    c(rep.v1 && rep.v1.bytes === 7000 && rep.v1.count === 2 && rep.trash && rep.trash.bytes === 700 && rep.trash.count === 1 && autoKept && J(onlyNew) === J(['trash:888888888888:700', 'v1:sessions-v1:7000']), `the sessions' old copies and a deleted session's folder: on the screen with their sizes, never by itself, offered by hand whatever the days (30 days: ${J(onlyNew)})`);
    c(!st.allowed({ group: 'v1', dir: path.join(data, 'sessions') }) && !st.allowed({ group: 'trash', dir: path.join(data, 'sessions-trash') }) && !st.allowed({ group: 'trash', dir: path.join(data, 'sessions', 'aaaaaaaaaaa1.json') }) && st.allowed({ group: 'v1', dir: path.join(data, 'sessions-v1') }), 'the old copies\' group allows only sessions-v1 itself, the trash only a folder inside it: never the sessions folder');
    const r3 = await st.clean({ days: 30, groups: ['v1', 'trash'], by: 'user' });
    c(!ex(data, 'sessions-v1') && !ex(data, 'sessions-trash', '888888888888') && ex(data, 'sessions', 'aaaaaaaaaaa1.json') && r3.bytes === 7700 && r3.count === 2, `by hand: the old copies and the deleted session's folder are deleted; the sessions stay (${J({ bytes: r3.bytes, count: r3.count })})`);
    // a session that started meanwhile is left (the server asks again)
    put(path.join(scratch, ids.t, 'x.bin'), 10);
    age(path.join(scratch, ids.t), old);
    sessions.get(ids.t).updatedAt = old;
    store.runs.set(ids.t, {});
    await st.clean({ days: 7, groups: ['scratch'], by: 'user' });
    c(ex(scratch, ids.t), 'a session that runs when "clean now" is pressed keeps its scratch');
    store.runs.delete(ids.t);
    // removeTree goes on past what refuses, and a read-only file goes (checked above with a's git object)
    const rt = await removeTree(path.join(base, 'no-such-folder'));
    c(rt.failed === 0, 'removeTree of a folder that is not there is not an error');

    // the free space: low → the pages and GameMaster hear it once; again low → nothing new; 1 GB over the line → the end
    free = 3 * GB;
    await st.checkDisk();
    await st.checkDisk();
    const lowEv = told.filter((e) => e.type === 'storage');
    c(lowEv.length === 1 && J(lowEv[0].storage.low) === J(['X:']) && lowEv[0].storage.threshold === 5, `under 5 GB: every page hears it once (${J(lowEv)})`);
    c(notices.length === 1 && notices[0].kind === 'disk' && notices[0].drive === 'X:' && notices[0].free === 3 * GB && /^disk:X::\d{4}-\d{2}-\d{2}$/.test(notices[0].key), `GameMaster gets one notice of kind disk, keyed by the drive and the day (${J(notices)})`);
    free = 5.5 * GB;
    await st.checkDisk();
    c(told.filter((e) => e.type === 'storage').length === 1, 'just over the line (under 1 GB more): still low, nothing new is told');
    free = 7 * GB;
    await st.checkDisk();
    const endEv = told.filter((e) => e.type === 'storage');
    c(endEv.length === 2 && J(endEv[1].storage.low) === J([]), `1 GB over the line: the pages hear that it ended (${J(endEv.map((e) => e.storage.low))})`);
    settings.lowDiskGb = 0;
    free = 1 * GB;
    await st.checkDisk();
    c(told.filter((e) => e.type === 'storage').length === 2 && st.status().low.length === 0, 'the free-space line OFF: nothing is told');
    // the real drive of this folder: numbers that make sense (statfs, PowerShell or df)
    const real = await diskFree(base);
    c(real && real.free > 0 && real.total >= real.free && typeof real.drive === 'string', `the free space of this PC's drive is read (${J(real && { drive: real.drive, gb: Math.round(real.free / GB) })})`);
  } finally {
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch {
      /* a link on Windows may need a second try */
    }
  }
}

// through a test server: request(method, path, body) carries the page pass (scripts/server-test.js)
export async function storageServerChecks({ check, request, dataDir }) {
  const c = (ok, msg) => {
    storageStats.checks++;
    if (!ok) storageStats.failed++;
    check(ok, `storage: ${msg}`);
  };
  const rep = await request('GET', '/api/storage');
  const r = rep.json || {};
  c(rep.status === 200 && r.scratch && r.claude && r.leftovers && r.wsl && r.disk && Array.isArray(r.disk.drives) && Array.isArray(r.days), `GET /api/storage: the sizes of the four places and the drives (${rep.status} ${J(Object.keys(r))})`);
  c(r.leftovers && r.scratch && path.resolve(r.leftovers.root) !== path.resolve(os.tmpdir()) && path.resolve(r.scratch.root) === path.resolve(dataDir, 'scratch'), `the test server looks at its own data folder and its own temp folder, not this PC's (${r.scratch && r.scratch.root} · ${r.leftovers && r.leftovers.root})`);
  const stat = await request('GET', '/api/storage/status');
  c(stat.status === 200 && Array.isArray(stat.json.drives) && Array.isArray(stat.json.low), `GET /api/storage/status: the free space (${J(stat.json)})`);
  const put1 = await request('PUT', '/api/settings', { cleanupDays: 3, lowDiskGb: 10 });
  const put2 = await request('PUT', '/api/settings', { cleanupDays: 5, lowDiskGb: 7 });
  c(put1.status === 200 && put1.json.cleanupDays === 3 && put1.json.lowDiskGb === 10 && put2.json.cleanupDays === 3 && put2.json.lowDiskGb === 10 && J(put1.json.cleanupChoices) === J([0, 1, 3, 7, 14, 30]), `the settings take the offered days and GB only (${J({ a: [put1.json.cleanupDays, put1.json.lowDiskGb], b: [put2.json.cleanupDays, put2.json.lowDiskGb] })})`);
  await request('PUT', '/api/settings', { cleanupDays: 7, lowDiskGb: 5 });
  const badPlan = await request('POST', '/api/storage/plan', { days: 2, groups: ['scratch'] });
  const plan = await request('POST', '/api/storage/plan', { days: 1, groups: ['scratch', 'claude'] });
  c(badPlan.status === 400 && plan.status === 200 && Array.isArray(plan.json.items), `POST /api/storage/plan: a day count not offered is refused; a plan comes back (${badPlan.status} ${plan.status} ${plan.json && plan.json.count})`);
  // a scratch folder of a session made now is never in a plan for 1 day, and "clean" leaves it
  const mine = (await request('GET', '/api/sessions')).json.sessions[0];
  const dir = mine ? path.join(dataDir, 'scratch', mine.id) : null;
  if (dir) put(path.join(dir, 'kept.txt'));
  const cl = await request('POST', '/api/storage/clean', { days: 1, groups: ['scratch'] });
  c(cl.status === 200 && typeof cl.json.bytes === 'number' && (!dir || fs.existsSync(path.join(dir, 'kept.txt'))), `POST /api/storage/clean: done, and a session used now keeps its scratch (${cl.status} ${J(cl.json)})`);
}
