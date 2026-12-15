// Windows may give a directory an 8.3 name. Its spelling is only a hint.
// Compare the directory entries, never a junction and its destination.
import fs from 'node:fs';
import path from 'node:path';

const WIN = process.platform === 'win32';
export const shortPathHint = (text) => WIN && /~\d/.test(text);
const SHORT = /^(?=[^.]{1,8}(?:\.|$))[^.\\/:*?"<>| \x00-\x1f]{1,6}~[1-9]\d*(?:\.[^.\\/:*?"<>| \x00-\x1f]{1,3})?$/u;
export const isShortName = (name) => WIN && SHORT.test(name);

function sameDirectory(known, other) {
  try {
    const a = fs.lstatSync(known, { bigint: true });
    if (!a.isDirectory() || !a.ino) return false;
    // When the configured name is short, obtain the long name from the
    // trusted entry before looking up anything supplied by the command.
    const name = path.basename(other);
    if (!SHORT.test(name) && path.basename(fs.realpathSync.native(known)).toLowerCase() !== name.toLowerCase()) return false;
    const b = fs.lstatSync(other, { bigint: true });
    return b.isDirectory() && a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}

export function sameDataRoot(root, other, pattern = SHORT) {
  const a = root.split('\\'), b = other.split('\\');
  if (a.length !== b.length || !/^[a-z]:$/i.test(a[0]) || a[0].toLowerCase() !== b[0].toLowerCase()) return false;
  const changes = [];
  // Reject unrelated paths and network/device names before any filesystem I/O.
  for (let i = 1; i < a.length; i++) {
    if (a[i].toLowerCase() === b[i].toLowerCase()) continue;
    if (!pattern.test(a[i]) && !pattern.test(b[i])) return false;
    changes.push(i);
  }
  return changes.every((i) => sameDirectory(a.slice(0, i + 1).join('\\'), b.slice(0, i + 1).join('\\')));
}

// For protection checks only. Inspect the configured prefix and, optionally,
// one of its known direct children. Never probe a command's arbitrary suffix.
export function dataPath(root, abs, children = []) {
  if (!shortPathHint(root) && !shortPathHint(abs)) return abs;
  const depth = root.split('\\').length;
  const parts = path.resolve(abs).split('\\');
  const prefix = parts.slice(0, depth).join('\\');
  const child = parts[depth];
  // All the known direct directories are extensionless. Never look up a
  // short file name as a directory candidate.
  const shortChild = child && children.length && !child.includes('.') && isShortName(child);
  if (!shortChild && root.toLowerCase() === prefix.toLowerCase()) return abs;
  if (!sameDataRoot(root, prefix)) return abs;
  if (shortChild) {
    const other = path.join(prefix, child);
    const name = children.find((dir) => sameDirectory(path.join(root, dir), other));
    if (name) parts[depth] = name;
  }
  return path.join(root, parts.slice(depth).join('\\'));
}
