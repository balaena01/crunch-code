// Five actual drums. Only the three stops facing the player take symbols
// from the public run. Rotate the mesh, not a scrolling image of the board.
import * as T from '../../vendor/three/three.module.min.js';
import { Piece, Objects3D, gold, brass, iron, rubber, teal, red, words, upright, inscription } from './game-parts.js';
import { t } from '../i18n.js';
import { ease } from './motion.js';

const Y=.311, Z=.078, radius=.114, pitch=.068, step=Math.PI/6;
const axisX=col=>(col-2)*pitch;
const rowY=row=>Y+radius*Math.sin((1-row)*step);
const rowZ=row=>Z+radius*Math.cos((1-row)*step);
const ids=['semi','brace','coffee','star','chip','crown','rocket'];
const hues=['#733066','#00628a','#853f16','#c27703','#036651','#9b2429','#ad2610'];

function symbol(id) {
  return {w:200,h:200,draw(ctx,w,h) {
    const primary=hues[ids.indexOf(id)];
    const fill=ctx.createLinearGradient(0,0,w,0);
    fill.addColorStop(0,'#c08857'); fill.addColorStop(.13,'#ffe7b1');
    fill.addColorStop(.6,'#fff8dd'); fill.addColorStop(1,'#c99860');
    ctx.fillStyle=fill;ctx.fillRect(0,0,w,h);
    ctx.strokeStyle='#965625';
    ctx.lineWidth=2;
    ctx.strokeRect(3,1,w-6,h-2);
    ctx.fillStyle='#a46730';
    for (const y of [0,h]) {
      ctx.fillRect(27,y-1,146,2);
      ctx.beginPath();ctx.moveTo(90,y);ctx.lineTo(100,y+10);ctx.lineTo(110,y);ctx.lineTo(100,y-10);ctx.fill();
    }
    ctx.shadowColor='#3e170a47'; ctx.shadowBlur=6;ctx.shadowOffsetY=6;
    ctx.fillStyle=ctx.strokeStyle=primary;
    ctx.lineCap='round';ctx.lineJoin='round';
    ctx.translate(100,100);
    const shape=d=>ctx.fill(new Path2D(d));
    if (id==='rocket') {
      ctx.rotate(.55);
      shape('M0 -77 Q55 -28 24 41 L-24 41 Q-55 -28 0 -77 M-22 35 L-55 57 Q-56 15 -25 -4 M22 35 L55 57 Q56 15 25 -4');
      ctx.fillStyle='#ffe185';
      ctx.beginPath();ctx.arc(0,-13,14,0,Math.PI*2);ctx.fill();
      ctx.fillStyle='#e9810b';
      shape('M-16 47 L16 47 Q14 62 0 78 Q-14 62 -16 47');
    } else if (id==='chip') {
      ctx.fillRect(-47,-47,94,94);
      for (let k=0;k<4;k++) {
        for (let i=-3;i<=3;i+=2) ctx.fillRect(i*11-6,46,12,21);
        ctx.rotate(Math.PI/2);
      }
      ctx.strokeStyle='#ffeaca';ctx.lineWidth=6;ctx.strokeRect(-31,-31,62,62);
    } else if (id==='coffee') {
      shape('M-58 -22 H39 Q38 42 1 46 H-23 Q-58 42 -58 -22');
      ctx.lineWidth=12;
      ctx.stroke(new Path2D('M34 -13 Q76 -23 58 11 Q52 22 29 22 M-62 58 H57'));
      ctx.lineWidth=8;
      for (let i=-1;i<=1;i++) {
        ctx.translate(i*24,0);
        ctx.stroke(new Path2D('M-8 -36 C4 -53 -18 -55 -6 -69'));
        ctx.translate(-i*24,0);
      }
    } else {
      const [s,y,size]=({semi:[';',-18,169],brace:['{}',-10,123],star:['★',-6,158],crown:['♛',-4,151]})[id];
      words(ctx,s,0,y,size,primary,160,900);
      if (id==='star') words(ctx,s,-1,-6,113,'#ffc634',118,900);
    }
  }};
}

function housing() {
  const b=new Piece(), garnet=[0x7f1b18,.28,.38];
  b.box([0,.246,.132],[.398,.416,.037],garnet);
  b.box([0,.312,.129],[.363,.198,.03],rubber);
  for (const s of [-1,1]) {
    b.box([s*.183,.31,.162],[.026,.19,.068],brass);
    b.box([s*.183,.31,.187],[.021,.193,.031],garnet);
    for (let j=0;j<8;j++) {
      const p=[s*.183,.239+j*.0206,.202];
      b.round(p,.006,.003,brass,upright);
      b.put(new T.SphereGeometry(.0042,10,7),p,j%2?gold:red);
    }
    b.box([0,Y+s*.0895,.18],[.364,.014,.05],brass);
    b.box([0,Y+s*.090,.205],[.354,.0045,.003],gold);
    b.box([s*.185,.121,.172],[.015,.171,.072],brass);
    b.box([s*.185,.12,.202],[.003,.137,.024],red);
  }
  for (let i=0;i<6;i++) {
    const x=(i-2.5)*pitch;
    b.box([x,Y,.176],[.0038,.179,.039],rubber);
    b.box([x,Y,.195],[.002,.177,.004],brass);
  }
  // The sloping bank projects beyond the fascia. Seat the keys above its lip.
  b.box([0,.119,.167],[.381,.18,.064],iron,[-.151,0,0]);
  b.box([0,.118,.193],[.376,.168,.026],garnet,[-.151,0,0]);
  b.box([0,.036,.214],[.4,.012,.037],brass);
  b.box([0,.029,.226],[.357,.005,.009],gold);
  b.box([0,.431,.156],[.392,.056,.086],garnet);
  b.box([0,.43,.197],[.382,.055,.009],brass);
  b.box([0,.43,.202],[.371,.053,.004],rubber);
  return b;
}

// The first and last rows sit back from the glass. Normals vary across
// each tile, so the cylinder remains visible as a reflection rolls over it.
function tile(angle) {
  const geo=new T.PlaneGeometry(pitch-.001,1,1,6);
  const {position:p,normal:n}=geo.attributes;
  for (let i=0;i<p.count;i++) {
    const a=angle+step*p.getY(i);
    p.setXYZ(i,p.getX(i),radius*Math.sin(a),radius*Math.cos(a));
    n.setXYZ(i,0,Math.sin(a),Math.cos(a));
  }
  return geo;
}

export function drums(parent,uniforms,defines) {
  const kit=new Objects3D(parent,uniforms,defines,1024,512);
  kit.add(housing());
  const panel=new Piece();
  panel.face([0,.43,.205],.359,.047,[],inscription(.359,.047,['★    '+t('ult.ready')+'    ★']),.72);
  panel.box([0,.127,.211],[.318,.094,.018],brass,[-.151,0,0]);
  panel.box([0,.127,.219],[.306,.085,.017],rubber,[-.151,0,0]);
  for (let i=-2;i<=2;i++) {
    panel.round([i*.061,.126,.229],.026,.02,brass,upright);
    panel.round([i*.061,.126,.241],.021,.008,i%2 ? red : gold,upright);
  }
  panel.box([0,.065,.223],[.235,.018,.021],brass);
  panel.box([0,.065,.23],[.213,.009,.012],rubber);
  const idle=kit.add(panel);
  const art=ids.map(symbol);
  const wheels=[];
  const order=[];
  for (let i=0;i<5;i++) {
    const b=new Piece();
    for (let j=0;j<12;j++) {
      const index=(i*3+j)%ids.length;
      b.print(tile((1-j)*step),[0,0,0],[],art[index],.41);
      if (!i) order.push(ids[index]);
    }
    const mesh=kit.add(b,[axisX(i),Y,Z]);
    wheels.push({mesh,rolling:false,at:-1,land:-1000,offset:0});
  }
  kit.finish();
  const uv=wheels[0].mesh.geometry.attributes.uv.array;
  const stride=uv.length/12;
  const prints=new Map(ids.map(id=>[id,uv.slice(order.indexOf(id)*stride,(order.indexOf(id)+1)*stride)]));
  let spinning=false;
  return {
    idle(on) { idle.visible=on; },
    dispose(){kit.dispose();},
    sync(slot,now) {
      spinning=!!slot.host.body.dataset.spin;
      wheels.forEach((wheel,col)=>{
        const rolling=spinning && !!slot.cols?.[col]?.classList.contains('rolling');
        if (rolling && !wheel.rolling) {
          wheel.at=now;
          wheel.offset=wheel.mesh.rotation.x;
        }
        if (!rolling && wheel.rolling) {
          wheel.land=now;
          wheel.offset=wheel.mesh.rotation.x%(Math.PI*2);
          if (wheel.offset>.44) wheel.offset-=Math.PI*2;
          wheel.offset=Math.max(-1.45,wheel.offset);
        }
        wheel.rolling=rolling;
        if (rolling) return;
        const next=wheel.mesh.geometry.attributes.uv;
        for (let row=0;row<3;row++) {
          const cell=slot.cells?.[row*5+col];
          const id=cell?.isConnected && slot.host.mode==='slot' ? cell.dataset.sym : slot.S?.last?.grid[row*5+col];
          next.array.set(prints.get(id) || prints.get(ids[(2+row+3*col)%ids.length]),row*stride);
        }
        next.needsUpdate=true;
      });
    },
    animate(now) {
      let moving=false;
      for (const [col,w] of wheels.entries()) {
        if (w.rolling) {
          const t=(now-w.at)/1000;
          w.mesh.rotation.x=w.offset+(t-.037*(1-Math.exp(-t/.037)))*(16+.71*col);
          moving=true;
        } else if (now-w.land<163) {
          const t=(now-w.land)/163;
          w.mesh.rotation.x=w.offset*(1-ease(t*2.15))+.078*Math.sin(Math.PI*2.15*t)*Math.sin(Math.PI*t);
          moving=true;
        } else w.mesh.rotation.x=0;
      }
      return moving;
    },
  };
}

// Small jewels align with the individual curved stops. The illuminated
// wire follows the paying cells in depth across the front of the machine.
export function payLights(piece,slot) {
  const count=slot.pays?.querySelectorAll('.sl-pay:not(.fix,.luck)').length || 0;
  const last=slot.S?.last;
  if (!last) return;
  const pos=i=>[axisX(i%5),rowY(Math.floor(i/5)),rowZ(Math.floor(i/5))+.006];
  for (const p of slot.payOrder(last).slice(0,count)) {
    const path=p.cells.map(i=>new T.Vector3(...pos(i)));
    const color=p.bug?red:teal;
    const frame=p.kind==='block'||p.kind==='full';
    if (frame) {
      const x=path.map(v=>v.x),y=path.map(v=>v.y);
      const l=Math.min(...x)-.029,r=Math.max(...x)+.029,top=Math.max(...y)+.02,bottom=Math.min(...y)-.02;
      path.splice(0,path.length,...[[l,bottom],[r,bottom],[r,top],[l,top],[l,bottom]].map(([x,y])=>new T.Vector3(x,y,.2)));
    }
    for (let i=1;i<path.length;i++) {
      const a=path[i-1],b=path[i];
      // Route the wire across the cover glass, clear of the brass dividers.
      const mid=a.clone().lerp(b,.5);
      mid.z=.199;
      const ray=b.clone().sub(a);
      ray.z=0;
      const span=ray.length()-(frame?0:.046);
      if (span<=0) continue;
      const rotation=new T.Quaternion().setFromUnitVectors(new T.Vector3(0,1,0),ray.clone().normalize());
      piece.put(new T.CylinderGeometry(.00165,.00165,span,6),mid.toArray(),color,rotation);
    }
  }
  slot.cells.forEach((cell,i)=>{
    const [x,y,z]=pos(i);
    const hit=cell.classList.contains('hit'),bug=cell.querySelector('.sl-bug:not(.fixed)');
    if (hit || bug || cell.classList.contains('lucky')) {
      const paint=bug?red:hit?teal:gold;
      piece.ring([x,y,z],.026,.0015,paint,[(Math.floor(i/5)-1)*step,0,0]);
    }
    if (bug || cell.querySelector('.sl-check')) {
      piece.round([x+.021,y+.011,z+.009],.011,.003,bug?red:teal,upright);
      piece.box([x+.021,y+.011,z+.011],[.014,.003,.001],rubber,[0,0,bug ? .7:0]);
      if (bug) piece.box([x+.021,y+.011,z+.011],[.014,.003,.001],rubber,[0,0,-.7]);
    }
  });
}
