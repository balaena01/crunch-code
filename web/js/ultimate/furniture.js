import * as T from '../../vendor/three/three.module.min.js';
import { t } from '../i18n.js';
import { printer as slit, ticketHeight, letter, machine, quarter, handle } from './motion.js';

// One small atlas for the physical signs, playing cards and paper. No session data goes into textures.
export function makeDecals() {
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const ctx = c.getContext('2d');
  const tile = (i, bg) => {
    ctx.setTransform(1, 0, 0, 1, (i%2)*512, Math.floor(i/2)*256);
    ctx.fillStyle = bg;
    ctx.fillRect(0,0,512,256);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  };
  function text(word, x, y, size, color, glow = 0) {
    ctx.fillStyle = ctx.shadowColor = color;
    ctx.shadowBlur = glow;
    ctx.font = '900 ' + size + 'px system-ui, sans-serif';
    ctx.fillText(word, x, y, 474);
    ctx.shadowBlur = 0;
  }
  tile(2, '#061b24');
  text(t('ult.ticket'),256,125,82,'#77fffd',17);
  for (let i=0; i<2; ++i) {
    const ink = i ? '#c73336' : '#1b2131';
    const suit = i ? '♦' : '♠';
    tile(3+i, '#fae7c8');
    ctx.strokeStyle = ink;
    ctx.lineWidth = 5;
    ctx.strokeRect(16,9,480,238);
    ctx.save();
    ctx.scale(2.9,1);
    text('A',24,36,37,ink);
    text(suit,24,65,24,ink);
    text(suit,88,116,100,ink);
    ctx.restore();
  }
  // Match the outlined slip and wax seal in the hand-drawn pickup poses.
  const outline = '#0d1529';
  tile(5,outline);
  ctx.fillStyle = '#f6faff';
  ctx.fillRect(34,12,444,228);
  ctx.fillStyle = outline;
  for (let i=0;i<6;i++) ctx.fillRect(110,36+i*30,i===5?205:296,10);
  tile(6,outline);
  ctx.fillStyle = '#fff2d6';
  ctx.fillRect(19,18,474,220);
  ctx.strokeStyle = outline;
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(32,221); ctx.lineTo(214,122); ctx.lineTo(15,59);
  ctx.moveTo(480,221); ctx.lineTo(298,122); ctx.lineTo(497,59);
  ctx.stroke();
  for (const r of [56,32,8]) {
    ctx.fillStyle = r === 8 ? outline : '#00c1d5';
    ctx.beginPath();
    ctx.arc(256,128,r,0,Math.PI*2);
    ctx.fill();
    ctx.stroke();
  }
  const map = new T.CanvasTexture(c);
  map.anisotropy = 2;
  return map;
}

// Fillets catch the narrow highlights from the pendants. Keep the small
// inlays flat. The other parts need just two segments across each bevel.
function casework(dims) {
  const radius = Math.min(.007,Math.min(...dims)*.21);
  if (radius < .0015) return new T.BoxGeometry(...dims);
  const g = new T.BoxGeometry(1,1,1,5,5,5);
  const {position,normal} = g.attributes;
  const corner = new T.Vector3(), n = new T.Vector3();
  for (let i=0;i<position.count;i++) {
    for (let j=0;j<3;j++) {
      const p = position.getComponent(i,j);
      const side = Math.sign(p);
      corner.setComponent(j,side*(dims[j]*.5-radius));
      n.setComponent(j,side*Math.max(0,Math.abs(p)-.1));
    }
    n.normalize();
    corner.addScaledVector(n,radius);
    position.setXYZ(i,corner.x,corner.y,corner.z);
    normal.setXYZ(i,n.x,n.y,n.z);
  }
  return g;
}

// Batch static parts by baking their transforms and material parameters into one buffer.
export class Parts {
  constructor() {
    this.indices = [];
    this.faces = [];
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.albedo = [];
    this.finish = [];
  }

  put(geometry, pos, material, rot = [], tile = -1) {
    const m = new T.Matrix4();
    if (rot.isQuaternion) m.makeRotationFromQuaternion(rot);
    else m.makeRotationFromEuler(new T.Euler(...rot));
    m.setPosition(...pos);
    const { position, normal, uv } = geometry.attributes;
    const v = new T.Vector3();
    const [hex, rough = .46, metal = 0, kind = 0] = material;
    const color = new T.Color(hex);
    const offset = this.positions.length/3;
    // Keep the regular grids so the offline light baker and the renderer
    // use exactly the same surface coordinates, including bevels.
    if (kind <= 0 && ![-1,-3,-4,-17,-18].includes(kind)) {
      if (geometry.isBufferGeometry && geometry.type === 'BoxGeometry') {
        const cols = geometry.parameters.widthSegments+1;
        for (let i=0;i<6;i++) this.faces.push([offset+i*cols*cols,cols,cols*cols]);
      } else if (geometry.type === 'PlaneGeometry') this.faces.push([offset,2,4]);
      else if (geometry.type === 'ShapeGeometry') this.faces.push([offset,0,position.count]);
    }
    if (geometry.index) for (const i of geometry.index.array) this.indices.push(i+offset);
    for (let i=0;i<position.count;i++) {
      if (!geometry.index) this.indices.push(offset+i);
      v.fromBufferAttribute(position,i).applyMatrix4(m);
      this.positions.push(v.x,v.y,v.z);
      v.fromBufferAttribute(normal,i).transformDirection(m);
      this.normals.push(v.x,v.y,v.z);
      const x = uv.getX(i), y = uv.getY(i);
      if (tile >= 0) this.uvs.push((tile%2 + .01+x*.98)/2, (3-Math.floor(tile/2)+.02+y*.96)/4);
      else this.uvs.push(x,y);
      this.albedo.push(color.r,color.g,color.b);
      this.finish.push(rough,metal,kind);
    }
    geometry.dispose();
  }

  box(pos, dims, mat, rot) { this.put(casework(dims),pos,mat,rot); }
  round(pos,r,h,mat,rot,top = r) { this.put(new T.CylinderGeometry(top,r,h,32),pos,mat,rot); }
  label(pos,w,h,id,rot) {
    const material = id >= 5 ? [0xffffff,.78,0,-4] : [0x858585,0,0,-1];
    this.put(new T.PlaneGeometry(w,h),pos,material,rot,id);
  }
  build(shader) {
    const g = new T.BufferGeometry();
    g.setIndex(this.indices);
    g.userData.faces = this.faces;
    for (const [key, data] of Object.entries({position:this.positions, normal:this.normals, uv:this.uvs, albedo:this.albedo, finish:this.finish})) {
      g.setAttribute(key, new T.Float32BufferAttribute(data,key === 'uv' ? 2 : 3));
    }
    return new T.Mesh(g,shader);
  }
}

const brass = [0xe6a85b,.26,.85], dark = [0x272331,.48,.62], black = [0x0e151d,.38,.25];
const gold = [0xffa444,0,0,3.1], blue = [0x35edff,0,0,2.2], red = [0xe12643,0,0,1.6];
const wine = [0x91293a,.27,.55], white = [0xefe8d7,.53,.08];
const forward = [Math.PI/2,0,0];

function printer(b) {
  const x = slit.x;
  b.box([x,.883,.50],[.24,.041,.185],black);
  b.box([x,.921,.49],[.228,.068,.17],dark);
  b.box([x,.953,.49],[.222,.012,.163],brass);
  b.box([x,.961,.49],[.208,.006,.153],black);
  for (const s of [-1,1]) {
    b.box([x+s*.107,.921,.49],[.013,.069,.175],brass);
    b.box([x+s*.093,.913,.577],[.003,.04,.003],blue);
    b.round([x+s*.095,.967,.55],.004,.006,brass);
  }
  b.box([x,.964,slit.z],[.139,.008,.025],dark);
  b.box([x,slit.y-.002,slit.z],[.123,.004,.009],[0x30ecff,0,0,7]);
  b.label([x,.921,.576],.154,.043,2);
  for (let i=0; i<7; i++) b.box([x-.068+.021*i,.965,.526],[.014,.004,.01],i===0?blue:dark);
}

function cards(b) {
  const x = 0;
  b.round([x,.867,.54],.164,.014,brass);
  b.round([x,.879,.54],.157,.012,black);
  b.round([x,.887,.54],.141,.006,blue);
  b.round([x,.891,.54],.135,.006,dark);
  for (let i=0; i<2; ++i) {
    const pos = [x-.03+i*.06,1.008,.519+.016*i];
    const rot = [-.18,0,.26-i*.52];
    b.box(pos,[.142,.212,.005],white,rot);
    b.label([pos[0],pos[1],pos[2]+.004],.141,.211,3+i,rot);
  }
  for (let i=0;i<3;++i) for (let j=0;j<4+i*2;++j) {
    b.round([x+.04+i*.055,.866+j*.009,.645-i*.011],.027,.009,j%2 ? brass : i%2 ? wine : dark);
  }
}

// A separate cabinet lets the camera dock squarely with the SHIP IT display.
function cabinet(shader) {
  const b = new Parts();
  b.box([0,.32,0],[.4,.60,.222],wine);
  b.box([0,.019,.014],[.421,.038,.271],dark);
  b.box([0,.04,.012],[.413,.008,.26],brass);
  b.put(new T.PlaneGeometry(.4,.60),[0,.32,.112],[0,0,0,-3]);
  for (const s of [-1,1]) {
    b.box([.201*s,.327,.102],[.006,.592,.022],brass);
    b.box([.201*s,.327,.067],[.006,.568,.004],red);
    for (let i=0; i<5; i++) b.box([.201*s,.178+i*.017,-.02],[.006,.008,.09],dark);
  }
  b.box([0,.051,.127],[.186,.014,.045],brass);
  for (let i=-1; i<=1; i++) {
    b.round([i*.055,.128,.12],.018,.016,brass,forward);
    b.round([i*.055,.128,.129],.013,.004,gold,forward);
  }
  b.round([.226,.242,.032],.036,.09,brass,[0,0,Math.PI/2]);
  const slot = b.build(shader);
  slot.position.set(machine.x,machine.y,machine.z);
  slot.scale.setScalar(machine.scale);
  slot.rotation.y = -quarter;
  const arm = new Parts();
  arm.round([0,.112,0],.011,.21,brass);
  arm.round([0,.025,0],.015,.043,dark);
  arm.round([0,.19,0],.016,.019,brass);
  arm.round([0,.19,0],.0165,.007,gold);
  arm.put(new T.SphereGeometry(.037,24,16),[0,handle.length,0],wine);
  const lever = arm.build(shader);
  lever.position.set(handle.x,handle.y,handle.z);
  slot.add(lever);
  return {slot,lever};
}

export function furniture(shader) {
  const b = new Parts();
  b.box([0,.365,.675],[5.44,.73,.67],[0x513024,.57,-1]);
  b.box([0,.713,1.014],[5.45,.012,.018],brass);
  b.box([0,.795,.675],[5.51,.13,.71],[0x814631,.29,-1]);
  b.box([0,.862,.33],[5.47,.004,.012],blue);
  for (const z of [.348,.364,.789,.798,.971]) b.box([0,.861,z],[5.48,.002,.005],brass);
  for (const s of [-1,1]) {
    const x = s*.87;
    b.round([x,2.35,-.45],.011,.85,dark);
    b.round([x,1.975,-.45],.044,.077,brass,[],.025);
    b.round([x,1.89,-.45],.142,.105,dark,[],.046);
    b.round([x,1.842,-.45],.145,.016,brass);
    b.round([x,1.83,-.45],.143,.008,gold);
    b.round([x,1.78,-.45],.066,.105,[0xffbb6d,0,0,3.8]);
    for (let i=0;i<12;i++) {
      const a = Math.PI*i/6;
      b.round([x+.069*Math.sin(a),1.78,-.45+.069*Math.cos(a)],.003,.11,brass);
    }
    b.round([x,1.725,-.45],.076,.015,brass);
    b.round([x,1.71,-.45],.057,.018,dark);
  }
  printer(b);
  const deck = new Parts();
  cards(deck);
  const {slot,lever} = cabinet(shader);
  const ticket = new Parts();
  ticket.label([0,ticketHeight/2,0],.069,ticketHeight,5);
  const report = new Parts();
  report.label([0,0,0],letter.width,letter.height,6);
  return { room:b.build(shader), slot, lever, deck:deck.build(shader), ticket:ticket.build(shader), report:report.build(shader) };
}
