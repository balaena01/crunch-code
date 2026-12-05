// Checks for the LOG's pictures (server/media.js, the /api/sessions/:id/file route): what a reply may show and what the
// server refuses. Called from scripts/server-test.js with its test server, its data folder and a session whose work
// folder is `tmp`. Every file and session it makes is removed at the end.
//   - the session's own scratch folder: shown (a picture the AI made there and names in its reply)
//   - a work folder that holds the data folder (here the system temp folder): its own files show, the data folder's
//     do not, except through this session's scratch and tool-images; another session's scratch, a key file's place
//     (browser-profiles/) and the rest of the data folder are refused
//   - a junction into the data folder: judged where it leads
//   - only image files (no SVG, TIFF, EXE); a picture over 25 MB is refused
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
