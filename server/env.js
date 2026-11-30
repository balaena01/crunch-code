// Environment variables: always CRUNCH_<NAME>.

export function envOf(name) {
  const v = process.env[`CRUNCH_${name}`];
  return v !== undefined && v !== '' ? v : undefined;
}

// the variable's full name (for "locked by …" labels)
export function envKey(name) {
  return `CRUNCH_${name}`;
}
