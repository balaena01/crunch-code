import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args=process.argv.slice(2);
if (!args.length || args.includes('--help')) {
  console.log(`node eye-metrics.mjs BEFORE [AFTER] --rect x,y,w,h [--rect ...]
BEFORE and AFTER: PNG files or capture directories.
RGB boxes (inclusive, hex): --white e6e6e6-ffffff --iris 0080a0-5fe0ff --fringe 605080-a09fd0
Output: pixels, islands, x/y bounds, height, mean X, contacts and blink shrink.`);
  process.exit(args.length?0:1);
}
const {decodePNG}=await import(pathToFileURL(path.resolve('scripts/lib/png.mjs')));
const files=[], rects=[];
const colors={white:'e6e6e6-ffffff',iris:'0080a0-5fe0ff',fringe:'605080-a09fd0'};
while (args.length) {
  const arg=args.shift();
  if (arg==='--rect') {
    const value=args.shift();
    if (!/^\d+,\d+,\d+,\d+$/.test(value)) throw Error('Expected x,y,w,h');
    rects.push(value.split(',').map(Number));
  } else if (arg.startsWith('--') && Object.hasOwn(colors,arg.slice(2))) colors[arg.slice(2)]=args.shift();
  else files.push(arg);
}
if (!rects.length || ![1,2].includes(files.length)) throw Error('Check --help');
const boxes=Object.values(colors).map(value=>{
  if (!/^[\da-f]{6}-[\da-f]{6}$/i.test(value)) throw Error('Expected RRGGBB-RRGGBB');
  const [lo,hi]=value.split('-').map(s=>s.match(/../g).map(v=>parseInt(v,16)));
  if (lo.some((v,i)=>v>hi[i])) throw Error('Reversed RGB range');
  return {lo,hi};
});
for (const [i,a] of boxes.entries()) for (const b of boxes.slice(i+1))
  if (a.lo.every((v,k)=>v<=b.hi[k] && b.lo[k]<=a.hi[k])) throw Error('Overlapping RGB ranges');

function measure({width,height,data},[x,y,w,h]) {
  if (!w || !h || x+w>width || y+h>height) throw Error('Rectangle outside PNG');
  const stride=w+2, mask=new Uint8Array(stride*(h+2));
  const steps=[1,-1,stride,-stride];
  const stats=boxes.map(()=>({n:0,islands:0,x0:width,x1:0,y0:height,y1:0,sum:0}));
  for (let j=0;j<h;j++) for (let i=0;i<w;i++) {
    const X=x+i,Y=y+j,k=4*(Y*width+X);
    if (data[k+3]<230) continue;
    const c=boxes.findIndex(({lo,hi})=>lo.every((v,t)=>v<=data[k+t] && data[k+t]<=hi[t]));
    if (c<0) continue;
    mask[(j+1)*stride+i+1]=c+1;
    const s=stats[c];
    s.n++;
    s.sum+=X;
    s.x0=Math.min(s.x0,X); s.x1=Math.max(s.x1,X);
    s.y0=Math.min(s.y0,Y); s.y1=Math.max(s.y1,Y);
  }
  const seen=new Uint8Array(mask.length);
  let contacts=0;
  for (let p=0;p<mask.length;p++) {
    const c=mask[p];
    if (c===1 && steps.some(d=>mask[p+d]===3)) contacts++;
    if (!c || seen[p]) continue;
    stats[c-1].islands++;
    const stack=[p];
    seen[p]=1;
    while (stack.length) {
      const q=stack.pop();
      for (const d of steps) if (!seen[q+d] && mask[q+d]===c) {
        seen[q+d]=1;
        stack.push(q+d);
      }
    }
  }
  const [white,iris]=stats;
  const open=Math.max(0,Math.max(white.y1,iris.y1)-Math.min(white.y0,iris.y0)+1);
  return {stats,contacts,open};
}

const poses=fs.statSync(files[0]).isDirectory()?['art','base','left','right','blink']:['png'];
let size;
const runs=files.map(file=>Object.fromEntries(poses.map(pose=>{
  const img=decodePNG(fs.readFileSync(pose==='png'?file:path.join(file,pose+'.png')));
  size??=[img.width,img.height];
  if (img.width!==size[0] || img.height!==size[1]) throw Error('PNG dimensions differ');
  return [pose,rects.map(r=>measure(img,r))];
})));
const pair=a=>a.join(' → ');
const verdict=a=>pair(a)+(a.length===2?(a[0]===a[1]?' SAME':' DIFF'):'');
for (const [i,r] of rects.entries()) {
  console.log('rect '+r+' | '+size.join('x'));
  console.log('|pose|mask|pixels|islands|X|Y|height|mean X|\n|---|---|---|---|---|---|---|---|');
  for (const pose of poses) {
    const samples=runs.map(run=>run[pose][i]);
    for (const [k,name] of Object.keys(colors).entries()) {
      const values=samples.map(({stats})=>{
        const {n,islands,x0,x1,y0,y1,sum}=stats[k];
        return n?[n,islands,x0+'..'+x1,y0+'..'+y1,y1-y0+1,(sum/n).toFixed(2)]:[0,0,'-','-',0,'-'];
      });
      console.log('|'+[pose,name,...values[0].map((_,j)=>pair(values.map(v=>v[j])))].join('|')+'|');
    }
  }
  console.log('\n|pose|contacts|open height|\n|---|---|---|');
  for (const p of poses) console.log('|'+p+'|'+verdict(runs.map(run=>run[p][i].contacts))+'|'+pair(runs.map(run=>run[p][i].open))+'|');
  if (poses.includes('blink')) console.log('\nblink shrink '+verdict(runs.map(run=>{
    const base=run.base[i].open;
    return !base?'N/A':run.blink[i].open<base?'YES':'NO';
  })));
  console.log();
}
