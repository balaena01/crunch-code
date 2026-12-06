// document.getElementById, short: main.js and the files split out of it (Issue #8) import it from here, so that a
// split file does not import main.js (an import cycle)
export const $ = (id) => document.getElementById(id);
