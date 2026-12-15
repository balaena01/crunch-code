// Walk only the metadata branches of the box tree. In particular, mdat
// can be several GB long and precede the movie header.
async function boxes(read, pos, end, visit) {
  while (pos+8 <= end) {
    const head = await read(pos,8);
    let length = head.readUInt32BE(0), header = 8;
    if (length === 1) {
      if (pos+16 > end) return;
      length = Number((await read(pos+8,8)).readBigUInt64BE(0));
      header = 16;
    } else if (!length) length = end-pos;
    if (length < header || length > end-pos) return;
    await visit(head.toString('latin1',4),pos+header,pos+length);
    pos += length;
  }
}

const names = new Map([
  ['©nam','title'], ['©ART','artist'], ['aART','albumArtist'],
  ['©alb','album'], ['trkn','track'], ['covr','cover'],
]);

async function items(tags, start, end) {
  const {read} = tags;
  await boxes(read,start,end,async (key,first,last) => {
    const name = names.get(key);
    if (!name) return;
    await boxes(read,first,last,async (type,at,stop) => {
      if (type !== 'data' || stop-at <= 8) return;
      const format = (await read(at,4)).readUInt32BE(0) & 0xffffff;
      const length = stop-at-8;
      if (name === 'cover') {
        if (format !== 0 && format !== 13 && format !== 14) return;
        const mime = format === 13 ? 'image/jpeg' : format === 14 ? 'image/png' : '';
        await tags.picture(read,at+8,length,mime,true);
      } else if (name === 'track' && length >= 4) {
        tags.field(name,String((await read(at+10,2)).readUInt16BE(0)));
      } else if (length <= 4096 && format <= 2 && name !== 'track') {
        const value = await read(at+8,length);
        if (format === 2 && !(length%2)) tags.field(name,value.swap16().toString('utf16le'));
        else tags.field(name,value.toString('utf8'));
      }
    });
  });
}

async function movieDuration(tags, start, end) {
  if (end-start < 20) return;
  const header = await tags.read(start,Math.min(32,end-start));
  if (header[0] === 0) tags.seconds(header.readUInt32BE(16)/header.readUInt32BE(12));
  if (header[0] === 1 && header.length >= 32) {
    tags.seconds(Number(header.readBigUInt64BE(24))/header.readUInt32BE(20));
  }
}

export async function readMp4(tags) {
  const {read,size} = tags;
  const metadata = async (key,at,end) => {
    if (key === 'meta' && end-at >= 4) {
      // Skip the version and flags of the full box.
      await boxes(read,at+4,end,async (type,start,stop) => {
        if (type === 'ilst') await items(tags,start,stop);
      });
    }
  };
  await boxes(read,0,size,async (key,start,end) => {
    if (key !== 'moov') return;
    await boxes(read,start,end,async (type,at,stop) => {
      if (type === 'mvhd') await movieDuration(tags,at,stop);
      else if (type === 'udta') await boxes(read,at,stop,metadata);
      else await metadata(type,at,stop);
    });
  });
}
