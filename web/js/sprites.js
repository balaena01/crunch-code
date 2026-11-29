// A character's arena sprite sheet (web/assets/characters/<id>/arena.png + character.json, made by
// scripts/character.mjs): one row per animation, one square cell per frame, the feet on one line.
//   const s = await Sprite.load('kujira');           // null when the character has no sheet yet
//   Sprite.load(id, { fresh: true })                 // skip the browser cache (the pictures were redrawn)
//   s.draw(g, 'attack', secondsSinceItStarted, x, feetY, heightInPx, alpha)
// Looping animations repeat, "hold" ones stop on their last frame, the rest return false once they are over.
export class Sprite {
  static async load(id, { fresh = false } = {}) {
    try {
      const base = `/assets/characters/${encodeURIComponent(id)}/`;
      const bust = fresh ? `?v=${Date.now()}` : '';
      const r = await fetch(`${base}character.json${bust}`, fresh ? { cache: 'no-store' } : undefined);
      if (!r.ok) return null;
      const m = await r.json();
      if (!m.arena) return null;
      const img = new Image();
      img.src = base + m.arena.file + bust;
      await img.decode();
      return new Sprite(m, img);
    } catch {
      return null;
    }
  }

  constructor(manifest, img) {
    this.m = manifest.arena;
    this.img = img;
    this.rows = new Map(this.m.rows.map((row, i) => [row.name, { ...row, index: i }]));
    // how tall the character stands in its cell (the idle pose), so a sprite can be drawn at a given height
    this.figure = this.m.figure || Math.round(this.m.cell * 0.82);
  }

  has(anim) {
    const r = this.rows.get(anim);
    return !!(r && r.frames);
  }

  draw(g, anim, since, x, feetY, height, alpha = 1) {
    const row = this.rows.get(anim);
    if (!row || !row.frames) return false;
    let i = Math.floor(Math.max(0, since) * row.fps);
    if (row.loop) i %= row.frames;
    else if (i >= row.frames) {
      if (!row.hold) return false;
      i = row.frames - 1;
    }
    const { cell, feet } = this.m;
    const k = height / this.figure;
    const smooth = g.imageSmoothingEnabled;
    g.imageSmoothingEnabled = false;
    const a = g.globalAlpha;
    g.globalAlpha = a * alpha;
    g.drawImage(this.img, i * cell, row.index * cell, cell, cell, Math.round(x - (cell / 2) * k), Math.round(feetY - feet * k), Math.round(cell * k), Math.round(cell * k));
    g.globalAlpha = a;
    g.imageSmoothingEnabled = smooth;
    return true;
  }
}
