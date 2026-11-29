// Character faces and who plays whom, shared by GUILD (CHARACTERS, HEROES) and PARTY SELECT.
//   faceCanvas(character, 'gd-face-sm')   the first cell of its portrait sheet, on a pixel canvas
//   castFor(cast, mascot, 'codex/gpt-5')  the character a hero is drawn as: the model's, else its
//                                         provider's, else the mascot (settings.cast / settings.mascot)
// A character here is a summary from GET /api/characters ({ id, name, portrait, portraitCell, … }).
const images = new Map(); // portrait sheet url (with ?v=<file time>) → Image: each sheet loads once

export function faceCanvas(c, cls = '') {
  const cell = (c && c.portraitCell) || 32;
  const cv = document.createElement('canvas');
  if (cls) cv.className = cls;
  cv.width = cv.height = cell;
  if (c && c.portrait) {
    let img = images.get(c.portrait);
    if (!img) {
      img = new Image();
      img.src = c.portrait;
      images.set(c.portrait, img);
    }
    const paint = () => cv.getContext('2d').drawImage(img, 0, 0, cell, cell, 0, 0, cell, cell);
    if (img.complete && img.naturalWidth) paint();
    else img.addEventListener('load', paint, { once: true });
  }
  return cv;
}

export function castFor(cast, mascot, ref) {
  const by = cast || {};
  const provider = String(ref || '').split('/')[0];
  return (ref && by[ref]) || (provider && by[provider]) || mascot || 'kujira';
}
