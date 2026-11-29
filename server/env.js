// Environment variables. The app was renamed from ADHD Herness to Crunch Code: the variables are
// CRUNCH_<NAME> now, and the old ADHD_<NAME> spelling still works (the new one wins).

export function envOf(name) {
  const v = process.env[`CRUNCH_${name}`];
  return v !== undefined && v !== '' ? v : process.env[`ADHD_${name}`];
}

// the variable that is actually set (for "locked by …" labels), or the new name when neither is
export function envKey(name) {
  const v = process.env[`CRUNCH_${name}`];
  if (v !== undefined && v !== '') return `CRUNCH_${name}`;
  return process.env[`ADHD_${name}`] ? `ADHD_${name}` : `CRUNCH_${name}`;
}
