// Only used with testserver.mjs and the fake drawing CLI.
import assert from 'node:assert/strict';
import { drawAsset } from '../fixtures/fake-draw.mjs';
import { decodePNG, encodePNG } from '../../server/characters/png.js';
import { crop } from '../../server/characters/sheets.js';
import { hostFrames } from '../../web/js/ultimate/host.js';

// Read the lettering printed on the 3D plaques, not the hidden 2D controls.
export async function checkDealerNames({E,wait},name) {
  assert.equal(await E("document.querySelector('.ult-name b').textContent"),name);
  await E(`(async()=>{
    const {Games}=await import('/js/ultimate/games.js');
    const original=Games.prototype.rebuild;
    window.restoreDealer=()=>{Games.prototype.rebuild=original;delete window.printedDealer;delete window.restoreDealer};
    Games.prototype.rebuild=function(...args){
      const proto=CanvasRenderingContext2D.prototype,print=proto.fillText;
      const lines=[];
      proto.fillText=function(text,...rest){lines.push(text);return print.call(this,text,...rest)};
      try {return original.apply(this,args)}
      finally {
        proto.fillText=print;
        if (lines.length && this.casino.mode===this.view && !this.locked && this.controls.querySelector('.cz-stake') && !this.controls.querySelector('.cz-note')?.textContent)
          window.printedDealer={view:this.view,lines,rules:this.rules()};
      }
    };
  })()`);
  try {
    for(const view of ['holdem','double']) {
      await E(`window.printedDealer=null;document.querySelector('#ult-ui [data-action="${view}"]').click()`);
      await wait(`window.printedDealer?.view==='${view}'`,view+' lettering');
      const {lines,rules}=await E('printedDealer');
      if(view==='holdem') {
        assert(rules[0].includes(name) && rules[2].includes(name),'host in poker rules');
        assert(lines.includes(rules[0]),'host on BUY-IN sign');
      } else assert(lines.includes(name) && lines.some(s=>s.startsWith(name+' ')),'host on both double-up signs');
      await E("document.querySelector('.ult-home').click()");
      await wait("document.documentElement.dataset.tavern==='desk'",'back from table');
    }
  } finally { await E('restoreDealer()'); }
}

export async function checkWorkshop({page,phone,flat,E,click,shot,sleep,action,mode,wait,q,send}) {
  const {character}=await send('POST','/api/characters',{name:'Lumen',romaji:'Lumen'});
  const path='/api/characters/'+character.id;
  const get=()=>send('GET',path);
  const faces=async()=>{
    const {files}=await send('GET',path+'/export?full=1');
    const key=Object.keys(files).find(f=>/^raw\/portrait(?:-v\d+)?\.png$/.test(f));
    const img=decodePNG(Buffer.from(files[key],'base64'));
    return Array.from({length:9},(_,i)=>encodePNG(crop(img,i,{cols:3,rows:3})));
  };
  const dataUrl='data:image/png;base64,'+drawAsset('cutin-go').toString('base64');
  // A single existing cut-in must also enable the host workflow on mobile.
  if (phone) await send('POST',path+'/art',{asset:'cutin-win',dataUrl});
  else await send('POST',path+'/refs',{name:'art.png',dataUrl});
  const host='[data-asset="host-take"]';
  const visible=(sel)=>wait(q(sel),'visible '+sel,40000);
  const fits=async name=>{
    await sleep(350);
    await shot(name);
    const sizes=await E(`['#studio','.st-card','.st-review','.st-plan'].map(s=>{const e=document.querySelector(s);return [s,e?.clientWidth,e?.scrollWidth]})`);
    for (const [selector,w,full] of sizes) assert(w>0 && full<=w+2,'overflow '+selector+' '+JSON.stringify(sizes));
  };
  try {
    await action('guild');
    await click('.gd-tab[data-id="characters"]');
    await click('#guild [data-character="lumen"] .gd-char-acts button:first-child');
    await mode('log');
    await visible('#studio .st-mode[data-mode="ultimate"][aria-pressed="true"]');
    await fits('studio-start');
    await click('.st-fold');
    assert.equal(await E(q('.st-modes')),null);
    await click('.st-fold');
    await visible('.st-modes');
    await click('#studio .st-generate:enabled');
    await visible('#studio .st-apply:enabled');
    const d=await get();
    assert.equal(d.drawn,phone?1:0);
    assert.equal(d.imported,!!phone);
    if (phone) assert.equal(d.refs,0);
    assert.equal(d.hostDrawn,3);
    assert(d.ultimate);
    // The fixture has two solid squares for eyes, with no pupils or whites.
    assert(d.hostRaws.every(r=>r.history.length===1 && r.blink===false &&
      r.wrong?.length===1 && r.wrong[0].startsWith('EYES. WRONG')));
    assert.equal(await E("document.querySelectorAll('#studio .st-poses .st-cell.warn').length"),3);
    await E(q(host)+'.scrollIntoView({block:"center"})');
    await fits('studio-poses');
    await click('#studio .st-apply');
    await visible('#ult-room[data-custom-host],.ult-flat > div.custom');
    if (!flat) await visible('#ult-room[data-renderer="webgl2"][data-custom-host]');
    assert.equal(await E(q('.ult-name b')+'.textContent'),'Lumen');
    if (!flat) {
      await click('.st-play');
      await visible('#ult-room[data-gesture="take"]');
      await visible('#ult-room[data-gesture="give"]');
      await shot('studio-handoff');
      if (phone) {
        await action('resume');
        await mode('log');
      }
    }
    await E(`(() => {
      const n=document.querySelector('${host} .st-note');
      n.value='Raise one hand';
      n.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await click('.st-selected:enabled');
    await visible(host+' .st-history');
    const revised=await get();
    assert.deepEqual(revised.hostRaws.map(r=>r.history.length),[1,2,1]);
    await E(`(()=>{const s=document.querySelector('${host} select');s.selectedIndex=1;s.dispatchEvent(new Event('change'))})()`);
    await click(host+' .st-restore:enabled');
    await wait(q(host+' .st-history select')+'?.options.length===3','restore previous version');
    const restored=await get();
    assert.deepEqual(restored.hostRaws.map(r=>r.history.length),[1,3,1]);
    await fits('studio-history');
    await click('.st-mode[data-mode="2d"]');
    await visible('.st-jump');
    await fits('studio-pixels');
    await click('.st-generate:enabled');
    await visible('.st-pixels [data-asset="portrait"] img');
    await wait(q('.st-card:not(.busy)'),'drawing finished');
    const pixels=await get();
    assert.equal(pixels.drawn,13);
    assert.equal(pixels.raws.find(r=>r.asset==='cutin-win').history.length,1);
    assert(pixels.hasArena && pixels.portrait && pixels.cutin);
    assert.equal(pixels.ultimate,restored.ultimate);
    assert.deepEqual(pixels.raws.filter(r=>r.wrong?.length).map(r=>r.asset),['cutin-go']);
    await click('.st-jump');
    await fits('studio-review');
    await click('.st-review .st-select button:nth-child(2)');
    await click('.st-review .st-selected:enabled');
    await visible('[data-asset="cutin-go"] .st-history');
    assert.deepEqual((await get()).raws.filter(r=>r.history.length>1).map(r=>r.asset),['cutin-go']);
    const portrait='[data-asset="portrait"]';
    const frame=portrait+' .st-frame-tools';
    await click(frame+' summary');
    const original=await faces();
    await click(frame+' .st-tile:nth-child(2)');
    assert.equal(await E(q(frame+' .st-frame')+'.value'),'2');
    await click(frame+' .st-frame-draw:enabled');
    await wait(q(portrait+' .st-history select')+'?.options.length===2','redraw only the blink',30000);
    const fixed=await faces();
    assert(original.every((part,i)=>part.equals(fixed[i])===(i!==1)),'only the blink changed');
    await visible(frame+' .st-tile:nth-child(2)[aria-pressed="true"]');
    const useFrame=async()=>{
      await E(`(async()=>{
        const box=${q(frame)};
        box.querySelector('select').value='2';
        box.querySelector('select').dispatchEvent(new Event('change'));
        const file=box.querySelector('input[type=file]');
        const dt=new DataTransfer();
        const blob=await (await fetch('/icons/icon-192.png')).blob();
        dt.items.add(new File([blob],'blink.png',{type:'image/png'}));
        file.files=dt.files;
        file.dispatchEvent(new Event('change'));
      })()`);
    };
    await useFrame();
    await wait(q(portrait+' .st-history select')+'?.options.length===3','replace the blink');
    assert.equal(await E(q(frame+' .st-frame')+'.value'),'2');
    await click(frame+' .st-frame-restore:enabled');
    await wait(q(portrait+' .st-history select')+'?.options.length===4','restore one expression');
    const recovered=await faces();
    assert(fixed.every((part,i)=>part.equals(recovered[i])),'the previous blink is restored');
    await E(q(frame)+'.scrollIntoView({block:"end"})');
    await fits('studio-frame');
    if (phone) {
      await page.send('Emulation.setDeviceMetricsOverride',{width:320,height:568,mobile:true,deviceScaleFactor:1});
      await E(q(frame)+'.scrollIntoView({block:"end"})');
      await fits('studio-frame-320');
      assert(await E(q(frame+' .st-frame-restore')+'.offsetWidth>112 && '+q(frame+' .st-frame')+'.offsetWidth>80'),'full-width frame controls on narrow phones');
      await page.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,mobile:true,deviceScaleFactor:2});
      await sleep(350);
    }
    // Test the sheet picker and a live texture change with fine outlines.
    // Use the bundled art, whose source columns have different widths.
    await click('.st-mode[data-mode="ultimate"]');
    const previous=(await get()).ultimate;
    await E(`(async()=>{
      performance.setResourceTimingBufferSize(3000);
      const image=new Image();
      image.src='/assets/ultimate/kujira.webp';
      await image.decode();
      const c=document.createElement('canvas');
      c.width=1536;c.height=1024;
      const ctx=c.getContext('2d');
      for(const [i,{left,right}] of ${JSON.stringify(hostFrames)}.entries()){
        const w=right-left,scale=Math.min(1,506/w);
        ctx.drawImage(image,left,0,w,1024,512*i+(512-scale*w)/2,0,scale*w,1024*scale);
      }
      const file=${q('.st-plan input[type=file]')};
      const dt=new DataTransfer();
      dt.items.add(new File([await new Promise(res=>c.toBlob(res))],'poses.png',{type:'image/png'}));
      file.files=dt.files;
      file.dispatchEvent(new Event('change'));
    })()`);
    await wait(q('[data-asset="host-idle"] .st-history select')+'?.options.length===2','upload the whole strip');
    const live=await get();
    assert.notEqual(live.ultimate,previous);
    assert.deepEqual(live.hostRaws.map(r=>r.history.length),[2,4,2]);
    assert.equal(live.drawn,13);
    await wait(`performance.getEntriesByType('resource').some(e=>e.name.endsWith(${JSON.stringify(live.ultimate)}))`,'load the changed host');
    // The built-in report pose already holds an envelope.
    const embedded='[data-asset="host-give"] .st-embedded input';
    await click(embedded);
    await wait(q(embedded+':checked:enabled'),'save the drawn report');
    const configured=await get();
    assert.equal(configured.hostProps.report,true);
    assert(!configured.hostProps.ticket);
    assert.equal(configured.ultimate,live.ultimate,'prop settings cost no new image');
    assert.equal((await send('GET',path+'/export')).sheet.hostProps.report,true);
    if(!flat) {
      await click('.st-play');
      await visible('#ult-room[data-gesture="take"]');
      if(phone) {
        assert(await E(q('#ult-room')+'.hasAttribute("data-host-preview") && !'+q('.ult-name')+'.offsetWidth'),'the nameplate clears the handoff');
      }
      await shot('studio-take');
      await visible('#ult-room[data-gesture="give"]');
      await shot('studio-give');
      if(phone) {
        await action('resume');
        await mode('log');
        await wait(q('.ult-home')+'.getBoundingClientRect().left>=0','finish sliding back to the workshop');
        assert(!await E(q('#ult-room')+'.hasAttribute("data-host-preview")'),'leaving the desk ends preview framing');
      }
    }
    await action('back');
    await mode('desk');
    await sleep(950);
    await shot('studio-host');
    if (!flat) await checkDealerNames({E,wait},'Lumen');
    await action('guild');
    await click('.gd-tab[data-id="characters"]');
    await visible('.gd-host-art');
    await shot('studio-guild');
    await click('.gd-char[data-character="kujira"] .gd-use-host:enabled');
    await wait('!'+q('#ult-room[data-custom-host],.ult-flat > div.custom'),'restore built-in host');
    assert.equal(await E('document.querySelectorAll(".gd-char.mascot").length'),1);
    console.log('ok   studio '+(phone?'phone':'desktop')+' • host, selective redraw and restore, compact 2D, guild reset');
  } catch (err) {
    await shot('studio-error');
    const d=await get();
    console.log('studio state',JSON.stringify({drawn:d.drawn,hosts:d.hostDrawn,active:await E('document.documentElement.dataset.tavern'),ready:!!d.ultimate}));
    throw err;
  }
}
