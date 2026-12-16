// Short, quiet tones recorded in memory. No codecs or real music files.
import fs from 'node:fs';
import path from 'node:path';

export function tone(hz=330,seconds=5) {
  const rate=16000, frames=Math.floor(seconds*rate);
  const b=Buffer.alloc(44+frames*2);
  b.write('RIFF');
  b.writeUInt32LE(b.length-8,4);
  b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16);
  b.writeUInt16LE(1,20);
  b.writeUInt16LE(1,22);
  b.writeUInt32LE(rate,24);
  b.writeUInt32LE(rate*2,28);
  b.writeUInt16LE(2,32);
  b.writeUInt16LE(16,34);
  b.write('data',36);
  b.writeUInt32LE(frames*2,40);
  for (let i=0;i<frames;i++) {
    const envelope=Math.min(1,i/500,(frames-i)/500);
    b.writeInt16LE(Math.round(450*envelope*Math.sin(2*Math.PI*hz*i/rate)),44+2*i);
  }
  return b;
}

// sideSeconds: the length of the last track (Side B). scripts/music-test.mjs reads its 12 s.
export function musicFixture(world, { firstHz = 220, sideSeconds = 12 } = {}) {
  const home=path.join(world,'home');
  const folder=path.join(home,'Vinyl');
  const sub=path.join(folder,'Side B');
  fs.mkdirSync(sub,{recursive:true});
  fs.writeFileSync(path.join(folder,'02 夜の港.wav'),tone(firstHz,20));
  fs.writeFileSync(path.join(folder,'10 After Hours.WAV'),tone(330,18));
  fs.writeFileSync(path.join(sub,'01 Signal & Rain.wav'),tone(440,sideSeconds));
  fs.writeFileSync(path.join(folder,'notes.txt'),'No songs here');
  fs.writeFileSync(path.join(folder,'.hidden.wav'),tone(220,1));
  return {home,folder,sub,env:{HOME:home,USERPROFILE:home}};
}
