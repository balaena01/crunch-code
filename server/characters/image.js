// PNG or JPEG bytes → RGBA ({ width, height, data }), or null for anything else (WebP, GIF, …).
import { decodePNG } from './png.js';
import { decodeJPEG } from './jpeg.js';

export function decodeImage(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return decodePNG(buf);
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return decodeJPEG(buf);
  return null;
}
