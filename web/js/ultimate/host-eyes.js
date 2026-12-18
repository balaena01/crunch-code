// Read only the head strip of the three 512 x 1024 cels. Coordinates here
// are atlas pixels from the top left, including the tilt of each drawing.
const width=1536;
export const eyeRows=344;
// Only accepted pairs write lid spans to the first row.
export function poseHasEyes(profile, column) {
  const start=column*512*4;
  return !!profile?.subarray(start,start+512*4).some(Boolean);
}
const median=a=>a.sort((a,b)=>a-b)[a.length>>1];

// Find repeated white / iris / white cross sections. A single glint,
// horizontal hair clip or closed lash is not enough evidence for an eye.
function candidates(mask,start) {
  const clusters=[];
  const end=start+512;
  for (let y=48;y<eyeRows-40;y++) {
    const row=y*width;
    const runs=[];
    for (let x=start+1;x<end-1;x++) {
      if (mask[row+x]!==1) continue;
      const left=x;
      while (x<end && mask[row+x]===1) x++;
      if (x-left<=25) runs.push([left,x-1]);
    }
    for (let i=0;i<runs.length;i++) for (let j=i+1;j<runs.length;j++) {
      const [l,a]=runs[i], [b,r]=runs[j];
      const size=r-l+1, iris=b-a-1;
      if (size>74) break;
      if (size<15 || iris<6 || iris<size*.28 || iris>size*.9 || size-iris<4) continue;
      let color=0,ink=0;
      for (let x=a+1;x<b;x++) {
        const p=mask[row+x];
        if (p===2) ink++;
        if (p===3) color++;
      }
      if (color+ink<iris*.66 || (!ink && color<iris*.85)) continue;
      // Reject skin between two strands of hair. Both patches must be
      // capped by ink, with a visible edge below the iris as well.
      const edge=(x,dir)=>{
        let k=row+x;
        for (let h=0;h<size*.92;h++,k+=width*dir) {
          if (!mask[k]) break;
          if (mask[k]===2) return (k-x)/width;
        }
      };
      const top=edge((l+a)>>1,-1),right=edge((b+r)>>1,-1);
      if (top==null || right==null || Math.abs(top-right)>size*.42) continue;
      const x=(a+b)>>1;
      const bottom=edge(x,1);
      if (bottom==null || bottom-(top+right)/2<5 || bottom-(top+right)/2>size*1.35) continue;
      const sample={x,y,l,r,a,b,top,right,size};
      let group=clusters.find(g=>y-g.last<=3 && Math.abs(x-g.x)<4 && Math.abs(size-g.size)<size*.4);
      if (!group) {
        if (clusters.length>=160) return [];
        clusters.push(group={x,size,rows:[]});
      }
      if (group.last!==y) group.rows.push(sample);
      group.last=y;
    }
  }
  return clusters.flatMap(({rows})=>{
    if (rows.length<5) return [];
    const key=k=>median(rows.map(r=>r[k]));
    const mid=key('y');
    const band=rows.filter(r=>Math.abs(r.y-mid)<=rows.length*.35);
    const best=band.sort((a,b)=>b.size-a.size)[0];
    return [{...best,x:key('x'),y:mid,iris:key('b')-key('a'),score:rows.length*best.size}];
  });
}

// A fringe can hide the inner white. Only accept a second eye if the
// visible pupil, iris colours and upper lash independently match the first.
function partner(pixels,mask,start,e) {
  const samples=[];
  const radius=Math.floor(e.iris*.45);
  const depth=e.y-Math.round((e.top+e.right)/2);
  if (depth<4 || depth>e.size*.65) return;
  let colors=0,ink=0;
  for (let v=-depth;v<depth;v+=2) for (let u=-radius;u<=radius;u+=2) {
    const offset=v*width+u, i=e.y*width+e.x+offset;
    if (mask[i]===3) colors++;
    if (mask[i]===2) ink++;
    samples.push([offset,4*i]);
  }
  if (Math.min(colors,ink)<samples.length*.16) return;
  let match, best=samples.length*.68;
  const margin=e.size;
  for (let x=start+margin;x<start+512-margin;x++) {
    const dx=Math.abs(x-e.x);
    if (dx<e.size*1.35 || dx>e.size*4) continue;
    const reach=Math.floor(dx*.4);
    for (let y=Math.max(48,e.y-reach);y<=Math.min(eyeRows-margin,e.y+reach);y++) {
      const mid=y*width+x;
      if (mask[mid-depth*width]!==2 || mask[mid]!==2) continue;
      const side=Math.sign(x-e.x);
      let white=0;
      for (let u=radius;u<=e.size*.55;u++) if (mask[mid+side*u]===1) white++;
      if (white<2) continue;
      let score=0;
      for (const [offset,i] of samples) {
        const k=4*(mid+offset);
        if (Math.abs(pixels[i]-pixels[k])+Math.abs(pixels[i+1]-pixels[k+1])+Math.abs(pixels[i+2]-pixels[k+2])<75) score++;
      }
      if (score<=best) continue;
      best=score;
      const shift=x-e.x;
      match={...e,x,y,l:e.l+shift,r:e.r+shift,a:e.a+shift,b:e.b+shift,top:e.top+y-e.y,right:e.right+y-e.y};
    }
  }
  return match;
}

// Follow each column of the original outline. Curved lashes, dark rims
// touching the pupil, and the visible ends under bangs need different spans.
function trace(pixels,mask,e) {
  const {x,y,l,r,size}=e;
  const columns=[];
  const at=(u,v)=>mask[v*width+u];
  const center=(l+r)/2;
  const slope=(e.right-e.top)/Math.max(1,(e.r+e.b-e.l-e.a)/2);
  const base=(e.top+e.right)/2;
  const thickness=Math.max(4,Math.round(size*.24));
  for (let u=l;u<=r;u++) {
    const tilt=slope*(u-center);
    const middle=Math.round(y+tilt);
    const high=Math.max(0,Math.round(base+tilt-size*.26));
    const low=Math.min(eyeRows-6,Math.round(middle+size*.65));
    let top=Math.round(base+tilt), bottom=low;
    while (top>high && at(u,top)!==2) top--;
    if (top===high) {
      top=Math.round(base+tilt);
      while (top<middle && at(u,top)!==2) top++;
    }
    while (top>high && at(u,top-1)===2) top--;
    while (bottom>middle && at(u,bottom)!==2) bottom--;
    if (top<2 || middle<=top || middle>=bottom || bottom-top>size*1.45) continue;
    // A foreground stroke crossing the aperture stays on top.
    if (Math.abs(u-x)>e.iris*.52 && at(u,middle)===2) continue;
    let inside=top+1;
    while (inside<middle && at(u,inside)===2 && inside-top<thickness) inside++;
    let rim=bottom-1;
    while (rim>middle && at(u,rim)===2 && bottom-rim<thickness) rim--;
    if (!at(u,bottom+3) || at(u,bottom+3)===2) continue;
    const skin=4*((bottom+3)*width+u);
    columns.push({u,top,inside,rim,bottom,skin});
  }
  if (columns.length<size*.78) return null;
  const channel=k=>median(columns.map(c=>pixels[c.skin+k]))/255;
  const skin=[channel(0),channel(1),channel(2)];
  // Reject disconnected components or a second contour from a brow/mouth.
  const height=median(columns.map(c=>c.bottom-c.top));
  if (height<9 || height>size*1.3) return null;
  const lid=median(columns.map(c=>c.inside-c.top));
  const edge=median(columns.map(c=>c.bottom-c.rim));
  if (height-lid-edge<5) return null;
  // Require a distinct iris or a highlight inside a dark pupil. Two
  // matching stripes or gaps between locks are not enough.
  let pigment=0,glints=0;
  for (const c of columns) {
    if (Math.abs(c.u-x)>e.iris*.38) continue;
    for (let v=c.top+lid;v<c.bottom-edge;v++) {
      const i=v*width+c.u;
      if (mask[i]===1) glints++;
      if (mask[i]===3 && skin.some((s,k)=>Math.abs(255*s-pixels[4*i+k])>45)) pigment++;
    }
  }
  if (pigment<e.iris && glints<4) return null;
  const upper=median(columns.map(c=>c.top-slope*(c.u-center)));
  const lower=median(columns.map(c=>c.bottom-slope*(c.u-center)));
  const valid=columns.filter(c=>Math.abs(c.top-upper-slope*(c.u-center))<height*.38 &&
    Math.abs(c.bottom-lower-slope*(c.u-center))<height*.38);
  if (valid.length<size*.75) return null;
  for (const c of valid) {
    const around=valid.filter(other=>Math.abs(other.u-c.u)<=2);
    const expected=upper+slope*(c.u-center);
    c.top=Math.round(Math.max(expected-1,median(around.map(other=>other.top-slope*(other.u-c.u)))));
    c.bottom=Math.round(median(around.map(other=>other.bottom-slope*(other.u-c.u))));
  }
  // Keep foreground hair that continues above the lash. At the exposed
  // corners include the ink of the sidewall in the blink, never in gaze.
  const first=valid[0],last=valid.at(-1);
  if (last.u-first.u+1!==valid.length) return null;
  const skinAt=(u,v,tolerance=26)=>{
    const k=4*(v*width+u);
    return skin.every((channel,i)=>Math.abs(channel*255-pixels[k+i])<tolerance);
  };
  for (const side of [-1,1]) {
    const end=side<0?first:last;
    for (let d=1;d<=size*.24;d++) {
      const u=end.u+d*side;
      if (Math.floor(u/512)!==Math.floor(x/512)) break;
      const top=Math.round(upper+slope*(u-center));
      if (top<2 || at(u,top-3)===1) break;
      let bottom=end.bottom;
      while (bottom>=top-1 && at(u,bottom)!==2) bottom--;
      if (bottom<top-1) {
        // Include the antialiased edge only where the next column is skin.
        const prev=valid.at(-1);
        if (prev.corner && prev.u===u-side && skinAt(u,top-2)) {
          let y=prev.top;
          while (y<=prev.bottom && skinAt(u,y,85)) y++;
          if (y>prev.bottom) valid.push({u,top:prev.top,bottom:prev.bottom,corner:d});
        }
        break;
      }
      let tip=top-1;
      while (tip<bottom && at(u,tip)!==2) tip++;
      valid.push({u,top:Math.max(top,tip),bottom,corner:d});
    }
  }
  for (const c of valid) {
    const u=c.u;
    let cut=c.top-2;
    if (!skinAt(u,cut) && !skinAt(u,cut-1) && !skinAt(u,cut+1)) {
      let k=cut;
      while (k<c.bottom && at(c.u,k)!==2 && !skinAt(u,k)) k++;
      if (at(c.u,k)===2) {
        const start=k;
        while (k<c.bottom && at(c.u,k)===2) k++;
        cut=k>=c.bottom-1 && start>c.top?c.bottom+2:Math.min(k,start+lid);
      } else {
        cut=k;
      }
    }
    if (c.corner && cut>=c.top && !skinAt(u,c.bottom+3)) cut=c.bottom+2;
    if (!c.corner && c.top+lid>=c.bottom-edge) c.corner=1;
    c.cut=cut;
    c.padding=cut<c.bottom && skinAt(u,c.bottom+3)?1:0;
  }
  return {columns:valid,skin,lid,edge,height,left:first.u,right:last.u};
}

// A half-open eye can have almost no white between the iris and the
// fringe. Find compact islands of strong chroma without assuming a hue.
function islands(pigment,start) {
  const found=[],queue=[];
  const offsets=[-width,width,-1,1];
  for (let row=48;row<eyeRows-12;row++) for (let col=1;col<511;col++) {
    const i=row*width+start+col;
    if (pigment[i]!==1) continue;
    queue.length=0;
    queue.push(i);
    pigment[i]=2;
    let l=width,r=0,t=eyeRows,b=0;
    for (let j=0;j<queue.length;j++) {
      const k=queue[j], x=k%width,y=Math.floor(k/width);
      l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
      for (const offset of offsets) {
        const v=k+offset;
        if (pigment[v]!==1 || x+offset===start || x+offset===start+511) continue;
        pigment[v]=2;
        queue.push(v);
      }
    }
    const w=r-l+1,h=b-t+1;
    if (w<12 || w>54 || h<w*.35 || h>w*1.25 || queue.length<w*h*.38) continue;
    if (l-start<w || r+w>=start+512 || t<48 || b>=eyeRows-12) continue;
    found.push({l,r,t,b,w,h});
    if (found.length>36) return [];
  }
  return found;
}

// Look for a dark pupil between two coloured shoulders, a broad upper
// lash and a thinner curved rim. A hair clip lacks the enclosed pupil.
function halfEye(pixels,mask,pigment,{l,r,t,b,w,h}) {
  const x=(l+r)>>1;
  const ink=(u,v)=>mask[v*width+u]===2;
  let pupils=0;
  for (let y=t;y<t+h*.5;y++) {
    let dark=0,left=0,right=0;
    for (let u=l;u<=r;u++) {
      if (Math.abs(u-x)<w*.22 && ink(u,y)) dark++;
      if (pigment[y*width+u]) {
        if (u<x-w*.16) left++;
        if (u>x+w*.16) right++;
      }
    }
    if (dark>=w*.12 && Math.min(left,right)>=w*.1) pupils++;
  }
  if (pupils<Math.max(2,h*.14)) return;
  const cap=[],rim=[];
  for (let u=l;u<=r;u++) {
    let high=t+1;
    while (high>=t-w*.22 && !ink(u,high)) high--;
    const end=high;
    while (high>=t-w*.6 && ink(u,high)) high--;
    if (end-high>=3 && end-high<w*.52) cap.push({u,top:high+1,end:end+1});
    let low=b+Math.ceil(w*.22);
    while (low>b-h*.44 && !ink(u,low)) low--;
    if (ink(u,low)) rim.push(low);
  }
  if (cap.length<w*.63 || rim.length<w*.62) return;
  const top=median(cap.map(c=>c.top)),inner=median(cap.map(c=>c.end));
  const bottom=median(rim),lid=inner-top;
  if (lid<3 || inner>=bottom-5 || Math.abs(inner-t)>w*.16 ||
      cap.filter(c=>Math.abs(c.top-top)<=2).length<w*.6) return;
  const cheek=4*((bottom+6)*width+x);
  if (pixels[cheek+3]<230 || ink(x,bottom+6)) return;
  const skin=[0,1,2].map(k=>pixels[cheek+k]/255);
  const columns=[];
  let white=0;
  for (const side of [-1,1]) {
    let last=bottom;
    for (let d=side<0?0:1;d<w;d++) {
      const u=x+d*side;
      if ((u>>9)!==(x>>9)) return;
      let low=last+2;
      while (low>=Math.max(inner,last-4) && !ink(u,low)) low--;
      if (!ink(u,low) || low<=inner || !ink(u,top+(lid>>1))) break;
      last=low;
      const middle=Math.round((inner+low)*.5);
      if (mask[middle*width+u]===1) white++;
      if (d>w*.46 && ink(u,middle) && ink(u,inner+1)) break;
      // Preserve a fringe that continues above the lash or beyond the
      // lower rim. The iris never borrows ink from a neighbouring lock.
      let edge=low;
      while (edge>middle && ink(u,edge-1)) edge--;
      columns.push({u,top:top-1,bottom:edge+1,cut:top-2,stop:low+3});
    }
  }
  if (white<2 || columns.length<w*.93) return;
  const left=Math.min(...columns.map(c=>c.u)),right=Math.max(...columns.map(c=>c.u));
  for (const side of [-1,1]) {
    const end=side<0?left:right;
    const boundary=y=>{
      for (let d=Math.floor(w*.22);d<w;d++) if (ink(x+side*d,y)) return d;
    };
    const near=boundary(top-3), far=boundary(top-8);
    const slope=Math.max(.15,Math.min(1.25,(near-far)/5));
    for (const c of columns) {
      const d=(c.u-x)*side;
      if (d<0) continue;
      if (d>=near && Number.isFinite(slope)) {
        c.cut=Math.min(inner,Math.max(top-2,Math.round(top-3+(d-near+1)/slope)));
      }
    }
    // Trace the continuous hair outline from outside the eye inwards.
    // The bottom of a joined stroke belongs to the lock, not the iris.
    const outside=end+side;
    let line=bottom+2;
    while (line>inner && !ink(outside,line)) line--;
    if (line<=inner || ![1,2,3,4,5].some(d=>mask[(line+d)*width+outside]===1 ||
        mask[(line-d)*width+outside]===1)) continue;
    for (let i=0;i<w*.45;i++) {
      const u=end-side*i,c=columns.find(c=>c.u===u);
      if (!c) break;
      let v=line+2;
      while (v>=line && !ink(u,v)) v--;
      if (v<line) break;
      line=v;
      const hairWidth=Math.min(4,Math.round(lid*.44));
      c.stop=Math.min(c.stop,line-hairWidth+1);
    }
  }
  // A lash tip over a light lock has the same background immediately
  // above and below it. Keep the continuous dark hair boundary intact.
  for (const side of [-1,1]) {
    const end=side<0?left:right;
    for (let d=1;d<w*.6;d++) {
      const u=end+d*side;
      if ((u>>9)!==(x>>9)) break;
      let y=top-2;
      while (y<inner && !ink(u,y)) y++;
      if (y>=inner) {
        if (columns.at(-1).corner && mask[(top-3)*width+u]===1 && mask[(inner+1)*width+u]===1) {
          const k=4*((top-3)*width+u);
          columns.push({u,top:top-1,cut:top-3,stop:inner,bottom:inner,corner:1,fill:[0,1,2].map(i=>pixels[k+i]/255)});
        }
        break;
      }
      let v=y;
      while (v<inner+3 && ink(u,v)) v++;
      if (mask[(y-2)*width+u]!==1 || mask[(v+2)*width+u]!==1 || v>=inner+3) continue;
      const k=4*((y-2)*width+u);
      columns.push({u,top:y-2,cut:y-3,stop:v+2,bottom:v,corner:1,fill:[0,1,2].map(i=>pixels[k+i]/255)});
    }
  }
  const outline={columns,skin,lid:lid+1,edge:2,height:bottom-top,left,right,ink:[x+.5,top+lid*.5]};
  return {x,y:(inner+bottom)/2,size:right-left+1,iris:w,score:w*h,outline};
}

export function eyeProfile(pixels) {
  if (!(pixels instanceof Uint8ClampedArray) || pixels.length!==width*eyeRows*4) return null;
  const mask=new Uint8Array(width*eyeRows),pigment=new Uint8Array(mask.length);
  for (let i=0;i<mask.length;i++) {
    const k=4*i;
    if (pixels[k+3]<230) continue;
    const r=pixels[k],g=pixels[k+1],b=pixels[k+2];
    const hi=Math.max(r,g,b),lo=Math.min(r,g,b);
    if (hi-lo>96) pigment[i]=1;
    mask[i]=hi<100?2:lo>179 && hi-lo<43?1:hi-lo>54 || hi<165?3:4;
  }
  // Four short rows: lids, skin, gaze limits and foreground clipping.
  const data=new Float32Array(width*4*4);
  let found=false;
  for (let start=0;start<width;start+=512) {
    const eyes=candidates(mask,start).sort((a,b)=>b.score-a.score).slice(0,8)
      .map(e=>({...e,outline:trace(pixels,mask,e)})).filter(e=>e.outline);
    const half=islands(pigment,start).map(e=>halfEye(pixels,mask,pigment,e)).filter(Boolean);
    let pair,score=0;
    for (const group of [eyes,half]) for (const a of group) for (const b of group) {
      const dx=b.x-a.x;
      if (Math.min(a.iris,b.iris)<.65*Math.max(a.iris,b.iris)) continue;
      if (dx<1.28*Math.max(a.size,b.size) || dx>4.5*Math.min(a.size,b.size) ||
          Math.abs(a.y-b.y)>dx*.45 || Math.min(a.size,b.size)<.6*Math.max(a.size,b.size)) continue;
      const rank=Math.sqrt(a.score*b.score);
      if (rank>score) {score=rank;pair=[a,b];}
    }
    if (!pair && eyes.length) {
      const other=partner(pixels,mask,start,eyes[0]);
      if (other) pair=[eyes[0],{...other,outline:trace(pixels,mask,other)}];
    }
    if (!pair) continue;
    const [a,b]=pair.map(e=>e.outline);
    if (!b || Math.min(a.height,b.height)<.65*Math.max(a.height,b.height) ||
        a.skin.some((s,i)=>Math.abs(s-b.skin[i])>.24)) continue;
    for (const e of pair) {
      const {columns,skin,lid,edge,height,left,right}=e.outline;
      const [sampleX,sampleY]=e.outline.ink||[0,0];
      for (const {u,top,bottom,cut,padding,corner=0,stop,fill} of columns) {
        const upper=top+lid,lower=bottom-edge;
        const distance=Math.min(u-left,right-u);
        data.set([top-1,upper,lower,stop??bottom+2+padding],4*u);
        data.set([...(fill||skin),Math.max(0,Math.min(1,distance/6))],4*(u+width));
        data.set([left,right,Math.min(4,e.iris*.14),Math.min(3,height*.1)],4*(u+2*width));
        data.set([cut,corner,sampleX,sampleY],4*(u+3*width));
        found=true;
      }
    }
  }
  return found?data:null;
}
