import path from 'node:path';
import { TextDecoder } from 'node:util';

export const MAX_PLAYLISTS = 256;
const MAX_LIST_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_REFERENCES = 100000;
const windows = process.platform === 'win32';
const key = file => windows ? file.toLowerCase() : file;

function decode(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Some older players save Japanese playlists in the system code page.
    return new TextDecoder('shift_jis', { fatal: true }).decode(bytes);
  }
}

// A playlist is never a source of paths to open. Only look up names from
// this scan, including for absolute references. Do not expand URLs or variables.
function resolveId(index, base, dir, line) {
  if (line.length > 4096 || /[\x00-\x1f]/.test(line) || /^[\\/]{2}|^\\/.test(line)) return;
  const drive = windows && /^[a-z]:[\\/]/i.test(line);
  if ((windows && line.startsWith('/')) || line.slice(drive ? 2 : 0).includes(':')) return;
  const name = line.replace(/\\/g, '/');
  const absolute = drive || name.startsWith('/');
  if (absolute && !key(name).startsWith(base)) return;
  const parts = absolute || !dir ? [] : dir.split(path.sep);
  for (const part of (absolute ? name.slice(base.length) : name).split('/')) {
    if (part === '..') {
      if (!parts.length) return;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return index.get(key(parts.join(path.sep)));
}

export async function readPlaylists(root, lists, files, readFile) {
  const playlists = [];
  if (!lists.length) return { playlists, partial: false };
  const index = new Map();
  const base = key(root.split(path.sep).join('/').replace(/\/$/, '') + '/');
  for (const [id, { full }] of files) index.set(key(path.relative(root, full)), id);
  let bytesLeft = MAX_TOTAL_BYTES, remaining = MAX_REFERENCES, partial = false;
  for (const { full, id, title } of lists) {
    if (!remaining || !bytesLeft) {
      partial = true;
      break;
    }
    try {
      const bytes = await readFile(root, full, async (handle, size) => {
        // Never read past the limit, even if the file grows after stat.
        if (size > MAX_LIST_BYTES || size > bytesLeft) return null;
        bytesLeft -= size;
        const data = Buffer.alloc(size);
        return (await handle.read(data, 0, size, 0)).bytesRead === size ? data : null;
      });
      if (!bytes) {
        partial = true;
        continue;
      }
      const dir = path.relative(root, path.dirname(full));
      const list = { id, title, trackIds: [], skipped: 0 };
      for (const [raw] of decode(bytes).matchAll(/[^\r\n]+/g)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        if (!remaining) {
          partial = true;
          break;
        }
        remaining--;
        const trackId = resolveId(index, base, dir, line);
        if (trackId) list.trackIds.push(trackId);
        else list.skipped++;
      }
      playlists.push(list);
    } catch {
      partial = true;
    }
  }
  return { playlists, partial };
}
