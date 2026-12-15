// The initial display-only trial. These strings are compared with LOG events, never executed.
export const OBSERVATION_CHECKS = [
  { id: 'syntax', command: 'node scripts/check.js' },
  { id: 'registration', command: 'node scripts/search-gm-registration-test.mjs' },
];
