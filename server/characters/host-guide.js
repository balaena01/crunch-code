// The atlas fits the whole silhouette uniformly, including a reaching arm.
export const hostBox = { top: 32, width: 488, height: 960 };
export const hostScale = (width, height) => Math.min(hostBox.width / width, hostBox.height / height);

// Measurements from web/assets/ultimate/kujira.webp, in viewer order.
// Width includes the entire pose. Head width includes the hair. The visible
// face ends at rows 206/227/206. The covered chin is estimated just below it.
const reference = {
  'host-idle': { top: 5, sole: 1018, width: 361, headWidth: 282, eyes: [177, 175], chin: 222, shoulders: 259, legs: 630 },
  'host-take': { top: 8, sole: 1018, width: 515, headWidth: 296, eyes: [209, 193], chin: 242, shoulders: 264, legs: 630 },
  'host-give': { top: 5, sole: 1018, width: 309, headWidth: 285, eyes: [177, 176], chin: 222, shoulders: 257, legs: 630 },
};

// Also accepts measured landmarks from a new drawing. All rows are inclusive.
export function atlasLandmarks({ top, sole, width, headWidth, eyes, chin, shoulders, legs }) {
  const scale = hostScale(width, sole - top + 1);
  const row = y => Math.round(hostBox.top + (y - top) * scale);
  return { eyes: eyes.map(row), chin: row(chin), headWidth: Math.round(headWidth * scale),
    shoulders: row(shoulders), legs: row(legs), sole: row(sole) };
}

// Work backwards from the fitted pose to a 512 x 1024 cell with 5% margins.
// Give the image tool coordinates in its output space, before atlas fitting.
export function guidePose(key) {
  const top = 52, sole = 971, width = 460;
  const scale = hostScale(width, sole - top + 1);
  const fit = atlasLandmarks(reference[key]);
  const row = y => Math.round(top + (y - hostBox.top) / scale);
  return { top, sole, width, eyes: fit.eyes.map(row), chin: row(fit.chin),
    headWidth: Math.round(fit.headWidth / scale), shoulders: row(fit.shoulders), legs: row(fit.legs) };
}
