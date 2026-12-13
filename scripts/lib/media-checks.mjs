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
import http from 'node:http';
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

    // text files for the LOG's file view (textChecks, below), with the same two sessions
    await textChecks({ check, rawGet, tmp, dataDir, sid, wide, made });
    // GameMaster's access to any session's scratch folder, and its security boundaries (gmMediaChecks, below)
    await gmMediaChecks({ check, tmp, dataDir, sid, wide, made });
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

// Text files for the LOG's file view (server/media.js resolveText, readText; the /api/sessions/:id/text route; web/js
// diffview.js showFile). Called from mediaChecks with its session on `tmp` (sid) and its session on the folder that
// holds the data folder (wide); every file made goes into `made` (removed by mediaChecks). No key file is written and
// no answer's text is printed: a refusal is checked by its status only
//   - a .md in the work folder and a .txt in the session's scratch: their text, name and place; a relative path
//   - refused (403): outside the session's folders, another session's scratch, a key file's place (browser-profiles/,
//     the data folder's config.json when there is one), the rest of the data folder, a junction into it, and names
//     that may hold a secret (secrets.json, credentials.yaml, client_secret.json, auth.json, a file under .ssh/)
//   - refused (415): no text extension (.env, .pem, .exe), a NUL byte, mostly not UTF-8. A UTF-16 file with its BOM is
//     read; a few bytes that are not UTF-8 show as U+FFFD (lossy)
//   - a large file: its first 512 KB, never a character cut in half, and how much was left out (cut)
//   - in this process: the links the page makes buttons (web/js/media.js textLinkOf, web/js/markdown.js) and Claude
//     Code's plan through the diff route (server/diffs.js toolDiff, kind 'text')
export async function textChecks({ check, rawGet, tmp, dataDir, sid, wide, made }) {
  const J = JSON.stringify;
  const { MAX_TEXT_BYTES } = await import('../../server/media.js');
  const put = (file, bytes) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    made.push(file);
    return file;
  };
  const get = async (id, p) => {
    const r = await rawGet(`/api/sessions/${id}/text?path=${encodeURIComponent(p)}`);
    let json = null;
    try {
      json = JSON.parse(r.body.toString('utf8'));
    } catch {
      /* not JSON: the checks say so */
    }
    return { status: r.status, json: json || {}, type: r.headers['content-type'] || '' };
  };

  // the work folder and the session's scratch
  const md = '# Plan\n\n- one\n- two\n';
  put(path.join(tmp, 'notes', 'x-post.md'), md);
  const own = put(path.join(dataDir, 'scratch', sid, 'out', 'readme.txt'), 'hello\r\nworld\r\n');
  const [a, b, a2] = await Promise.all([get(sid, path.join(tmp, 'notes', 'x-post.md')), get(sid, own), get(sid, 'notes/x-post.md')]);
  check(a.status === 200 && a.json.text === md && a.json.name === 'x-post.md' && a.json.shown === path.join('notes', 'x-post.md') && a.json.cut === 0 && a.json.lossy === false && /json/.test(a.type), `text: a .md in the work folder is sent as JSON with its text, name and place below the work folder (got ${a.status} ${J({ name: a.json.name, shown: a.json.shown, cut: a.json.cut })})`);
  check(b.status === 200 && b.json.text === 'hello\r\nworld\r\n' && a2.status === 200 && a2.json.text === md, `text: a .txt in the session's scratch and a path relative to the work folder are sent (got ${b.status}, ${a2.status})`);

  // places refused: outside, another session's scratch, a key file's place, the rest of the data folder
  const outside = put(path.join(os.tmpdir(), `crunch-text-outside-${process.pid}.md`), 'x');
  const theirs = put(path.join(dataDir, 'scratch', sid, 'theirs.md'), 'x');
  const keyPlace = put(path.join(dataDir, 'browser-profiles', 'chrome', '1', 'prefs.json'), '{}');
  const stray = put(path.join(dataDir, 'sessions', 'stray.md'), 'x');
  const mine = put(path.join(dataDir, 'scratch', wide, 'mine.md'), 'mine');
  const [c, d, e, f, g] = await Promise.all([get(sid, outside), get(wide, theirs), get(wide, keyPlace), get(wide, stray), get(wide, mine)]);
  check(c.status === 403 && d.status === 403 && e.status === 403 && f.status === 403 && g.status === 200 && g.json.text === 'mine', `text: outside the session's folders, another session's scratch, a key file's place and the rest of the data folder are refused; the wide session's own scratch is sent (got ${c.status}, ${d.status}, ${e.status}, ${f.status}, ${g.status})`);
  // the data folder's own config.json (the model providers' keys), when the test server made one: refused, never read here
  const config = path.join(dataDir, 'config.json');
  if (fs.existsSync(config)) {
    const k = await get(wide, config);
    check(k.status === 403 && !('text' in k.json), `text: the data folder's config.json (a key file) is refused (got ${k.status})`);
  }
  // a junction from the work folder into the data folder: judged where it leads
  const link = path.join(tmp, `peek-text-${process.pid}`);
  fs.symlinkSync(dataDir, link, 'junction');
  try {
    const h = await get(sid, path.join(path.basename(link), 'browser-profiles', 'chrome', '1', 'prefs.json'));
    check(h.status === 403, `text: a junction into the data folder is judged where it leads (got ${h.status})`);
  } finally {
    try {
      fs.unlinkSync(link); // the junction only, never what it leads to
    } catch {
      fs.rmdirSync(link);
    }
  }

  // names that may hold a secret, and files that are not text
  const secrets = ['secrets.json', 'credentials.yaml', 'client_secret.json', 'auth.json', path.join('.ssh', 'notes.md')].map((n) => put(path.join(tmp, 'keys', n), '{"k":"v"}'));
  const notText = ['.env', 'server.pem', 'tool.exe'].map((n) => put(path.join(tmp, 'keys', n), 'K=V'));
  const s1 = await Promise.all(secrets.map((p) => get(sid, p)));
  const s2 = await Promise.all(notText.map((p) => get(sid, p)));
  check(s1.every((r) => r.status === 403 && !('text' in r.json)), `text: names that may hold a secret are refused (secrets.json, credentials.yaml, client_secret.json, auth.json, .ssh/ → ${s1.map((r) => r.status).join(', ')})`);
  check(s2.every((r) => r.status === 415), `text: no text extension is refused (.env, .pem, .exe → ${s2.map((r) => r.status).join(', ')})`);

  // binary, UTF-16, not UTF-8
  put(path.join(tmp, 'notes', 'blob.txt'), Buffer.from([0x61, 0x62, 0x00, 0x63]));
  put(path.join(tmp, 'notes', 'wide.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('日本語 ok', 'utf16le')]));
  put(path.join(tmp, 'notes', 'sjis.txt'), Buffer.from(Array.from({ length: 200 }, (_, i) => (i % 2 ? 0x82 : 0xa0))));
  put(path.join(tmp, 'notes', 'one-bad.txt'), Buffer.concat([Buffer.from('fine text '.repeat(20)), Buffer.from([0xff]), Buffer.from(' end')]));
  const [n1, n2, n3, n4] = await Promise.all(['blob.txt', 'wide.txt', 'sjis.txt', 'one-bad.txt'].map((n) => get(sid, `notes/${n}`)));
  check(n1.status === 415 && n2.status === 200 && n2.json.text === '日本語 ok' && n3.status === 415 && n4.status === 200 && n4.json.lossy === true && n4.json.text.includes('\uFFFD'), `text: a NUL byte → 415; UTF-16 with its BOM is read; mostly not UTF-8 → 415; one byte that is not UTF-8 → U+FFFD (lossy) (got ${n1.status}, ${n2.status} ${J(n2.json.text)}, ${n3.status}, ${n4.status} ${n4.json.lossy})`);

  // a large file: the first 512 KB; a 3-byte character is never cut in half
  const big = Buffer.from('あ'.repeat(200000)); // 600,000 bytes
  put(path.join(tmp, 'notes', 'big.log'), big);
  const L = await get(sid, 'notes/big.log');
  const keptBytes = L.json.text ? Buffer.byteLength(L.json.text) : 0;
  check(L.status === 200 && keptBytes <= MAX_TEXT_BYTES && keptBytes > MAX_TEXT_BYTES - 3 && !L.json.text.includes('\uFFFD') && L.json.cut === big.length - keptBytes && L.json.size === big.length && MAX_TEXT_BYTES === 512 * 1024, `text: a large file sends its first ${MAX_TEXT_BYTES / 1024} KB, no character cut in half, and says how much was left out (got ${L.status}, ${keptBytes} bytes, cut ${L.json.cut})`);

  // in this process: the links the page makes buttons, and Claude Code's plan
  const { textLinkOf } = await import('../../web/js/media.js');
  const { renderMarkdown } = await import('../../web/js/markdown.js');
  const links = ['file:///C:/a/x-post.md#L10-L20', 'src/a.js#L5', 'C:\\a\\b.json', 'https://example.com/a.md', 'javascript:alert(1)//.md', 'data:text/plain,a.md', '//host/a.md', 'file://otherhost/a.md', 'a.png', '.env'].map((x) => textLinkOf(x));
  check(J(links) === J([{ path: 'C:/a/x-post.md', from: 10, to: 20 }, { path: 'src/a.js', from: 5, to: 5 }, { path: 'C:\\a\\b.json', from: 0, to: 0 }, null, null, null, null, null, null, null]), `text: the page's links to text files (file:///, a path, #L10-L20); never a web URL, javascript:, data:, another computer, a picture or .env (${J(links)})`);
  const html = renderMarkdown('[x-post.md](file:///C:/a/x-post.md#L2-L4) [js](javascript:alert(1)) [w](https://example.com/a.md)');
  check(/<button type="button" class="md-file" data-path="C:\/a\/x-post\.md" data-from="2" data-to="4"/.test(html) && !/javascript:/.test(html.replace(/\[js\]\(javascript:alert\(1\)\)/, '')) && (html.match(/md-file"/g) || []).length === 1 && /class="md-link"[^>]*href="https:\/\/example\.com\/a\.md"/.test(html), `text: a reply's link to a text file is a button with its path and lines; javascript: stays text; a web link stays a web link (${html.replace(/<svg[\s\S]*?<\/svg>/g, '').slice(0, 300)})`);
  const { toolDiff } = await import('../../server/diffs.js');
  const plan = toolDiff([{ type: 'tool.call', id: 'p1', name: 'ExitPlanMode', args: J({ plan: '## Steps\n1. a' }) }], 'p1');
  check(plan && plan.kind === 'text' && plan.text === '## Steps\n1. a' && plan.file === 'plan.md', `text: Claude Code's plan (ExitPlanMode) comes through the diff route as text (${J(plan)})`);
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

// GameMaster's LOG (server/routes/sessions.js sessionRoute, server/media.js): the server's current GameMaster may show
// text, images and videos from any session's scratch folder (<dataDir>/scratch/<id>/...), while normal sessions stay
// limited to their own scratch folder. Runs sessionRoute over a local loopback HTTP server so it does not create a
// GameMaster record on the shared test server (gmServerChecks expects none at first) and never imports server/index.js.
export async function gmMediaChecks({ check, tmp, dataDir, sid, wide, made }) {
  const { sessionRoute } = await import('../../server/routes/sessions.js');
  const gmId = 'a1b2c3d4e5f6';
  const gmWideId = 'f6e5d4c3b2a1';
  const staleId = '123abc456def';
  const gmDir = path.join(dataDir, 'gamemaster');
  const hadGmDir = fs.existsSync(gmDir);
  if (!hadGmDir) fs.mkdirSync(gmDir, { recursive: true });
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-gm-media-out-'));
  const projectLink = path.join(tmp, `replaced-project-${process.pid}`);
  const links = [];
  const put = (file, bytes = PNG1) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    made.push(file);
    return file;
  };
  const sessions = new Map([
    [gmId, { id: gmId, kind: 'gm', workspace: gmDir }],
    [gmWideId, { id: gmWideId, kind: 'gm', workspace: gmDir }],
    [staleId, { id: staleId, kind: 'gm', workspace: gmDir }],
    [sid, { id: sid, seq: 185, workspace: tmp }],
    [wide, { id: wide, workspace: path.dirname(dataDir) }],
  ]);
  const sendJson = (res, status, body) => {
    const buf = Buffer.from(JSON.stringify(body));
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': buf.length });
    res.end(buf);
  };
  const srv = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const id = (url.pathname.match(/^\/api\/sessions\/([a-f0-9]{6,32})\//) || [])[1];
      const settings = { workspaces: id === gmWideId ? [path.dirname(dataDir), path.join(dataDir, 'sessions')] : [tmp, projectLink] };
      const gm = {
        session: sessions.get(id === gmWideId ? gmWideId : gmId),
        mediaRoots: () => [...settings.workspaces, outsideDir],
      };
      await sessionRoute(req, res, url, url.pathname, req.method, { store: { sessions, get: (k) => sessions.get(k) }, settings, gm, studio: { root: null }, sendJson });
    } catch (err) {
      if (!res.headersSent) sendJson(res, err.status || 500, { error: err.message });
    }
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const fetchFile = (id, p, method = 'GET', route = 'file', headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, headers, path: `/api/sessions/${id}/${route}?path=${encodeURIComponent(p)}&gm=1&kind=gm` }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
      req.end();
    });
  try {
    const otherShot = put(path.join(dataDir, 'scratch', sid, 'out', 'gm-preview.png'));
    const otherJpg = put(path.join(dataDir, 'scratch', wide, 'nested', 'shot.jpg'));
    const gmOwn = put(path.join(dataDir, 'scratch', gmId, 'own.png'));
    const outsidePic = put(path.join(outsideDir, 'outside.png'));
    const keyPlace = path.join(dataDir, 'browser-profiles', 'chrome', '1', 'icon.png');
    const elsewhere = put(path.join(dataDir, 'sessions', 'stray.png'));

    // 1. GameMaster can read media from any session's scratch folder (GET and HEAD)
    const [g1, g2, gHead] = await Promise.all([fetchFile(gmId, otherShot), fetchFile(gmId, otherJpg), fetchFile(gmId, otherShot, 'HEAD')]);
    check(g1.status === 200 && g1.headers['content-type'] === 'image/png' && g1.body.equals(PNG1) && g2.status === 200 && g2.headers['content-type'] === 'image/jpeg' && gHead.status === 200 && gHead.body.length === 0,
      `GM media: another session's scratch images are served (200) for GET and HEAD (got ${g1.status} ${g1.headers['content-type']}, ${g2.status} ${g2.headers['content-type']}, HEAD ${gHead.status})`);

    // 2. Normal sessions stay isolated to their own scratch folder
    const [n1, n2, n3] = await Promise.all([fetchFile(sid, otherJpg), fetchFile(sid, gmOwn), fetchFile(wide, otherShot)]);
    check(n1.status === 403 && n2.status === 403 && n3.status === 403,
      `GM media: normal sessions are still refused another session's or GM's scratch (got ${n1.status}, ${n2.status}, ${n3.status})`);

    // 3. GameMaster cannot escape <dataDir>/scratch via ".." traversal
    const travData = path.join(dataDir, 'scratch', sid, '..', '..', 'sessions', 'stray.png');
    const travKey = path.join(dataDir, 'scratch', sid, '..', '..', 'browser-profiles', 'chrome', '1', 'icon.png');
    const travOut = path.join(dataDir, 'scratch', sid, '..', '..', '..', path.basename(outsideDir), 'outside.png');
    const travCfg = path.join(dataDir, 'scratch', sid, '..', '..', 'config.json');
    const [t1, t2, t3, t4] = await Promise.all([fetchFile(gmId, travData), fetchFile(gmId, travKey), fetchFile(gmId, travOut), fetchFile(gmId, travCfg)]);
    check(t1.status === 403 && t2.status === 403 && t3.status === 403 && t4.status === 415,
      `GM media: ".." traversal out of scratch is refused (sessions ${t1.status}, browser-profiles ${t2.status}, outside ${t3.status}, config.json ${t4.status})`);

    // 4. GameMaster cannot escape <dataDir>/scratch via symlinks or junctions (realpath check)
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
    const escData = path.join(dataDir, 'scratch', sid, `esc-data-${process.pid}`);
    const escOut = path.join(dataDir, 'scratch', sid, `esc-out-${process.pid}`);
    fs.symlinkSync(dataDir, escData, dirLinkType);
    links.push(escData);
    fs.symlinkSync(outsideDir, escOut, dirLinkType);
    links.push(escOut);
    const [s1, s2, s3, s4] = await Promise.all([
      fetchFile(gmId, path.join(escData, 'sessions', 'stray.png')),
      fetchFile(gmId, path.join(escData, 'browser-profiles', 'chrome', '1', 'icon.png')),
      fetchFile(gmId, path.join(escData, 'config.json')),
      fetchFile(gmId, path.join(escOut, 'outside.png')),
    ]);
    check(s1.status === 403 && s2.status === 403 && s3.status === 415 && s4.status === 403,
      `GM media: symlinks/junctions out of scratch are refused by realpath (sessions ${s1.status}, browser-profiles ${s2.status}, config.json ${s3.status}, outside ${s4.status})`);
    const fileLinkOut = path.join(dataDir, 'scratch', sid, `esc-file-${process.pid}.png`);
    let madeFileLink = false;
    try {
      fs.symlinkSync(outsidePic, fileLinkOut, 'file');
      links.push(fileLinkOut);
      madeFileLink = true;
    } catch {
      /* file symlinks may need elevated rights on Windows; junctions above cover realpath escape */
    }
    if (madeFileLink) {
      const sf = await fetchFile(gmId, fileLinkOut);
      check(sf.status === 403, `GM media: a file symlink out of scratch is refused (got ${sf.status})`);
    }

    // 5. Key files and files outside scratch in <dataDir> are refused, even when a GM user folder holds <dataDir>
    const [k1, k2, k3, k4, k5] = await Promise.all([
      fetchFile(gmId, path.join(dataDir, 'config.json')),
      fetchFile(gmId, path.join(dataDir, 'signin.json')),
      fetchFile(gmId, path.join(dataDir, 'page-pass.json')),
      fetchFile(gmId, keyPlace),
      fetchFile(gmId, elsewhere),
    ]);
    check(k1.status === 415 && k2.status === 415 && k3.status === 415 && k4.status === 403 && k5.status === 403,
      `GM media: key files and files outside scratch in dataDir are refused (config ${k1.status}, signin ${k2.status}, page-pass ${k3.status}, browser-profiles ${k4.status}, sessions ${k5.status})`);
    const [w1, w2, w3, w4] = await Promise.all([
      fetchFile(gmWideId, otherShot),
      fetchFile(gmWideId, elsewhere),
      fetchFile(gmWideId, keyPlace),
      fetchFile(gmWideId, path.join(dataDir, 'config.json')),
    ]);
    check(w1.status === 200 && w2.status === 403 && w3.status === 403 && w4.status === 415,
      `GM media: a wide GM user folder still allows other scratch (200) and refuses the rest of dataDir and key files (got ${w1.status}, ${w2.status}, ${w3.status}, ${w4.status})`);

    // 6. Existing extension/MIME limits stay enforced for GM inside another session's scratch
    const badSvg = put(path.join(dataDir, 'scratch', sid, 'out', 'bad.svg'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    const badTxt = put(path.join(dataDir, 'scratch', sid, 'out', 'bad.txt'), Buffer.from('not media'));
    const [e1, e2] = await Promise.all([fetchFile(gmId, badSvg), fetchFile(gmId, badTxt)]);
    check(e1.status === 415 && e2.status === 415,
      `GM media: non-media and SVG files in another session's scratch are refused (got ${e1.status}, ${e2.status})`);

    const text = (id, p) => fetchFile(id, p, 'GET', 'text');
    const other = path.join(dataDir, 'scratch', sid);
    const md = put(path.join(other, 'out', 'design v2.md'), '# Design');
    const html = put(path.join(other, 'out', 'design.HTML'), '<h1>Design</h1>');
    const htm = put(path.join(tmp, 'report.htm'), '<p>Report</p>');
    const otherVideo = put(path.join(other, 'out', 'demo.mp4'), 'demo');
    const [a, b, c, d, e, f] = await Promise.all([text(gmId, md), text(gmId, html), text(gmId, htm), fetchFile(gmId, html), fetchFile(gmId, otherVideo), text(sid, md)]);
    check(a.status === 200 && JSON.parse(a.body).text === '# Design' && JSON.parse(a.body).shown === '#185 · scratch/out/design v2.md' && f.status === 200,
      'GM text: another session’s Markdown opens for GM and its owner with a short session label');
    check([b, c].every((r) => r.status === 200 && /application\/json/.test(r.headers['content-type']) && r.headers['x-content-type-options'] === 'nosniff' && /sandbox/.test(r.headers['content-security-policy'])) && d.status === 415,
      'GM text: scratch and registered project HTML is only JSON with nosniff and sandbox, never served as media');
    check(e.status === 200 && e.headers['content-type'] === 'video/mp4', 'GM media: another session’s video opens');
    const range = await fetchFile(gmId, otherVideo, 'GET', 'file', { Range: 'bytes=1-2' });
    check(range.status === 206 && range.headers['content-range'] === 'bytes 1-2/4' && range.body.toString() === 'em',
      'GM media: a partial video read returns just the requested bytes');
    const denied = await Promise.all([text(wide, md), text(staleId, md), fetchFile(staleId, otherShot), text(staleId, htm), text(wide, html)]);
    check(denied.every((r) => r.status === 403), 'GM LOG: query flags, a stale GM record and a wide work folder grant no extra access');
    const missing = await text(gmId, path.join(other, 'removed.md'));
    check(missing.status === 404 && JSON.parse(missing.body).code === 'scratchMissing', 'GM text: a missing temporary file can be distinguished from a refusal');
    const stray = put(path.join(dataDir, 'sessions', 'extra.md'), 'private');
    const outside = put(path.join(outsideDir, 'outside.md'), 'outside');
    check((await text(gmId, outside)).status === 403 && (await fetchFile(gmId, outsidePic)).status === 403,
      'GM LOG: a default folder that is no longer registered grants no project access');
    fs.symlinkSync(outsideDir, projectLink, dirLinkType);
    links.push(projectLink);
    const redirected = await Promise.all([text(gmId, path.join(projectLink, 'outside.md')), fetchFile(gmId, path.join(projectLink, 'outside.png'))]);
    check(redirected.every((r) => r.status === 403), 'GM LOG: replacing a registered project with a junction does not expose its target');
    const internal = put(path.join(dataDir, 'scratch', '_test-browsers', 'stray.png'));
    const orphan = put(path.join(dataDir, 'scratch', 'abcdef123456', 'orphan.md'), 'x');
    const blocked = await Promise.all([
      text(gmWideId, stray), text(gmId, outside), text(gmId, path.join(escOut, 'outside.md')),
      text(gmId, path.join(escData, 'sessions', 'extra.md')), text(gmId, other + '/../../sessions/extra.md'),
      fetchFile(gmId, internal), text(gmWideId, orphan), text(gmId, put(path.join(other, 'credentials.json'), '{}')),
      text(gmId, put(path.join(other, '.ssh', 'x.md'), 'x')), fetchFile(gmId, put(path.join(other, '.ssh', 'x.png'))),
    ]);
    check(blocked.every((r) => [403, 404].includes(r.status) && !('text' in JSON.parse(r.body))),
      `GM LOG: refuse internal folders, unknown sessions, secrets and escapes, including links (${blocked.map((r) => r.status).join(', ')})`);
    const hard = path.join(other, 'linked.md');
    fs.linkSync(outside, hard);
    made.push(hard);
    check((await text(gmId, hard)).status === 403, 'GM text: a hard link cannot make an outside file a scratch artifact');
    const disguised = put(path.join(other, 'out', 'report.json'), JSON.stringify({ password: 'placeholder' }));
    const filtered = JSON.parse((await text(gmId, disguised)).body);
    check(filtered.redacted && !filtered.text.includes('placeholder'), 'GM text: sensitive values are hidden before display or copy');
    const swap = put(path.join(other, 'out', 'swap.md'), 'original');
    const { resolveText, readText } = await import('../../server/media.js');
    const hit = resolveText(swap, { base: other, roots: [other] });
    const saved = swap + '.old';
    fs.renameSync(swap, saved);
    made.push(saved);
    fs.writeFileSync(swap, 'replacement');
    check(!hit.status && readText(hit).status === 404, 'LOG: a file replaced after resolution cannot be read through the old result');
    const rootLink = path.join(dataDir, 'scratch', staleId);
    fs.symlinkSync(outsideDir, rootLink, dirLinkType);
    links.push(rootLink);
    check((await text(gmId, path.join(rootLink, 'outside.md'))).status === 403, 'GM text: even the scratch root of a known session cannot be redirected');
    const attachment = put(path.join(other, 'partner', 'note.htm'), '<p>Partner</p>');
    const direct = await fetchFile(sid, attachment, 'GET', 'partner-file');
    check(direct.status === 200 && /^text\/plain/.test(direct.headers['content-type']) && /sandbox/.test(direct.headers['content-security-policy']) &&
      (await fetchFile(gmId, attachment, 'GET', 'partner-file')).status === 403, 'Partner file: direct HTML stays inert and the route stays private to its owner');
    const { textLinkOf, fileUrlPath, imagesInArgs, imagesInMarkdown } = await import('../../web/js/media.js');
    const { renderMarkdown } = await import('../../web/js/markdown.js');
    check(textLinkOf('file:///C:/notes/a%20b.HTML#L2')?.from === 2 && /class="md-file"/.test(renderMarkdown('[Report](page.htm)')) &&
      !textLinkOf('file:////host/a.htm') && !textLinkOf('file:///%5Chost/a.htm'), 'LOG: both HTML extensions, escaped spaces and line links work, network file URLs do not');
    const mediaUrl = 'file:///C:/notes/a%20b.png';
    const local = renderMarkdown('file:///C:/notes/まとめ.htmlを表示。 ![Card](./photo(2).png)');
    check(local.includes('data-path="C:/notes/まとめ.html"') && local.includes('data-path="./photo(2).png"') &&
      imagesInMarkdown('![Card](./photo(2).png)')[0]?.src === './photo(2).png', 'LOG: Japanese filenames and parentheses in image links work in replies and thumbnails');
    const linksHtml = renderMarkdown(`[Card](${mediaUrl}) ![Clip](./demo.mp4) [Web](https://example.com/test.html)`);
    check((linksHtml.match(/class="md-file"/g) || []).length === 2 && /class="md-link"/.test(linksHtml) && !/href="file:/.test(linksHtml) &&
      imagesInArgs({ file_path: mediaUrl })[0] === 'C:/notes/a b.png' && imagesInMarkdown(`![Card](${mediaUrl})`)[0]?.src === 'C:/notes/a b.png' &&
      !fileUrlPath('file:////host/share/a.png'), 'LOG: local image and video links use the viewer, web links stay separate and tool paths decode once');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    for (const ln of links) {
      try {
        fs.unlinkSync(ln);
      } catch {
        try {
          fs.rmdirSync(ln);
        } catch {
          /* gone */
        }
      }
    }
    fs.rmSync(outsideDir, { recursive: true, force: true });
    try {
      fs.rmSync(path.join(dataDir, 'scratch', gmId), { recursive: true, force: true });
    } catch {
      /* gone */
    }
    if (!hadGmDir) {
      try {
        fs.rmdirSync(gmDir);
      } catch {
        /* not empty, or gone */
      }
    }
  }
}
