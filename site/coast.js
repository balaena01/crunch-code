// A coastal level drawn at sprite resolution. Resize with the stage and add an arc at each rainbow level.
(() => {
  'use strict';
  const canvas = document.querySelector('#coast');
  const ctx = canvas.getContext('2d', { alpha: false });
  const round = Math.round;
  const floor = Math.floor;
  const sin = Math.sin;

  const currentTier = () => Number(document.documentElement.dataset.tier);
  let tier = -1;

  // Reduce the harbour at its native pixel resolution. A fixed dither keeps
  // the water and the skyline still when the reader unlocks a new palette.
  const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const kujira = [0x070b17, 0x1e4185, 0x26d9ee, 0xf4f8ff];
  const twilight = [
    0x080919, 0x141830, 0x202655, 0x344583, 0x574a9c, 0x8a5bb9, 0xe687ac, 0xffcb9b,
    0xfff5d6, 0xffffff, 0x00bccc, 0x98eeff, 0x164e69, 0x6478ce, 0xff5474, 0xae92ec,
  ];
  function limitColors(w, h) {
    if (tier > 3) return;
    const frame = ctx.getImageData(0, 0, w, h);
    const pixels = frame.data;
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      const luma = (r * 54 + g * 183 + b * 19) / 256;
      if (tier === 0) {
        pixels[i] = pixels[i + 1] = pixels[i + 2] = luma * 1.07;
        continue;
      }
      const pos = i / 4;
      const noise = (bayer[(floor(pos / w) % 4) * 4 + pos % w % 4] - 7.5) / 16;
      let color;
      if (tier === 1) {
        const light = luma + noise * 38;
        color = kujira[light < 41 ? 0 : light < 116 ? 1 : light < 199 ? 2 : 3];
      } else if (tier === 2) {
        let best = Infinity;
        const offset = noise * 17;
        for (const rgb of twilight) {
          const error = (r + offset - (rgb >> 16)) ** 2 + (g + offset - ((rgb >> 8) & 255)) ** 2 + (b + offset - (rgb & 255)) ** 2;
          if (error < best) {
            best = error;
            color = rgb;
          }
        }
      } else {
        // 3-3-2 colour with blue stored relative to the red and green
        // channels. Preserve both the warm moon and the deep blue shadows.
        const red = round(r * 7 / 255 + noise * .35) * 255 / 7;
        const green = round(g * 7 / 255 + noise * .35) * 255 / 7;
        const delta = b - (r + g) / 2 + noise * 12;
        pixels[i] = red;
        pixels[i + 1] = green;
        pixels[i + 2] = (red + green) / 2 + (delta < -18 ? -55 : delta < 22 ? 0 : delta < 68 ? 48 : 90);
        continue;
      }
      pixels[i] = color >> 16;
      pixels[i + 1] = (color >> 8) & 255;
      pixels[i + 2] = color & 255;
    }
    ctx.putImageData(frame, 0, 0);
  }

  function paint() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    tier = currentTier();
    const H = width < 475 ? 150 : 188;
    const W = round(width * H / height);
    const X = round(W * .5);
    const ground = round(H * .90);
    const shore = round(H * .68);
    const moonY = round(H * .314);
    const radius = round(H * .196);
    canvas.width = W;
    canvas.height = H;
    let seed = 184;
    const rnd = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
    const n = (max) => floor(rnd() * max);
    function rect(x, y, w, h, c) {
      ctx.fillStyle = c;
      ctx.fillRect(floor(x), floor(y), round(w), round(h));
    }
    function disk(x, y, r, c, ratio = 1) {
      for (let i = -floor(r * ratio); i <= r * ratio; i++) {
        const dx = round(Math.sqrt(Math.max(0, r * r - (i / ratio) ** 2)));
        rect(x - dx, y + i, 1 + dx * 2, 1, c);
      }
    }
    function glow(x, y, r, c) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, c);
      g.addColorStop(1, 'transparent');
      rect(x - r, y - r, 2 * r, 2 * r, g);
    }
    function wash(y, h, stops) {
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      stops.forEach(([k, c]) => g.addColorStop(k, c));
      rect(0, y, W, h, g);
    }

    // Sky and star trails.
    wash(0, shore, [[0, '#080d26'], [.26, '#17295d'], [.5, '#474799'], [.72, '#9c63bd'], [.9, '#ff929c'], [1, '#ffcb87']]);
    glow(X, moonY, H * .64, '#ff905f7a');
    // Draw the reward behind the stars without changing the random scene.
    const arc = Math.max(0, tier - 4);
    if (arc) {
      const bands = ['#ff75a0', '#ffb455', '#ffeb86', '#89ff99', '#46eeff', '#7e98ff', '#be89ff'];
      const stripe = arc === 2 ? 3 : 2;
      const outer = round(H * .55);
      const center = round(H * .62);
      for (let dy = -outer; dy <= 0; dy++) {
        ctx.globalAlpha = (arc === 2 ? .86 : .48) * (1 - (dy / outer + 1) * .7);
        let edge = 0;
        for (let i = bands.length - 1; i >= 0; i--) {
          const r = outer - i * stripe;
          if (-dy > r) continue;
          const x = round(Math.sqrt(r * r - dy * dy)) + 1;
          if (!edge && -dy < r - stripe) edge = round(Math.sqrt((r - stripe) ** 2 - dy * dy));
          rect(X - x, center + dy, x - edge, 1, bands[i]);
          rect(X + edge, center + dy, x - edge, 1, bands[i]);
          edge = x;
        }
      }
      ctx.globalAlpha = 1;
    }
    for (let i = 0; i < W * .65; i++) {
      const x = n(W), y = n(shore * .86);
      const bright = n(12) === 0;
      if (bright) {
        glow(x, y, 6, '#2de4ff7a');
        rect(x - 1, y, 3, 1, '#b1edff');
        rect(x, y - 2, 1, 5, '#b1edff');
      }
      rect(x, y, 1, 1, bright ? '#fff' : ['#a4dbff', '#859be1', '#5a70ad', '#fff0c4'][n(4)]);
    }
    for (const [x0, y0, length] of [[-.345, .208, .152], [.208, .125, .073], [-.64, .41, .081]]) {
      const x = round(X + H * x0), y = round(H * y0);
      for (let dx = 0; dx < length * H; dx++) {
        ctx.globalAlpha = (1 - dx / (length * H)) ** 1.3;
        rect(x + dx, y - dx * .57, 1, 1, '#7fefff');
      }
      ctx.globalAlpha = 1;
      glow(x, y, 9, '#6cbfffb0');
      rect(x, y, 2, 1, '#fff');
    }

    // A stepped moon, with small craters and a brighter upper rim.
    glow(X, moonY, radius * 2, '#ffad95');
    disk(X, moonY, radius + 4, '#ffb39825');
    disk(X, moonY, radius + 1, '#fff7ce77');
    const moon = ctx.createLinearGradient(0, moonY - radius, 0, moonY + radius);
    moon.addColorStop(0, '#fffee1');
    moon.addColorStop(.6, '#ffdda3');
    moon.addColorStop(1, '#ff957e');
    disk(X, moonY, radius, moon);
    for (let i = 0; i < 76; i++) {
      const dx = n(radius * 2) - radius, dy = n(radius * 2) - radius;
      if (Math.hypot(dx, dy) > radius * .86 || dx * dy < 0) continue;
      disk(X + dx, moonY + dy, n(5) + 1, '#ffab791c', .65);
    }

    // Build each bank of clouds out of interlocking horizontal shelves.
    function clouds(x, y, span, high, colors) {
      const puffs = [];
      for (let i = 0; i < 33; i++) {
        const k = rnd();
        const h = high * (.14 + .86 * sin(k * Math.PI)) * (.16 + .84 * rnd());
        puffs.push({ x: x + (k - .5) * span, r: h, y: y - h * .42 });
      }
      for (let layer = 0; layer < colors.length; layer++) {
        for (const p of puffs) {
          const r = p.r;
          const lift = layer * (1 + r * .17);
          for (let j = 0; j < r; j++) {
            const line = round(p.y + lift - j);
            if (line > y) continue;
            const dw = round(Math.sqrt(r * r - j * j * .88) * 1.5);
            rect(p.x - dw, line, dw * 2 + n(3), 1, colors[layer]);
          }
          rect(p.x - r * 1.85, y - n(3), r * 3 + n(7), 1, colors[layer]);
        }
      }
    }
    const sunset = ['#ffceb1', '#ff97a1', '#d574ac'];
    const dusk = ['#ffa3ab', '#b067ae', '#754e9e', '#504789'];
    const night = ['#7f71c5', '#443f8a', '#2a326b', '#192451'];
    clouds(X - H * .46, H * .47, H * .66, H * .075, dusk);
    clouds(X + H * .46, H * .32, H * .49, H * .115, night);
    clouds(X + H * .31, H * .45, H * .52, H * .054, sunset);
    clouds(X - H * .29, H * .53, H * .68, H * .05, sunset);
    for (let i = 0; i < 96; i++) {
      const y = H * (.395 + rnd() * .25);
      rect(n(W), y, 3 + n(32), 1, n(2) ? '#ffafa674' : '#ffdfc665');
    }
    for (let i = 0; i < 3; i++) {
      let rough = 0;
      for (let x = 0; x < W; x++) {
        rough = rough * .923 + rnd() * 1.8 - .87;
        const crest = .08 * Math.abs(sin(x * .021 - i)) + .015 * sin(x * .065 + i * 6);
        const y = shore - H * (crest + .036 - i * .029) + rough;
        rect(x, y, 1, shore - floor(y), ['#9961a8', '#6e519d', '#4b4281'][i]);
      }
    }

    // Harbour. Every layer has a different density of windows.
    const lights = ['#ff929f', '#ffcb84', '#72e8ff', '#b692ff', '#75abff'];
    for (let row = 0; row < 3; row++) {
      const shade = ['#544583', '#353778', '#191e4e'][row];
      for (let x = 0; x < W;) {
        const w = n(6 + row * 2) + 3;
        const rise = Math.min(1, Math.abs(x - X) / H * 2);
        const h = 3 + round((.55 + .45 * rise) * n(11 + rise * 12) * (1.05 - row * .15));
        const y = shore - h + row;
        rect(x, y, w, h, shade);
        rect(x, y, w, 1, '#a588ce66');
        rect(x + 1, y - 2, w * .5, 2, shade);
        if (n(4) === 0) {
          rect(x + 1, y - 6, 1, 6, shade);
          rect(x + 1, y - 6, 1, 1, '#ff6d9d');
        }
        for (let a = x + 1; a < x + w - 1; a += 2) {
          for (let b = y + 2; b < shore; b += 3) {
            if (n(5) < 2) rect(a, b, 1, 1, lights[n(lights.length)]);
          }
        }
        x += w + n(3);
      }
    }
    // The radio tower is the far bank's brightest landmark.
    const tx = X - round(H * .38), th = round(H * .216);
    for (let i = 0; i < th; i++) {
      const t = i / th, y = shore - th + i, half = floor(t ** 3 * 8);
      const c = i % 6 < 2 ? '#ffcd91' : '#ff5878';
      rect(tx - half, y, 1, 1, c);
      rect(tx + half, y, 1, 1, c);
      rect(tx + sin(i * .7) * half, y, 1, 1, '#de5a81');
      if (i === floor(th * .38) || i === floor(th * .68)) {
        rect(tx - half - 2, y - 1, 2 * half + 5, 3, '#4a3665');
        rect(tx - half - 2, y, 2 * half + 5, 1, '#ffdd9a');
      }
    }
    glow(tx, shore - th, 7, '#ff546c');
    rect(tx, shore - th, 1, 1, '#fff');
    wash(shore, H - shore, [[0, '#524792'], [.24, '#273975'], [.8, '#0e1737'], [1, '#060a1a']]);
    for (let i = 0; i < W * 2.1; i++) {
      const x = n(W), y = n(H - shore);
      rect(x, shore + y, 1 + n(6 + y * .2), 1, n(2) ? '#969aff40' : '#1019385e');
    }
    for (let i = 0; i < W / 5; i++) {
      const x = n(W), c = lights[n(lights.length)];
      for (let y = 0; y < n(27); y += 1 + n(3)) rect(x + n(3), shore + y, 1 + n(4), 1, c + (y < 3 ? 'df' : '88'));
    }
    for (let i = 0; i < H * .86; i++) {
      const y = n(ground - shore), x = X + (rnd() - rnd()) * (radius + y);
      rect(x, shore + y, 1 + n(9), 1, ['#ffc8ab', '#ffa694', '#f881a4'][n(3)]);
    }

    // Utility poles, cables and a fence on the headland.
    const ink = '#0b102a';
    const right = Math.min(W - 10, X + round(H * .46));
    const top = round(H * .205);
    const next = right - round(.144 * H);
    const edge = X - round(.34 * H);
    function pole(x, y, s) {
      rect(x - 1, y, s, ground - y, ink);
      rect(x - 1, y, 1, ground - y, '#373053');
      for (const k of [3, 8, 16]) {
        const dx = s * 3;
        rect(x - dx, y + k, dx * 2, 2, ink);
        for (let a = -1; a <= 1; a += .5) rect(x + a * (dx - 1), y + k - 2, 1, 3, ink);
      }
      rect(x + s, y + 18, s, 9, ink);
    }
    const low = round(H * .47);
    pole(next, low, 2);
    pole(right, top, 4);
    for (const [offset, sag] of [[0, 9], [6, 6], [15, 14]]) {
      for (let x = next; x < W; x++) {
        const t = (x - next) / (right - next);
        const y = t > 1 ? top + (right - x) * .55 : low - (low - top) * t + sin(t * Math.PI) * sag;
        rect(x, y + offset + 2, 1, 2, ink);
      }
    }
    for (let x = X + 25; x < W; x += 22) {
      rect(x, ground - 17, 2, 20, ink);
      rect(x, ground - 17, 2, 1, '#806288');
      rect(x, ground - 14, 22, 2, ink);
      rect(x, ground - 7, 22, 1, ink);
    }

    for (let x = edge; x < W; x += 3) {
      const y = ground + Math.max(0, floor((edge + 15 - x) / 4) * 3);
      rect(x, y, 3, H - y, ink);
      rect(x, y, 3, 5 + n(11), '#161940');
      rect(x, y, 3, 4 + n(6), '#1f3871');
      rect(x, y, 3, 2 + n(4), '#14637b');
      rect(x, y, 3, 1 + n(2), '#2ab8ac');
      for (let i = 0; i < 4; i++) {
        const h = n(5);
        rect(x + n(3), y - h, 1, h + 1, n(3) ? '#217684' : '#47d6c6');
        rect(x + n(3), y + 5 + n(8), 1 + n(3), n(3), '#0f2651');
      }
    }
    // Tufts and flowers leave a gap for the running sprite.
    for (let i = 0; i < W * .54; i++) {
      const x = edge + 7 + n(W - edge);
      const high = Math.min(1, Math.abs(x - X) / H * 3);
      if (high < .3) continue;
      const y = ground - round((1 + n(13)) * high);
      rect(x, y, 1, ground - y, '#125568');
      rect(x - 1, y + 3, 2, 1, '#20a998');
      rect(x, y, 1, 2, '#5cf7bd');
      if (n(6) === 0) {
        rect(x - 1, y, 3, 2, n(2) ? '#ed718c' : '#ffab61');
        rect(x, y, 1, 1, '#fff6ba');
      }
    }
    wash(ground + 2, H - ground, [[0, '#08090a00'], [1, '#08090a']]);
    limitColors(W, H);
  }

  new ResizeObserver(paint).observe(canvas);
  new MutationObserver(() => {
    if (tier !== currentTier()) paint();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-tier'] });
})();
