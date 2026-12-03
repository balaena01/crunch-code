// How the colour stage looks (OPTIONS → VISUAL). The stage itself does not change: the battle (heat.js), the COMBO
// box's COLOR words ("RAINBOW MAX +2"), the score and the sounds stay as they are. Only what the screen shows follows:
//   fixed  a stage the screen always shows (0 MONO … 6 RAINBOW MAX); null: the battle's stage (AUTO)
//   off    the stages (1 4 COLORS … 6 RAINBOW MAX) turned off: the screen does not show them. A stage that is off
//          looks as the next stage below it that is on (RAINBOW and RAINBOW MAX off: the screen stops at FULL
//          COLOR). MONO (0) is always on. Past RAINBOW MAX (+1, +2 …) counts as RAINBOW MAX.
// Used where a stage becomes a look: the screen (heat.js data-tier), the LOG turns' colours (transcript.js
// palette), the colour band and the bursts of a COLOR UP (main.js), the cut-ins (cutin.js).
export const look = { fixed: null, off: new Set() };

const MAX = 6;

export function lookStage(stage) {
  let s = look.fixed != null ? look.fixed : Math.max(0, Math.floor(Number(stage) || 0));
  if (!look.off.size) return s;
  if (s > MAX) {
    if (!look.off.has(MAX)) return s;
    s = MAX;
  }
  while (s > 0 && look.off.has(s)) s--;
  return s;
}

// the stages turned off in the settings: colorOff (a list of 1 … 6). The older rainbowMax: false (RAINBOW MAX OFF)
// is the same as colorOff [6].
export function stagesOff({ colorOff, rainbowMax } = {}) {
  if (Array.isArray(colorOff)) return [...new Set(colorOff.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= MAX))].sort((a, b) => a - b);
  return rainbowMax === false ? [MAX] : [];
}

// from the settings: colorFix ('auto' or 0 … 6), colorOff (the stages turned off)
export function setLook(settings = {}) {
  const { colorFix = 'auto' } = settings;
  const n = Number(colorFix);
  look.fixed = colorFix === 'auto' || colorFix == null || !Number.isFinite(n) ? null : Math.max(0, Math.min(MAX, Math.floor(n)));
  look.off = new Set(stagesOff(settings));
}
