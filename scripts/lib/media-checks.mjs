// Checks for the LOG's pictures (server/media.js, the /api/sessions/:id/file route): what a reply may show and what the
// server refuses. Called from scripts/server-test.js with its test server, its data folder and a session whose work
// folder is `tmp`. Every file and session it makes is removed at the end.
//   - the session's own scratch folder: shown (a picture the AI made there and names in its reply)
//   - a work folder that holds the data folder (here the system temp folder): its own files show, the data folder's
//     do not, except through this session's scratch and tool-images; another session's scratch, a key file's place
//     (browser-profiles/) and the rest of the data folder are refused
//   - a junction into the data folder: judged where it leads
//   - only image files (no SVG, TIFF, EXE); a picture over 25 MB is refused
//   - Antigravity's pictures: only its own conversations' folders (antigravityMediaChecks, below)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

export async function mediaChecks({ check, request, rawGet, tmp, dataDir, sid }) {
  const made = []; // files to remove
  const put = (file, bytes = PNG1) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    made.push(file);
    return file;
  };
  const pic = (id, p) => rawGet(`/api/sessions/${id}/file?path=${encodeURIComponent(p)}`);
  let wide = null;
  let link = null;
  try {
    // the session's own scratch folder
    const ownShot = put(path.join(dataDir, 'scratch', sid, 'out', 'release-v0.1.0-ja.png'));
    const r1 = await pic(sid, ownShot);
    check(r1.status === 200 && r1.headers['content-type'] === 'image/png', `a picture in the session's own scratch folder is shown (got ${r1.status})`);

    // a session whose work folder holds the data folder (the system temp folder holds both tmp and the data folder)
    const holder = path.dirname(dataDir);
    const made1 = await request('POST', '/api/sessions', { workspace: holder });
    wide = made1.json && made1.json.id;
    check(!!wide, `a session on the folder that holds the data folder (${made1.status})`);
    if (!wide) return;
    const mine = put(path.join(dataDir, 'scratch', wide, 'mine.png'));
    const keyPlace = put(path.join(dataDir, 'browser-profiles', 'chrome', '1', 'icon.png'));
    const elsewhere = put(path.join(dataDir, 'sessions', 'stray.png'));
    const kept = put(path.join(dataDir, 'tool-images', 'media-check.png'));
    const inTmp = put(path.join(tmp, 'art', 'media-check.png'));
    const [a, b, c, d, e, f] = await Promise.all([pic(wide, mine), pic(wide, ownShot), pic(wide, keyPlace), pic(wide, elsewhere), pic(wide, kept), pic(wide, inTmp)]);
    check(a.status === 200 && e.status === 200 && f.status === 200, `the wide work folder: its own scratch, tool-images and its own files show (got ${a.status}, ${e.status}, ${f.status})`);
    check(b.status === 403 && c.status === 403 && d.status === 403, `the wide work folder: another session's scratch, a key file's place and the rest of the data folder are refused (got ${b.status}, ${c.status}, ${d.status})`);

    // outside every folder of the session: refused
    const outside = put(path.join(os.tmpdir(), `crunch-media-outside-${process.pid}.png`));
    const g = await pic(sid, outside);
    check(g.status === 403, `a picture outside the session's folders is refused (got ${g.status})`);

    // a junction from the work folder into the data folder: judged where it leads
    link = path.join(tmp, `peek-${process.pid}`);
    fs.symlinkSync(dataDir, link, 'junction');
    const [h, i] = await Promise.all([pic(sid, path.join(path.basename(link), 'browser-profiles', 'chrome', '1', 'icon.png')), pic(sid, path.join(path.basename(link), 'scratch', wide, 'mine.png'))]);
    check(h.status === 403 && i.status === 403, `a junction into the data folder is judged where it leads: a key file's place, another session's scratch (got ${h.status}, ${i.status})`);

    // only image files; a picture over 25 MB
    put(path.join(tmp, 'art', 'x.svg'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    put(path.join(tmp, 'art', 'x.tiff'), PNG1);
    put(path.join(tmp, 'art', 'x.exe'), PNG1);
    const [j, k, l] = await Promise.all([pic(sid, 'art/x.svg'), pic(sid, 'art/x.tiff'), pic(sid, 'art/x.exe')]);
    check(j.status === 415 && k.status === 415 && l.status === 415, `only image files: no SVG, TIFF or EXE (got ${j.status}, ${k.status}, ${l.status})`);
    put(path.join(tmp, 'art', 'big.png'), Buffer.alloc(26 * 1024 * 1024));
    const m = await pic(sid, 'art/big.png');
    check(m.status === 413, `a picture over 25 MB is refused (got ${m.status})`);
  } finally {
    if (link) {
      try {
        fs.unlinkSync(link); // the junction only, never what it leads to
      } catch {
        try {
          fs.rmdirSync(link);
        } catch {
          /* gone */
        }
      }
    }
    for (const f of made) fs.rmSync(f, { force: true });
    if (wide) await request('DELETE', `/api/sessions/${wide}`);
  }
}

// Antigravity's pictures (server/media.js harnessPictureDirs). Antigravity saves what it makes in its brain folder, a
// folder per conversation (its ACP session id); a session shows only the folders of its own conversations. brain: the
// test server's CRUNCH_ANTIGRAVITY_BRAIN (a fake one in the OS temp folder, never the real ~/.gemini). Called after the
// trial ACP agents' checks (their harnesses are ready then)
//   - in this process: the ids a session used are kept (the newest 20, Antigravity only), a bad id is never a folder
//   - the test server: after a fake Antigravity turn, its conversation's folder shows; another conversation's folder,
//     the brain folder itself, a folder next to it and a session that never ran Antigravity asking are refused
export async function antigravityMediaChecks({ check, request, rawGet, sessionTurn, tmp, brain }) {
  const J = JSON.stringify;
  const { noteHarnessSession, harnessPictureDirs } = await import('../../server/media.js');
  const before = process.env.CRUNCH_ANTIGRAVITY_BRAIN;
  process.env.CRUNCH_ANTIGRAVITY_BRAIN = brain;
  try {
    const s = {};
    noteHarnessSession(s, 'antigravity', 'conv-a');
    noteHarnessSession(s, 'antigravity', 'conv-b'); // (the old one could not be resumed: a new conversation)
    noteHarnessSession(s, 'antigravity', 'conv-a');
    noteHarnessSession(s, 'claude-code', 'cc-1');
    const dirs = harnessPictureDirs(s);
    check(s.harnessSessions.antigravity === 'conv-a' && s.harnessSessions['claude-code'] === 'cc-1' && J(s.harnessUsed) === J({ antigravity: ['conv-b', 'conv-a'] }) && J(dirs) === J([path.join(brain, 'conv-b'), path.join(brain, 'conv-a')]),
      `Antigravity: every conversation id a session used is kept (newest last), another harness's are not; its picture folders are brain/<id> (${J({ used: s.harnessUsed, dirs })})`);
    const older = harnessPictureDirs({ harnessSessions: { antigravity: 'conv-old' } });
    const noAgy = harnessPictureDirs({ harnessSessions: { 'claude-code': 'x' } });
    const bad = harnessPictureDirs({ harnessSessions: { antigravity: '../escape' }, harnessUsed: { antigravity: ['..', 'a/b', 'a.b', 'ok-1'] } });
    for (let i = 0; i < 25; i++) noteHarnessSession(s, 'antigravity', `n${i}`);
    check(J(older) === J([path.join(brain, 'conv-old')]) && !noAgy.length && !harnessPictureDirs({}).length && J(bad) === J([path.join(brain, 'ok-1')]) && s.harnessUsed.antigravity.length === 20 && s.harnessUsed.antigravity[19] === 'n24',
      `Antigravity: a session from before ids were kept shows its newest id's folder; no id, no folder; an id with "." or a slash is never a folder; 20 ids at most (${J({ older, bad })})`);
  } finally {
    if (before == null) delete process.env.CRUNCH_ANTIGRAVITY_BRAIN;
    else process.env.CRUNCH_ANTIGRAVITY_BRAIN = before;
  }

  const made = [];
  const dirs = [];
  const put = (file, bytes = PNG1) => {
    // the folders this makes (innermost last), removed at the end when empty
    const fresh = [];
    for (let d = path.dirname(file); !fs.existsSync(d) && path.dirname(d) !== d; d = path.dirname(d)) fresh.unshift(d);
    dirs.push(...fresh);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    made.push(file);
    return file;
  };
  const pic = (id, p) => rawGet(`/api/sessions/${id}/file?path=${encodeURIComponent(p)}`);
  let S = null;
  let other = null;
  try {
    S = (await request('POST', '/api/sessions', { workspace: tmp, modelRef: 'antigravity/grok-fake-mini' })).json;
    other = (await request('POST', '/api/sessions', { workspace: tmp })).json;
    const otherSid = other && other.id;
    // the fake Antigravity saves a picture in brain/<its conversation id>/ and names it as [name](file:///…)
    const tr = await sessionTurn(S.id, '[agy-pic] make the card mockup', (ev) => (ev.tool === 'run_command' ? 'allow' : null));
    await tr.st.done;
    const ctx = (await request('GET', `/api/sessions/${S.id}/context`)).json || {};
    const conv = ctx.harness && ctx.harness.session;
    check(ctx.harness && ctx.harness.id === 'antigravity' && /^[\w-]+$/.test(conv || ''), `an Antigravity turn keeps its conversation id (${J(ctx.harness || null)})`);
    if (!conv) return;
    const said = tr.evs.filter((ev) => ev.type === 'text.delta').map((ev) => ev.text).join('');
    const url = (said.match(/\]\((file:\/\/\/[^)\s]+)\)/) || [])[1];
    const named = url ? fileURLToPath(url) : '';
    if (named) made.push(named);
    const r0 = named ? await pic(S.id, named) : { status: 0 };
    check(r0.status === 200 && r0.headers['content-type'] === 'image/jpeg' && path.dirname(named) === path.join(brain, conv), `Antigravity: the picture its reply names as a file:/// link (in brain/${conv}/) is shown (got ${r0.status}: ${said.slice(0, 160)})`);
    const mine = put(path.join(brain, conv, 'a4_message_card_mockup_1.jpg'));
    const otherConv = put(path.join(brain, `other-conv-${process.pid}`, 'x.png'));
    const atBrain = put(path.join(brain, `loose-${process.pid}.png`));
    const nextToBrain = put(path.join(path.dirname(brain), `crunch-agy-next-${process.pid}.png`));
    const [a, b, c, d, e, f] = await Promise.all([pic(S.id, mine), pic(S.id, otherConv), pic(S.id, atBrain), pic(S.id, nextToBrain), pic(otherSid, mine), pic(S.id, path.join(brain, conv, '..', `other-conv-${process.pid}`, 'x.png'))]);
    check(a.status === 200 && a.headers['content-type'] === 'image/jpeg', `Antigravity: a picture in this session's conversation folder (brain/${conv}/) is shown (got ${a.status})`);
    check(b.status === 403 && c.status === 403 && d.status === 403 && f.status === 403, `Antigravity: another conversation's folder, the brain folder itself, a folder next to it and a ".." out of the session's folder are refused (got ${b.status}, ${c.status}, ${d.status}, ${f.status})`);
    check(e.status === 403, `Antigravity: a session that never ran Antigravity cannot show its pictures (got ${e.status})`);
  } finally {
    for (const file of made) fs.rmSync(file, { force: true });
    for (const dir of dirs.reverse()) {
      try {
        fs.rmdirSync(dir); // only when empty: the fake's own pictures stay
      } catch {
        /* not empty, or gone */
      }
    }
    if (S && S.id) await request('DELETE', `/api/sessions/${S.id}`);
    if (other && other.id) await request('DELETE', `/api/sessions/${other.id}`);
  }
}
