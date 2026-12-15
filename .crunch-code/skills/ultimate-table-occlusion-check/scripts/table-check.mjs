import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const { values: opt } = parseArgs({options:{
  help:{type:'boolean'}, test:{type:'boolean'}, scratch:{type:'string'},
  before:{type:'string'}, shots:{type:'boolean'}, bar:{type:'boolean'}
}});
const load = name => import(pathToFileURL(resolve('scripts/lib', name+'.mjs')));
const sleep = ms => new Promise(r => setTimeout(r,ms));
const round = n => Number(n.toFixed(2));
function issues({eyes, chin, top, sign, clip}) {
  const points=[...eyes,chin], xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
  const hits=Math.max(...xs)>=sign.left && Math.min(...xs)<=sign.right &&
    Math.max(...ys)>=sign.top && Math.min(...ys)<=sign.bottom;
  return [...(hits ? ['sign'] : []), ...(top[1] < clip ? ['top'] : [])];
}

// Observe the actual rear plaque as the game builds its tray.
async function watch() {
  const {Games} = await import('/js/ultimate/games.js');
  const {Piece} = await import('/js/ultimate/game-parts.js');
  const rebuild = Games.prototype.rebuild, box = Piece.prototype.box;
  Games.prototype.rebuild = function(...args) {
    window.tray = this;
    this.plate = null;
    return rebuild.apply(this,args);
  };
  Piece.prototype.box = function(pos,size,mat,rot) {
    if (window.tray && pos[2]<.15 && pos[1]>.04 && size[0]>.25 &&
        rot?.[0]<0 && size[0]>(tray.plate?.size[0] || 0)) tray.plate={pos,size,rot};
    return box.apply(this,arguments);
  };
  document.querySelector('#ult-ui [data-action="holdem"]').click();
}

function measure() {
  const {camera,uniforms,kit,plate} = window.tray;
  const {x,y,width,height} = document.querySelector('#ult-room canvas').getBoundingClientRect();
  const project = p => {
    p.project(camera);
    return [x+(1+p.x)*width/2,y+(1-p.y)*height/2];
  };
  const dealer = uniforms.dealer.value;
  const at = (dx,h) => project(dealer.clone().set(dealer.x+dx,dealer.y+h,dealer.z));
  const corners=[];
  for (const i of [-.5,.5]) for (const j of [-.5,.5]) for (const k of [-.5,.5]) {
    const p=dealer.clone().set(i*plate.size[0],j*plate.size[1],k*plate.size[2]);
    p.applyEuler(camera.rotation.clone().set(...plate.rot)).add(dealer.clone().fromArray(plate.pos));
    corners.push(project(kit.group.localToWorld(p)));
  }
  const xs=corners.map(p=>p[0]), ys=corners.map(p=>p[1]);
  // Approximate the default standing sprite at rest, including the hair curl.
  return {eyes:[at(-.052,1.4),at(.052,1.4)],chin:at(0,1.34),top:at(.03,1.69),
    clip:Math.max(0,y),sign:{left:Math.min(...xs),right:Math.max(...xs),top:Math.min(...ys),bottom:Math.max(...ys)},
    pitch:camera.rotation.x};
}

// Capture the two printed faces before the plinth is batched into a mesh.
async function watchBar(){
  const {Games}=await import('/js/ultimate/games.js');
  const {Turntable}=await import('/js/ultimate/turntable.js');
  const {Piece}=await import('/js/ultimate/game-parts.js');
  const {meterPrint}=await import('/js/ultimate/record-print.js');
  window.faces=[];
  const face=Piece.prototype.face;
  Piece.prototype.face=function(pos,w,h,rot,art){
    if(art===meterPrint) window.faces.push({pos,w,h,rot});
    return face.apply(this,arguments);
  };
  for(const [type,key] of [[Games,'tray'],[Turntable,'player']]){
    const animate=type.prototype.animate;
    type.prototype.animate=function(...args){
      window[key]=this;
      return animate.apply(this,args);
    };
  }
}

function barRects(){
  const {camera,canvas}=window.tray;
  const {arm,base}=window.player;
  const {x,y,width,height}=canvas.getBoundingClientRect();
  const v=(...xyz)=>camera.position.clone().set(...xyz);
  function rect(points){
    const xs=[],ys=[];
    for(const p of points){
      p.project(camera);
      if(!(Math.abs(p.z)<=1)) throw Error('depth');
      xs.push(x+(1+p.x)*width/2);
      ys.push(y+(1-p.y)*height/2);
    }
    return {left:Math.min(...xs),right:Math.max(...xs),top:Math.min(...ys),bottom:Math.max(...ys)};
  }
  // Sample the brass inner rim in industry.js, not the whole canvas.
  const port=rect(Array.from({length:128},(_,i)=>{
    const a=i*Math.PI/64;
    return v(.789*Math.cos(a),1.38+.789*Math.sin(a),-1.86);
  }));
  const pos=arm.geometry.attributes.position;
  const rod=rect(Array.from({length:pos.count},(_,i)=>arm.localToWorld(v(0,0,0).fromBufferAttribute(pos,i))));
  const meters=window.faces.map(({pos,w,h,rot})=>rect([-1,1].flatMap(i=>[-1,1].map(j=>
    base.group.localToWorld(v(i*w/2,j*h/2,0).applyEuler(camera.rotation.clone().set(...[0,1,2].map(k=>rot[k]??0))).add(v(...pos)))))));
  return {port,parts:{rod,meter1:meters[0],meter2:meters[1]},
    view:{left:Math.max(x,0),right:Math.min(x+width,innerWidth),top:Math.max(y,0),bottom:Math.min(y+height,innerHeight)}};
}

function overlap(...boxes){
  return [['left','right'],['top','bottom']].every(([lo,hi])=>
    Math.max(...boxes.map(b=>b[lo]))<Math.min(...boxes.map(b=>b[hi])));
}

function barStats({port,parts,view}){
  const entries=Object.entries(parts);
  assert.deepEqual(entries.map(([name])=>name),['rod','meter1','meter2']);
  for(const b of [view,port,...Object.values(parts)])
    assert([b.left,b.right,b.top,b.bottom].every(Number.isFinite) && overlap(b));
  assert(overlap(view,port));
  return {hits:entries.filter(([,b])=>overlap(view,port,b)).map(([name])=>name),
    outside:entries.filter(([,b])=>!overlap(view,b)).map(([name])=>name)};
}

function verifyPng(file,w,h){
  const data=fs.readFileSync(file);
  assert.equal(data.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(data.toString('ascii',12,16),'IHDR');
  assert.equal(data.readUInt32BE(16),w);
  assert.equal(data.readUInt32BE(20),h);
  assert.equal(data.toString('ascii',data.length-8,data.length-4),'IEND');
}

let stage='arguments';
async function capture(dir, label) {
  const {featureWorld}=await load('feature-world');
  const {startServer,request}=await load('testserver');
  const {launchBrowser,findBrowser}=await load('cdp');
  const cache=join(process.env.LOCALAPPDATA,'ms-playwright');
  const builds=fs.existsSync(cache)?fs.readdirSync(cache).filter(n=>/^chromium_headless_shell-\d+$/.test(n)):[];
  const bin=builds.sort().reverse().map(n=>join(cache,n,'chrome-headless-shell-win64','chrome-headless-shell.exe')).find(p=>fs.existsSync(p)) || findBrowser();
  assert(bin);
  const {world,keep,cleanup}=featureWorld('crunch-table',dir);
  let browser;
  const rows=[];
  try {
    const port=3974;
    stage='mock server';
    await startServer({root:process.cwd(),world,port,keep});
    await request(port,'POST','/api/progress/import',{device:'testultimate01',save:{dopa:100000,lifetime:100000,paid:['test-ultimate']}});
    stage='browser';
    process.env.CHROME_PATH=bin;
    stage=bin.endsWith('headless-shell.exe')?'headless shell':'browser';
    for(const key of ['LOCALAPPDATA','APPDATA']){
      process.env[key]=join(dir,key);
      fs.mkdirSync(process.env[key]);
    }
    browser=await launchBrowser({group:true,profiles:join(dir,'profiles')});
    stage+=' page';
    keep.track(browser.pid,'browser',process.platform!=='win32');
    const page=await browser.page({width:1440,height:900});
    const wait=async (name,expr)=>{
      stage=name;
      for(let i=0;i<150;i++){
        if(await page.eval('!!('+expr+')')) return;
        await sleep(200);
      }
      throw Error();
    };
    await page.send('Page.addScriptToEvaluateOnNewDocument',{source:`
      const originalFetch=window.fetch;
      window.fetch=(u,o)=>new URL(u,location.href).pathname==='/api/tailnet'
        ? Promise.resolve(Response.json({open:false})) : originalFetch(u,o);`});
    stage='navigation';
    await page.go('http://127.0.0.1:'+port+'/?options=visual');
    await wait('options',"document.querySelector('#opt-ultimate')");
    if(opt.bar) await page.eval('('+watchBar+')()');
    await page.eval("document.querySelector('#opt-ultimate').click()");
    await wait('WebGL2',`document.querySelector('#ult-room[data-renderer="webgl2"]') &&
      !document.getElementById('ult-arrival').open && document.documentElement.dataset.tavern==='desk'`);
    if(!opt.bar) await page.eval('('+watch+')()');
    for(const [state,selector] of opt.bar?[['desk']]:[['buy-in','.cz-stake-row .main:enabled'],['hand','.cz-call:enabled']]){
      if(state==='hand') await page.eval("tray.controls.querySelector('.cz-stake-row .main').click()");
      for(const [width,height] of [[1440,900],[390,844],[844,390]]){
        const id=width+'x'+height+'-'+state;
        await page.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        if(opt.bar){
          await wait(id,`window.player?.arm && window.faces.length===2 && window.tray?.camera &&
            !tray.travelling && innerWidth===${width} && innerHeight===${height} &&
            document.documentElement.dataset.tavern==='desk'`);
          await sleep(600);
          const row=await page.eval('('+barRects+')()');
          assert(!page.errors.length);
          const png='barready-'+label+'-'+id+'.png';
          await page.shot(join(dir,png));
          verifyPng(join(dir,png),width,height);
          rows.push({id,...row,...barStats(row),png});
          continue;
        }
        await wait(id,`document.querySelector('#ult-room[data-play="holdem"]:not([data-travelling])') &&
          window.tray?.plate && !tray.dirty && !tray.locked && tray.camera && !tray.travelling &&
          innerWidth===${width} && innerHeight===${height} && tray.controls.querySelector('${selector}')`);
        await sleep(600);
        const row=await page.eval('('+measure+')()');
        assert(!page.errors.length && [row.pitch,row.clip,...row.eyes.flat(),...row.chin,...row.top,...Object.values(row.sign)].every(Number.isFinite));
        const png=opt.shots ? 'table-'+label+'-'+id+'.png' : null;
        if(png){
          await page.shot(join(dir,png));
          verifyPng(join(dir,png),width,height);
        }
        rows.push({id,...row,issues:issues(row),png});
      }
    }
    page.close();
    return rows;
  } finally {
    try { if(browser) { await browser.close(); keep.stop(browser.pid); } }
    finally { await cleanup(); }
  }
}

function compare(row,old) {
  if(row.port){
    const stats=barStats(row), prev=old && barStats(old);
    return {screen:row.id,overlap:(prev?prev.hits.length+' -> ':'')+stats.hits.length,
      hits:stats.hits.join(','),outside:stats.outside.join(','),png:row.png};
  }
  const point=p=>p.map(round).join(',');
  const mid=(r,i)=>(r.eyes[0][i]+r.eyes[1][i])/2;
  return {screen:row.id,dx:old?round(mid(row,0)-mid(old,0)):'-',dy:old?round(mid(row,1)-mid(old,1)):'-',
    pitch:row.pitch.toFixed(4),dPitch:old?(row.pitch-old.pitch).toFixed(4):'-',
    eyes:row.eyes.map(point).join('/'),chin:point(row.chin),top:point(row.top),
    issues:(old?old.issues.length+' -> ':'')+row.issues.length,flags:row.issues.join(','),png:row.png||'-'};
}

async function main(){
  if(opt.help) return console.log('table-check.mjs --scratch <expected absolute path> [--before <before.json>] [--shots | --bar] | --test\n--bar  Desk porthole vs tonearm and two meters, with verified PNGs');
  if(opt.test){
    const r={eyes:[[1,3],[3,3]],chin:[2,5],top:[2,-1],clip:0,sign:{left:1,right:4,top:3,bottom:6},pitch:0,issues:[]};
    assert.deepEqual(issues(r),['sign','top']);
    assert.deepEqual(issues({...r,top:[2,0],sign:{...r.sign,left:4}}),[]);
    assert.deepEqual(issues({...r,top:[2,0],sign:{...r.sign,top:4,bottom:4.5}}),['sign']);
    assert.equal(compare({...r,eyes:[[3,5],[5,5]]},r).dy,2);
    const view={left:0,right:10,top:0,bottom:10};
    const bar={view,port:{...view,right:5},parts:{rod:view,meter1:{...view,left:5},meter2:{...view,left:11,right:12}}};
    assert.deepEqual(barStats(bar),{hits:['rod'],outside:['meter2']});
    assert.equal(compare({...bar,port:view},bar).overlap,'1 -> 2');
    assert.throws(()=>barStats({...bar,parts:{}}));
    return console.log('OK sign top delta bar overlap');
  }
  assert(opt.scratch);
  stage='scratch guard';
  const dir=execFileSync(process.execPath,['.crunch-code/skills/scratch-root-guard/scripts/guard.mjs',
    opt.scratch,'table-check-'+randomUUID()],{encoding:'utf8'}).trim();
  const label=opt.before?'after':'before';
  stage='baseline';
  let base=[];
  if(opt.before){
    const file=fs.realpathSync(opt.before);
    assert(file.startsWith(fs.realpathSync(opt.scratch)+'\\') && /\\table-check-[a-f0-9-]{36}\\before\.json$/.test(file));
    base=JSON.parse(fs.readFileSync(file,'utf8'));
  }
  const rows=await capture(dir,label);
  stage='comparison';
  const report=rows.map(r=>{
    const old=base.find(b=>b.id===r.id);
    assert(!opt.before || old);
    return compare(r,old);
  });
  const out=join(dir,label+'.json');
  fs.writeFileSync(out,JSON.stringify(rows.map((r,i)=>({...r,comparison:report[i]})),null,2),{flag:'wx'});
  console.table(report);
  console.log(out);
}
main().catch(()=>{ console.error('Table check failed at '+stage); process.exitCode=1; });
