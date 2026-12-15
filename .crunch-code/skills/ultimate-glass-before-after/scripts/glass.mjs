import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

const [mode, name, ...targets] = process.argv.slice(2);
if (mode === '--help' || !mode) {
  console.log(`Run from the repository root:
  node glass.mjs --save NAME
  node glass.mjs --compare NAME [mug.w=95 noise1.dur=70 ...]
  node glass.mjs --check
Snapshots use CRUNCH_SCRATCH. Goals are absolute px, Hz, ms or gain.
--check repeats the current measurement without writing files.`);
  process.exit(0);
}
const load = file => import(pathToFileURL(resolve('web', file)).href);
const T = await load('vendor/three/three.module.min.js');
const { Drinks } = await load('js/ultimate/drinks.js');
const { framing } = await load('js/ultimate/motion.js');
const { tavernSound } = await load('js/ultimate/sound.js');
const { Sfx } = await load('js/audio.js');

function measure() {
  const rows = {};
  const width = 1440, height = 900, aspect = width / height;
  const p = framing(aspect, 'desk', false);
  const camera = new T.PerspectiveCamera(Math.atan(p.lens/2)*360/Math.PI, aspect, .04, 24);
  camera.position.set(p.x,p.y,p.z);
  camera.rotation.set(p.pitch,-p.yaw,0,'YXZ');
  camera.projectionMatrix.elements[8] = p.pan;
  camera.projectionMatrix.elements[9] = p.shift;
  camera.updateMatrixWorld();
  const drinks = new Drinks(new T.Group(), {}, {});
  drinks.resize(aspect, false, false);
  for (const [id, type] of [['mug',0],['cocktail',3],['flute',4],['goblet',5]]) {
    drinks.serve(type ? {rarity:type} : {rush:1}, 0, true);
  }
  drinks.update(2,true,true,false);
  drinks.root.updateMatrixWorld();
  for (const [i,id] of ['mug','cocktail','flute','goblet'].entries()) {
    const mesh = drinks.row[i];
    if (!mesh?.visible) throw Error('Missing glass: '+id);
    const vertices = mesh.geometry.attributes.position;
    const box = new T.Box2(), v = new T.Vector3();
    for (let j=0; j<vertices.count; j++) {
      v.fromBufferAttribute(vertices,j).applyMatrix4(mesh.matrixWorld).project(camera);
      box.expandByPoint(new T.Vector2((1+v.x)*width/2,(1-v.y)*height/2));
    }
    rows[id] = {x:box.min.x,y:box.min.y,w:box.max.x-box.min.x,h:box.max.y-box.min.y};
  }
  drinks.dispose();

  const counts = {tone:0, noise:0};
  const record = kind => ({t=0,f,f2,dur,vol}) => {
    rows[kind+(++counts[kind])] = {start:t*1000,hz:f,endHz:f2||f,dur:dur*1000,gain:vol};
  };
  const sfx = {live:true, gate:()=>true, tone:record('tone'), noise:record('noise'),
    _clink:Sfx.prototype._clink};
  const random = Math.random;
  try {
    Math.random = () => .5;
    tavernSound(sfx,new AbortController().signal,new EventTarget())('glass');
  } finally { Math.random = random; }
  if (!counts.tone && !counts.noise) throw Error('Missing glass sound');
  if (!Object.values(rows).every(row=>Object.values(row).every(Number.isFinite)))
    throw Error('Invalid measurement');
  return rows;
}

const now = measure();
let before;
if (mode === '--check') {
  before = measure();
  if (JSON.stringify(before)!==JSON.stringify(now)) throw Error('Unstable measurements');
} else {
  if (!['--save','--compare'].includes(mode) || !/^[a-z0-9_-]{1,40}$/i.test(name||''))
    throw Error('Use --help for modes and supply a snapshot name');
  const dir = process.env.CRUNCH_SCRATCH;
  if (!dir || !isAbsolute(dir)) throw Error('Set CRUNCH_SCRATCH to the session directory');
  const file = resolve(dir,'ultimate-glass-'+name+'.json');
  if (mode === '--save') {
    writeFileSync(file,JSON.stringify(now),{flag:'wx'});
    console.log('Saved glass measurements: '+name);
    process.exit(0);
  }
  before = JSON.parse(readFileSync(file,'utf8'));
}
const goals = new Map();
for (const arg of targets) {
  const [key,value,...extra] = arg.split('=');
  const [id,field,...rest] = key.split('.');
  if (extra.length || rest.length || !value || !Number.isFinite(+value) || !Number.isFinite(now[id]?.[field]))
    throw Error('Use row.field=number for an existing measurement');
  goals.set(key,+value);
}
const fmt = n => Number(n.toFixed(4));
console.log('desk 1440x900 | x y w h (px) | start dur (ms) | hz endHz (Hz)');
console.log('| row | fields | before | after | after - before | goal (after - goal) |');
console.log('|---|---|---|---|---|---|');
for (const id of new Set([...Object.keys(before),...Object.keys(now)])) {
  const a = before[id], b = now[id], fields = Object.keys(b||a);
  const values = row => row ? fields.map(k=>fmt(row[k])).join(' ') : '-';
  const delta = a && b ? fields.map(k=>fmt(b[k]-a[k])).join(' ') : b?'added':'removed';
  const gaps = [];
  for (const k of fields) {
    const goal = goals.get(id+'.'+k);
    if (goal!==undefined) gaps.push(`${k}=${goal} (${fmt(b[k]-goal)})`);
  }
  console.log('|',id,'|',fields.join(' '),'|',values(a),'|',values(b),'|',delta,'|',gaps.join(', ')||'-','|');
}
