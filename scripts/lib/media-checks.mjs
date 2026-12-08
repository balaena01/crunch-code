// Checks for the LOG's pictures (server/media.js, the /api/sessions/:id/file route): what a reply may show and what the
// server refuses. Called from scripts/server-test.js with its test server, its data folder and a session whose work
// folder is `tmp`. Every file and session it makes is removed at the end.
//   - the session's own scratch folder: shown (a picture the AI made there and names in its reply)
//   - a work folder that holds the data folder (here the system temp folder): its own files show, the data folder's
//     do not, except through this session's scratch and tool-images; another session's scratch, a key file's place
//     (browser-profiles/) and the rest of the data folder are refused
//   - a junction into the data folder: judged where it leads
//   - only image files (no SVG, TIFF, EXE); a picture over 25 MB is refused
//   - videos: their types, a part of one (Range), the same folders, their own size limit (videoChecks, below)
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

// Videos in the LOG (server/media.js VIDEO_TYPES, rangeOf, sendMedia; the /api/sessions/:id/file route). No video file
// is kept in the repository: the ones here are made in the test's folders (a few dozen bytes each: the server reads
// only the extension and the size; the ones over a size limit are empty files grown to their size, nothing written
// into them) and removed at the end. rawGet: the test's GET that keeps the bytes (body) and the headers
//   - mp4 / webm / mov are sent with their own type and "Accept-Ranges: bytes"; mkv, avi and m4v are refused (415)
//   - a part (Range): "a-b", "a-", "-n", an end past the file (cut at the end) → 206 with Content-Range and those bytes;
//     a start past the end → 416 with the file's size; several parts at once → the whole file (200). Pictures too
//   - the same folders as a picture: another session's scratch, a key file's place, a place outside the session's
//     folders and a junction into the data folder are refused (403)
//   - a video over the picture limit (25 MB) is sent; one over MAX_VIDEO_BYTES is refused (413) with the limit
//   - an autonomous agent's video (a partner/ folder of the session's scratch): kind "video", its own type when opened;
//     the WORKER LOG's list marks a video
export async function videoChecks({ check, request, rawGet, tmp, dataDir, sid }) {
  const J = JSON.stringify;
  const { MAX_VIDEO_BYTES, rangeOf } = await import('../../server/media.js');
  const { openKindOf, saveFile } = await import('../../server/crunch-server/files.js');
  const { listFiles } = await import('../../server/scratch-files.js');
  // 64 bytes: a webm's first four (its EBML mark), then 4, 5, 6 … so that every part can be compared
  const CLIP = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, ...Array.from({ length: 60 }, (_, i) => i + 4)]);
  const made = [];
  const dirs = [];
  const put = (file, bytes = CLIP) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    made.push(file);
    return file;
  };
  // an empty file grown to `size` (nothing written: the disk does not fill it)
  const grow = (file, size) => {
    put(file, Buffer.alloc(0));
    fs.truncateSync(file, size);
    return file;
  };
  const vid = (id, p, headers = {}) => rawGet(`/api/sessions/${id}/file?path=${encodeURIComponent(p)}`, headers);
  let wide = null;
  let link = null;
  try {
    // the parts a Range header asks for (in this process)
    const parts = ['bytes=2-9', 'bytes=60-', 'bytes=-5', 'bytes=0-1000', 'bytes=64-', 'bytes=5-2', 'bytes=-0', 'bytes=0-1,4-5', 'items=0-1', ''].map((h) => rangeOf(h, 64));
    check(J(parts) === J([{ start: 2, end: 9 }, { start: 60, end: 63 }, { start: 59, end: 63 }, { start: 0, end: 63 }, 'unsatisfiable', 'unsatisfiable', 'unsatisfiable', null, null, null]), `video: the parts a Range header asks for, cut at the file's end; past the end, backwards or nothing → unsatisfiable; several parts or another unit → the whole file (${J(parts)})`);

    // the three types, in the work folder
    put(path.join(tmp, 'clips', 'a.mp4'));
    put(path.join(tmp, 'clips', 'b.webm'));
    put(path.join(tmp, 'clips', 'c.MOV'));
    const [a, b, c] = await Promise.all([vid(sid, 'clips/a.mp4'), vid(sid, 'clips/b.webm'), vid(sid, 'clips/c.MOV')]);
    const typed = [a, b, c].map((r) => `${r.status} ${r.headers['content-type']} ${r.headers['accept-ranges']} ${r.bytes}`);
    check(J(typed) === J(['200 video/mp4 bytes 64', '200 video/webm bytes 64', '200 video/quicktime bytes 64']) && a.headers['x-content-type-options'] === 'nosniff', `video: mp4, webm and mov are sent whole with their own type and "Accept-Ranges: bytes" (${J(typed)})`);

    // a part of it (the player seeks): 206 with Content-Range and exactly those bytes
    const asks = [['bytes=2-9', 2, 9], ['bytes=60-', 60, 63], ['bytes=-5', 59, 63], ['bytes=0-1000', 0, 63]];
    const got = await Promise.all(asks.map(([h]) => vid(sid, 'clips/a.mp4', { Range: h })));
    const wrong = asks.filter(([, s, e], i) => {
      const r = got[i];
      return r.status !== 206 || r.headers['content-range'] !== `bytes ${s}-${e}/64` || Number(r.headers['content-length']) !== e - s + 1 || !r.body.equals(CLIP.subarray(s, e + 1));
    });
    check(!wrong.length, `video: a part of it is sent as asked (206, Content-Range, those bytes): ${wrong.map(([h], i) => `${h} → ${got[i].status} ${got[i].headers['content-range']}`).join(' · ') || 'ok'}`);
    const [past, several, pngPart] = await Promise.all([vid(sid, 'clips/a.mp4', { Range: 'bytes=64-' }), vid(sid, 'clips/a.mp4', { Range: 'bytes=0-1,4-5' }), (async () => {
      put(path.join(tmp, 'clips', 'still.png'), PNG1);
      return vid(sid, 'clips/still.png', { Range: 'bytes=0-7' });
    })()]);
    check(past.status === 416 && past.headers['content-range'] === 'bytes */64' && several.status === 200 && several.bytes === 64 && pngPart.status === 206 && pngPart.body.equals(PNG1.subarray(0, 8)), `video: a part past the end → 416 with the size; several parts → the whole file; a picture's part works too (got ${past.status} ${past.headers['content-range']}, ${several.status}, ${pngPart.status})`);

    // only the types the browser plays: mkv, avi and m4v are refused
    put(path.join(tmp, 'clips', 'x.mkv'));
    put(path.join(tmp, 'clips', 'x.avi'));
    put(path.join(tmp, 'clips', 'x.m4v'));
    const others = await Promise.all(['x.mkv', 'x.avi', 'x.m4v'].map((n) => vid(sid, `clips/${n}`)));
    check(others.every((r) => r.status === 415), `video: only mp4, webm and mov (mkv, avi, m4v → ${others.map((r) => r.status).join(', ')})`);

    // the same folders as a picture: a work folder that holds the data folder sees its own scratch only
    const made1 = await request('POST', '/api/sessions', { workspace: path.dirname(dataDir) });
    wide = made1.json && made1.json.id;
    check(!!wide, `video: a session on the folder that holds the data folder (${made1.status})`);
    if (!wide) return;
    const own = put(path.join(dataDir, 'scratch', wide, 'out', 'demo.webm'));
    const other = put(path.join(dataDir, 'scratch', sid, 'out', 'theirs.mp4'));
    const keyPlace = put(path.join(dataDir, 'browser-profiles', 'chrome', '1', 'clip.mp4'));
    const outside = put(path.join(os.tmpdir(), `crunch-media-outside-${process.pid}.mp4`));
    const [r1, r2, r3, r4] = await Promise.all([vid(wide, own), vid(wide, other), vid(wide, keyPlace), vid(sid, outside)]);
    check(r1.status === 200 && r2.status === 403 && r3.status === 403 && r4.status === 403, `video: the session's own scratch is shown; another session's scratch, a key file's place and a place outside the session's folders are refused (got ${r1.status}, ${r2.status}, ${r3.status}, ${r4.status})`);
    link = path.join(tmp, `peek-video-${process.pid}`);
    fs.symlinkSync(dataDir, link, 'junction');
    const r5 = await vid(sid, path.join(path.basename(link), 'browser-profiles', 'chrome', '1', 'clip.mp4'));
    check(r5.status === 403, `video: a junction into the data folder is judged where it leads (got ${r5.status})`);

    // its own size limit: over the picture's 25 MB is fine, over MAX_VIDEO_BYTES is refused with the limit
    grow(path.join(tmp, 'clips', 'long.mp4'), 30 * 1024 * 1024);
    grow(path.join(tmp, 'clips', 'huge.mp4'), MAX_VIDEO_BYTES + 1);
    const [long, huge] = await Promise.all([vid(sid, 'clips/long.mp4', { Range: 'bytes=0-0' }), vid(sid, 'clips/huge.mp4')]);
    let said = {};
    try {
      said = JSON.parse(huge.body.toString('utf8'));
    } catch {
      /* not JSON: the check below says so */
    }
    check(long.status === 206 && long.headers['content-range'] === `bytes 0-0/${30 * 1024 * 1024}`, `video: a 30 MB video (over the picture limit) is sent (got ${long.status} ${long.headers['content-range']})`);
    check(huge.status === 413 && said.maxBytes === MAX_VIDEO_BYTES && MAX_VIDEO_BYTES === 500 * 1024 * 1024, `video: one over ${MAX_VIDEO_BYTES / 1024 / 1024} MB is refused (413) and the answer gives the limit (got ${huge.status} ${J(said)})`);

    // an autonomous agent's video (CrunchServer: a partner/ folder of the session's scratch)
    const kinds = ['a.mp4', 'b.WEBM', 'c.mov', 'd.mkv'].map(openKindOf);
    const pdir = path.join(dataDir, 'scratch', sid, 'partner');
    const saved = saveFile(pdir, { name: '', mime: 'video/mp4', data: CLIP });
    made.push(saved.file);
    const opened = await rawGet(`/api/sessions/${sid}/partner-file?path=${encodeURIComponent(saved.file)}`);
    const shown = await vid(sid, saved.file, { Range: 'bytes=0-3' });
    check(J(kinds) === J(['video', 'video', 'video', '']) && saved.name === 'file.mp4' && saved.kind === 'video' && opened.status === 200 && opened.headers['content-type'] === 'video/mp4' && shown.status === 206, `video: an autonomous agent's video is kind "video" (a nameless one gets .mp4), opens as a video and shows in the LOG with its parts (${J({ kinds, name: saved.name, open: `${opened.status} ${opened.headers['content-type']}`, shown: shown.status })})`);

    // the WORKER LOG's list marks a video
    const listDir = path.join(tmp, 'clips');
    const listed = listFiles(listDir).files.filter((f) => /^(a\.mp4|still\.png|x\.mkv)$/.test(f.path)).sort((x, y) => x.path.localeCompare(y.path)).map((f) => `${f.path}:${f.image ? 'image' : f.video ? 'video' : '-'}`);
    check(J(listed) === J(['a.mp4:video', 'still.png:image', 'x.mkv:-']), `video: a scratch folder's list marks videos (${J(listed)})`);
    dirs.push(path.join(tmp, 'clips'), path.join(dataDir, 'scratch', wide, 'out'), path.join(dataDir, 'scratch', sid, 'out'), pdir);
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
    for (const d of dirs) {
      try {
        fs.rmdirSync(d); // only when empty
      } catch {
        /* not empty, or gone */
      }
    }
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
