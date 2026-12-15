import { embeddedImage } from './music-cover.js';
import { readMpeg, readChunks } from './music-id3.js';
import { readMp4 } from './music-mp4.js';
import { readFlac, readOgg } from './music-vorbis.js';
import { readWebm } from './music-weba.js';

// Keep both seeks and bytes bounded independently of the size of the audio.
// All parsers use this open handle, never a filename found inside a tag.
function fileReader(handle, size) {
  let remaining = 12 * 1024 * 1024, reads = 1024;
  return async (at, bytes) => {
    if (!Number.isSafeInteger(at) || !Number.isSafeInteger(bytes) ||
        at < 0 || bytes < 0 || at+bytes > size || bytes > remaining || --reads < 0) {
      throw new RangeError('music tag bounds');
    }
    remaining -= bytes;
    const data = Buffer.alloc(bytes);
    const result = await handle.read(data,0,bytes,at);
    if (result.bytesRead !== bytes) throw new RangeError('music short read');
    return data;
  };
}

export async function readMetadata(handle, size, ext, wantCover) {
  const info = {};
  let image, front = false, albumArtist;
  const read = fileReader(handle,size);
  const tags = {
    read, size,
    field(name, value) {
      if (!name || info[name] !== undefined) return;
      const text = value.split('\0',1)[0].replace(/[\x01-\x1f\x7f]/g,' ').trim();
      if (!text || text.length > 512 || /(?:^|[\s=("'<>])(?:[a-z]:[\\/]|[\\/]\S|file:|https?:\/\/)/i.test(text)) return;
      if (name === 'track') {
        const number = Number(/^(\d{1,6})(?:\s*\/|$)/.exec(text)?.[1]);
        if (number > 0) info.track = number;
      } else if (name === 'albumArtist') albumArtist = text;
      else if (name === 'title' || name === 'artist' || name === 'album') info[name] = text;
    },
    seconds(value) {
      if (!info.duration && Number.isFinite(value) && value > 0 && value <= 7*86400) info.duration = value;
    },
    async picture(source, at, length, mime, isFront) {
      if (image && (front || !isFront)) return;
      const valid = await embeddedImage(source,at,length,mime,wantCover);
      if (valid) {
        image = valid;
        front = isFront;
        info.cover = true;
      }
    },
  };
  try {
    if (ext === '.mp3' || ext === '.aac') await readMpeg(tags);
    else if (ext === '.flac') await readFlac(tags);
    else if (ext === '.ogg' || ext === '.opus' || ext === '.oga') await readOgg(tags);
    else if (ext === '.m4a') await readMp4(tags);
    else if (ext === '.wav' || ext === '.aif' || ext === '.aiff') await readChunks(tags);
    else if (ext === '.weba') await readWebm(tags);
  } catch (err) {
    // Broken or truncated tags should not hide the track or fail its batch.
    if (err.code && !err.code.startsWith('ERR_')) throw err;
  }
  if (!info.artist && albumArtist) info.artist = albumArtist;
  return {info,image};
}
