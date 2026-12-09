// Cut-ins: Yaseki Kujira's bust slides across the screen on a slanted band at the big moments
// (a RAID starts, a RAID is cleared or lost, a level up, the combo reaching its peak), the way fighting
// games cut in a portrait. The art comes from web/assets/characters/<id>/ (scripts/character.mjs makes it)
// and is drawn in the screen's colour stage, like everything else. No art yet → nothing is shown.
import { shadeImage } from './stage.js';
import { lookStage } from './look.js';

export class CutIn {
  constructor(root, { sfx = null, character = 'kujira', reduceMotion = false } = {}) {
    this.root = root;
    this.sfx = sfx;
    this.reduce = reduceMotion;
    this.enabled = true;
    this.images = {};
    this.lastAt = -Infinity;
    this.face = root ? root.querySelector('.ci-face') : null;
    this.text = root ? root.querySelector('.ci-text') : null;
    if (!root) return;
    this.load(character);
    root.addEventListener('animationend', (e) => {
      if (e.target === this.face) root.classList.remove('show');
    });
  }

  // the mascot's cut-ins (a character without them shows none)
  load(character, { fresh = false } = {}) {
    const images = fresh ? { ...this.images } : {};
    this.images = images;
    const base = `/assets/characters/${encodeURIComponent(character)}/`;
    const bust = fresh ? `?v=${Date.now()}` : '';
    fetch(`${base}character.json${bust}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => {
        if (!m || !m.cutins) return;
        for (const [kind, file] of Object.entries(m.cutins)) {
          const img = new Image();
          img.onload = () => (images[kind] = img);
          img.src = base + file + bust;
        }
      })
      .catch(() => {});
  }

  // kind: go · win · peak · oops; stage: a colour stage (drawn as it looks: look.js); text: a few words on the band
  show(kind, { stage = 0, text = '' } = {}) {
    if (!this.enabled) return false;
    stage = lookStage(stage);
    const img = this.images[kind];
    if (!img || !this.root) return false;
    const now = performance.now();
    if (now - this.lastAt < 2600) return false; // one at a time: a second big moment right after waits its turn out
    this.lastAt = now;
    const cv = this.face;
    cv.width = img.naturalWidth;
    cv.height = img.naturalHeight;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.clearRect(0, 0, cv.width, cv.height);
    g.drawImage(img, 0, 0);
    const data = g.getImageData(0, 0, cv.width, cv.height);
    g.putImageData(shadeImage(data, stage, now / 1000), 0, 0);
    this.text.textContent = text;
    this.root.classList.remove('show');
    void this.root.offsetWidth;
    this.root.classList.add('show');
    if (this.sfx) {
      this.sfx.kyuin({ vol: 0.06, high: 1.3 });
      this.sfx.impact({ t: 0.12, power: 0.5 });
    }
    return true;
  }
}
