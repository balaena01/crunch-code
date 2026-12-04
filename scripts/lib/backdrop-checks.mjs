// Checks for taking the background out of a drawn character picture (server/characters/pipeline.js maskOf,
// backdropIssues): pictures made here, where every pixel is known to be the character or the background. Called from
// scripts/server-test.js (in-process, no server). Each case says what must happen: the background comes out (most of
// it gone, the character kept), or the check marks the picture ("BG. WRONG …") so it is drawn again.
// No model is called.

const W = 192;
const H = 192;

// a character: a round body with a 2-pixel dark navy outline, a face, and an arm that closes a hole (background seen
// through it). cx, cy: its centre; r: its radius. fill(x, y) → its colour, or null outside it
function figure({ cx = W / 2, cy = H / 2, r = 56, outline = [20, 24, 60], body = [236, 196, 170], coat = [70, 110, 200], hole = true } = {}) {
  return (x, y) => {
    const d = Math.hypot(x - cx, y - cy);
    // the arm: a ring to the right of the body; inside it the background shows (a hole the growth cannot reach)
    if (hole) {
      const ax = cx + r + 14;
      const da = Math.hypot(x - ax, y - cy);
      if (da <= 20 && da >= 12) return da >= 18 || da <= 14 ? outline : coat;
    }
    if (d > r) return null;
    if (d > r - 2) return outline;
    if (y > cy + r * 0.2) return coat;
    if (Math.hypot(x - cx + 16, y - cy + 10) < 5 || Math.hypot(x - cx - 16, y - cy + 10) < 5) return outline; // eyes
    return body;
  };
}

// a picture: the background bg(x, y) with the character on top; JPEG-like noise of ±noise per channel. → { img, truth }
function picture(bg, fig, { noise = 0, seed = 7 } = {}) {
  const data = new Uint8Array(W * H * 4);
  const truth = new Uint8Array(W * H);
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const c = fig(x, y);
      truth[y * W + x] = c ? 1 : 0;
      const v = c || bg(x, y);
      for (let k = 0; k < 3; k++) data[(y * W + x) * 4 + k] = Math.max(0, Math.min(255, Math.round(v[k] + (noise ? rnd() * noise : 0))));
      data[(y * W + x) * 4 + 3] = 255;
    }
  }
  return { img: { width: W, height: H, data }, truth };
}

// the cases (name, picture, what must happen: 'out' = the background comes out; 'mark' = the picture is marked)
export function backdropCases() {
  const flat = (c) => () => c;
  const checker = (a, b, n = 16) => (x, y) => (((x / n) | 0) + ((y / n) | 0)) % 2 ? a : b;
  const grad = (a, b) => (x, y) => a.map((v, k) => v + ((b[k] - v) * y) / (H - 1));
  const busy = (x, y) => [((x * 37) ^ (y * 91)) & 255, ((x * 13) ^ (y * 57)) & 255, ((x * 71) ^ (y * 29)) & 255];
  const pale = [232, 234, 240];
  return [
    { name: 'flat white', ...picture(flat([250, 250, 250]), figure(), { noise: 3 }), want: 'out' },
    { name: 'flat magenta (the flat-background words), JPEG noise', ...picture(flat([252, 6, 248]), figure(), { noise: 6 }), want: 'out', hole: true },
    { name: 'flat green (the flat-background words)', ...picture(flat([4, 250, 8]), figure(), { noise: 4 }), want: 'out', hole: true },
    { name: 'gradient', ...picture(grad([200, 220, 255], [110, 130, 200]), figure(), { noise: 2 }), want: 'out' },
    { name: 'checkerboard (grey and white, 16 px)', ...picture(checker([204, 204, 204], [255, 255, 255]), figure(), { noise: 3 }), want: 'out' },
    { name: 'checkerboard (8 px), character at the bottom edge', ...picture(checker([190, 190, 190], [240, 240, 240], 8), figure({ cy: H - 30 }), { noise: 3 }), want: 'out' },
    { name: 'character touching the bottom edge', ...picture(flat([250, 250, 250]), figure({ cy: H - 30 }), { noise: 3 }), want: 'out' },
    { name: 'background close to the character\'s outer colour', ...picture(flat(pale), figure({ outline: [226, 228, 236], body: [238, 238, 244], coat: [228, 230, 238], hole: false }), { noise: 2 }), want: 'mark' },
    { name: 'busy background (a scene)', ...picture(busy, figure(), { noise: 0 }), want: 'mark' },
  ];
}

// what the mask did on one case: the share of the background taken out, of the character kept, of the hole taken out
export function scoreCase(c, mask) {
  let bg = 0;
  let bgOut = 0;
  let ch = 0;
  let chKept = 0;
  for (let i = 0; i < c.truth.length; i++) {
    if (c.truth[i]) {
      ch++;
      chKept += mask[i];
    } else {
      bg++;
      bgOut += 1 - mask[i];
    }
  }
  // the hole inside the arm (to the right of the body): its centre pixel
  const hx = Math.round(W / 2 + 56 + 14);
  const holeOut = !mask[(H / 2) * W + hx];
  return { bgOut: bgOut / bg, chKept: chKept / ch, holeOut };
}

export async function backdropUnitChecks({ check }) {
  const { maskOf, backdropIssues } = await import('../../server/characters/pipeline.js');
  const rows = [];
  for (const c of backdropCases()) {
    const mask = maskOf(c.img);
    const s = scoreCase(c, mask);
    const issues = backdropIssues(c.img, mask);
    const out = s.bgOut >= 0.97 && s.chKept >= 0.97 && (!c.hole || s.holeOut);
    const ok = c.want === 'out' ? out && !issues.length : issues.length > 0;
    rows.push({ name: c.name, want: c.want, ...s, issues: issues.map((l) => (l.match(/\(([^)]+)\)/) || [])[1]) });
    check(ok, `background: ${c.name} → ${c.want === 'out' ? 'comes out' : 'is marked'} (background out ${Math.round(s.bgOut * 100)}%, character kept ${Math.round(s.chKept * 100)}%${c.hole ? `, hole ${s.holeOut ? 'out' : 'left'}` : ''}; ${issues.map((l) => l.slice(0, 60)).join(' / ') || 'no mark'})`);
  }
  // a picture with real transparency keeps the old way (the alpha), and is not marked
  const { img, truth } = backdropCases()[0];
  const alpha = { width: img.width, height: img.height, data: Uint8Array.from(img.data) };
  for (let i = 0; i < truth.length; i++) if (!truth[i]) alpha.data[i * 4 + 3] = 0;
  const am = maskOf(alpha);
  const as = scoreCase({ truth }, am);
  check(as.bgOut === 1 && as.chKept === 1 && !backdropIssues(alpha, am).length, `background: a picture with real transparency keeps its alpha (out ${as.bgOut}, kept ${as.chKept})`);

  // the drawing words: a backend whose pictures have real transparency (Codex) is asked for it; the others (Grok
  // Build, Antigravity, Gemini CLI) for one flat colour, no checkerboard, nothing at the edges
  const { jobPrompt } = await import('../../server/characters/pipeline.js');
  const { BACKENDS } = await import('../../server/characters/backends.js');
  const sheet = { name: 'T', look: 'x', details: ['one'], refs: [] };
  const words = (asset, background) => jobPrompt({ asset, sheet, save: 'SAVE', background });
  const transparent = ['cutin-go', 'arena-idle', 'portrait'].every((a) => /completely transparent \(real alpha\)/.test(words(a, 'transparent')) && !/magenta/.test(words(a, 'transparent')));
  const flat = ['cutin-go', 'arena-idle', 'portrait'].every((a) => {
    const w = words(a, 'flat');
    return /pure magenta #FF00FF/.test(w) && /pure green #00FF00/.test(w) && /checkerboard/.test(w) && /touch/.test(w) && !/completely transparent/.test(w) && !/\{\{BACKGROUND\}\}/.test(w);
  });
  const by = Object.fromEntries(BACKENDS.map((b) => [b.id, b.background]));
  check(transparent && flat && JSON.stringify(by) === JSON.stringify({ codex: 'transparent', grok: 'flat', antigravity: 'flat', gemini: 'flat' }),
    `background: the drawing words ask Codex for transparency and the others for one flat colour (no checkerboard, nothing at the edges) (${JSON.stringify(by)})`);
  return rows;
}
