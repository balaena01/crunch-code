import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [input] = process.argv.slice(2);
if (!input || input === '--help') {
  console.log('node capture.mjs ART.png | --demo   (1536x1024 workshop art; output under CRUNCH_SCRATCH)');
  process.exit(input ? 0 : 1);
}
const scratch = process.env.CRUNCH_SCRATCH;
if (!scratch || !path.isAbsolute(scratch) || fs.lstatSync(scratch).isSymbolicLink())
  throw Error('Expected an absolute scratch directory');
const dir = fs.mkdtempSync(path.join(scratch, 'eyes-'));
const tmp = path.join(dir, 'temp');
fs.mkdirSync(tmp);
Object.assign(process.env, { TEMP:tmp, TMP:tmp, TMPDIR:tmp, CRUNCH_DATA_DIR:path.join(dir,'data') });
delete process.env.CI;
const repo = file => import(pathToFileURL(path.resolve(file)));
const { launchBrowser, profilesRoot } = await repo('scripts/lib/cdp.mjs');
const { decodePNG, encodePNG, blank } = await repo('scripts/lib/png.mjs');
const { eyeProfile, eyeRows } = await repo('web/js/ultimate/host-eyes.js');
const { actorFragment } = await repo('web/js/ultimate/shaders.js');
const fn = actorFragment.match(/vec3 workshopEyes\([^]*?\n\}/)?.[0];
if (!fn) throw Error('Check workshopEyes in shaders.js');

function demo() {
  const img = blank(1536,1024);
  for (const cx of [210,296]) for (let y=-30;y<=30;y++) for (let x=-34;x<=34;x++) {
    const d = Math.abs(x);
    let rgb = [250,194,149];
    if (d<24 && y>=-15 && y<=12) rgb = [21,22,40];
    if (d<21 && Math.abs(y)<10) rgb = d>=15?[250,251,249]:d<5?[21,22,40]:[41,173,212];
    if (x>=21 && y<=0) rgb = [130,120,170];
    img.data.set([...rgb,255],4*((200+y)*1536+cx+x));
  }
  return encodePNG(img);
}

async function render(source, map, shader) {
  const image = new Image();
  image.src = 'data:image/png;base64,'+source;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width=1536;
  canvas.height=1024;
  const gl = canvas.getContext('webgl2',{premultipliedAlpha:false});
  if (!gl) throw Error('WebGL2 unavailable');
  const program = gl.createProgram();
  function attach(type, body) {
    const s = gl.createShader(type);
    gl.shaderSource(s,'#version 300 es\n'+body);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
    gl.attachShader(program,s);
  }
  attach(gl.VERTEX_SHADER,`void main(){
    gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);
  }`);
  attach(gl.FRAGMENT_SHADER,`precision highp float;
    uniform highp sampler2D figures,eyeMap;
    uniform vec4 face;
    out vec4 result;
    ${shader}
    void main(){
      vec2 uv=gl_FragCoord.xy/vec2(1536.,1024.);
      vec4 art=texture(figures,uv);
      result=vec4(workshopEyes(art.rgb,uv),art.a);
    }`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const t=gl.TEXTURE_2D;
  for (const i of [0,1]) {
    gl.activeTexture(gl.TEXTURE0+i);
    gl.bindTexture(t,gl.createTexture());
    gl.uniform1i(gl.getUniformLocation(program,i?'eyeMap':'figures'),i);
    for (const filter of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(t,filter,i?gl.NEAREST:gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,!i);
    if (i) gl.texImage2D(t,0,gl.RGBA32F,1536,4,0,gl.RGBA,gl.FLOAT,new Float32Array(map));
    else gl.texImage2D(t,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
  }
  const shots={};
  for (const [name,x,z] of [['base',0,0],['left',-1,0],['right',1,0],['blink',0,1]]) {
    gl.uniform4f(gl.getUniformLocation(program,'face'),x,0,z,0);
    gl.drawArrays(gl.TRIANGLES,0,3);
    if (gl.getError()) throw Error('Draw failed');
    shots[name]=canvas.toDataURL().split(',')[1];
  }
  return shots;
}

const art = input==='--demo' ? demo() : fs.readFileSync(input);
const {width,height,data} = decodePNG(art);
if (width!==1536 || height!==1024) throw Error('Expected 1536x1024');
const map = eyeProfile(data.subarray(0,width*eyeRows*4));
if (!map) throw Error('No eye profile detected');
const profiles = path.join(dir,'profiles');
if (profilesRoot(profiles)!==profiles) throw Error('Unexpected browser profile root');
const browser = await launchBrowser({profiles});
if (!browser) throw Error('Chrome or Edge required');
try {
  const page = await browser.page({});
  const args=[art.toString('base64'),Array.from(map),fn].map(x=>JSON.stringify(x));
  const shots=await page.eval(`(${render})(${args.join(',')})`);
  fs.writeFileSync(path.join(dir,'art.png'),art);
  for (const name of ['base','left','right','blink'])
    fs.writeFileSync(path.join(dir,name+'.png'),Buffer.from(shots[name],'base64'));
  console.log(dir);
} finally {
  await browser.close();
}
