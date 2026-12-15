// Browser coverage for shortcuts, context menus and the physical session board.
// The caller supplies the same isolated fixture and CDP driver as the room tests.
import assert from 'node:assert/strict';

// Use the mock GM to exercise real shared items and the original chat's draft.
export async function checkTodoPage({page,phone,E,q,wait,click,shot,visible,mode,swipe,action,send,sleep,keypress}) {
  const readingPage=async selector=>{
    await wait(`!${q('.ult-top')}.getClientRects().length && ${q(selector)}.getBoundingClientRect().top < 10`,
      'the phone uses the menu space for '+selector);
    await visible(selector==='.log-panel'?'.composer .ult-home':'.ult-todo-nav .ult-home');
  };
  const open=async()=>{
    if (phone) {
      await swipe('.log-panel .panel-title','left');
      await mode('todo');
    } else {
      await action('status');
      await click('.qtab[data-tab=todo]');
    }
    await visible('#todo:not([hidden])');
  };
  const resize=async(width,height)=>{
    await page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:width<960,deviceScaleFactor:1});
    await sleep(480);
  };
  await action('resume');
  await mode('log');
  await sleep(460);
  if (phone) await readingPage('.log-panel');
  else await visible('.ult-top');
  const initial=await E('location.hash');
  await click('#input');
  await page.send('Input.insertText',{text:'Draft before swiping'});
  if (phone) {
    await swipe('#transcript','short');
    await mode('log');
  }
  assert(await E(q('#todo')+'.hidden'),'a cancelled swipe keeps the progress tab');
  await open();
  assert.equal((await send('GET','/api/gm')).gm.exists,false,'viewing TODO does not create a GM');
  await visible('#todo .todo-none');
  await keypress('Escape');
  await mode('log');
  await sleep(280);
  const gm=(await send('POST','/api/gm/start',{modelRef:'mock/mock-agent'})).session;
  const route='/api/sessions/'+gm.id;
  const entries=['kind=later text="Check the counter lights and the record player"','kind=ask text="Which record should we play?"'];
  for (const [i,args] of entries.entries()) {
    const content='[gm-todo-add] '+args;
    await send('POST',route+'/turn',{content,display:{text:content}});
    for (let tries=0;;tries++) {
      const d=await send('GET',route);
      if (!d.run && d.turns?.length===i+1) break;
      assert(tries<150,'mock GM completed the TODO item');
      await sleep(100);
    }
  }
  await open();
  const words='.todo-memo:not(.ask) .todo-text', question='.todo-memo.ask .todo-text';
  await wait(q(words),'live TODO item');
  await sleep(250);
  if (phone) assert(await E(`!${q('#toast[data-live]')} || ${q('#toast')}.getBoundingClientRect().bottom<=${q('.ult-todo-page')}.getBoundingClientRect().top`),'notice does not cover TODO');
  await shot('todo-item');
  if (phone) {
    await swipe(words,'short');
    await mode('todo');
    assert(!await E(q('#chips .chip-todo')),'a short swipe does not add a tag');
    await swipe(words,'right');
    await mode('log');
    assert(!await E(q('#chips .chip-todo')),'swiping over an item does not select it');
    await open();
  }
  const toggle=async(sel,on,count,view)=>{
    await click(sel);
    await wait(q(sel+'[aria-pressed="'+on+'"]'),'TODO selection');
    await mode(view);
    await visible('html[data-tavern-status] #todo:not([hidden])');
    assert(await E('document.activeElement!=='+q('#input')),'picking a TODO does not focus the composer');
    assert.equal(await E('document.querySelectorAll("#chips .chip-todo").length'),count);
    assert.equal(await E(q('#input')+'.value'),'Draft before swiping');
  };
  const view=phone?'todo':'log';
  await toggle(words,true,1,view);
  await toggle(question,true,2,view);
  await shot('todo-picked');
  await toggle(question,false,1,view);
  if (phone) await click('.ult-todo-nav [data-action="returnLog"]');
  else await keypress('Escape');
  await mode('log');
  await sleep(280);
  await visible('#chips .chip-todo');
  assert(await E(`(()=>{const button=${q('#chips .chip-todo button')},r=button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()`),'new tag can be removed');
  await shot('todo-draft');
  assert.equal(await E('location.hash'),initial);
  assert.equal(await E(q('#input')+'.value'),'Draft before swiping');
  if (!phone) {
    await action('back');
    await mode('desk');
    await action('status');
    await toggle(question,true,2,'desk');
    await keypress('Escape');
    await action('resume');
    await mode('log');
    await visible('#chips .chip-todo');
    console.log('ok   shared TODO stays open from both the log and desk, including multiple picks and removal');
    return;
  }
  assert(await E(q('#todo')+'.hidden'),'normal session returns to quest log');
  // The phone's regular progress menu is at the desk.
  await action('back');
  await mode('desk');
  await visible('.ult-top');
  await action('status');
  await click('.qtab[data-tab=todo]');
  await toggle(question,true,2,'desk');
  await toggle(question,false,1,'desk');
  await click('.qtab[data-tab=log]');
  await action('status');
  await action('resume');
  await mode('log');
  await sleep(320);
  await open();
  await visible('.todo-memo.picked');
  await resize(320,568);
  await readingPage('.ult-todo-page');
  await visible('.ult-todo-nav .ult-home');
  await visible('.ult-todo-nav [data-action="returnLog"]');
  assert(await E(q('#todo')+'.scrollWidth <= '+q('#todo')+'.clientWidth'),'no horizontal overflow');
  await shot('todo-narrow');
  await resize(568,320);
  await readingPage('.ult-todo-page');
  await visible('.ult-todo-nav');
  await swipe('#todo','up');
  await mode('todo');
  assert(await E(q('#todo')+'.scrollTop>0'),'small landscape TODO scrolls');
  await shot('todo-wide');
  await resize(1280,800);
  await mode('log');
  await visible('.ult-top');
  await visible('#chips .chip-todo');
  await action('status');
  await visible('#quest:not([hidden])');
  await action('status');
  await resize(390,844);
  await open();
  await click('.ult-todo-nav .ult-home');
  await mode('desk');
  await action('resume');
  await mode('log');
  await sleep(320);
  await visible('#chips .chip-todo');
  assert.equal(await E(q('#input')+'.value'),'Draft before swiping');
  assert.equal(await E('location.hash'),initial);
  console.log('ok   shared TODO, cancel, live tag, draft, status tab, small screens and rotation');
}

// Read the texture coordinates used by the actual draw call, in CSS pixels.
export async function checkTitleMotion({E,wait,shot,sleep,page}) {
  await E(`window.readTitle=()=>{
    const t=testBoard.titles,l=t.lines[0],u=t.mesh.geometry.attributes.strip.getX(0);
    return Math.abs(u-l.rest)<1e-6?-1:(u-l.start)/l.step;
  }`);
  await wait('readTitle()>2','automatic movement after the initial pause');
  await shot('board-moving');
  const samples=await E(`(()=>{
    const t=testBoard.titles,l=t.lines[0],end=1.6+l.distance/26;
    const texture=t.material.uniforms.ink.value,version=texture.version;
    const positions=[1,2.6,end+.6,end+2.1,end+1.6+l.distance/52+.1].map(seconds=>{
      t.animate(l.at+seconds*1000,false,false);
      return readTitle();
    });
    l.at=performance.now()-(end+.1)*1000;
    return {positions,distance:l.distance,cached:texture===t.material.uniforms.ink.value && version===texture.version};
  })()`);
  const {positions,distance,cached}=samples;
  assert(cached,'scrolling does not repaint the title texture');
  const expected=[-1,26,distance,distance-26,-1];
  positions.forEach((x,i)=>assert(Math.abs(x-expected[i])<.1,'phone title timing '+JSON.stringify(samples)));
  await wait('Math.abs(readTitle()-'+distance+')<.1','end of the full session name');
  await shot('board-end');
  const reduce=async value=>page.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value}]});
  await reduce('reduce');
  await wait('!testBoard.titles.mesh','stop on reduced motion');
  await reduce('no-preference');
  await wait('testBoard.titles.lines.length===1','restore the visible title only');
  await sleep(120);
  await E('delete window.readTitle');
  console.log('ok   phone titles, overflow, both pauses and speeds, cached texture, motion preference');
}

// Feed only the isolated page synthetic session metadata. No GM, skill or
// orchestration job is started, and all updates go through the live hub.
export async function checkSessionTags({page,phone,flat,layouts,E,q,wait,click,shot,visible,mode,action,heading,hit,send,sleep}) {
  await E(`(async()=>{
    const {SessionHub}=await import('/js/sessions.js');
    const upsert=SessionHub.prototype.upsert;
    SessionHub.prototype.upsert=function(s) {
      SessionHub.prototype.upsert=upsert;
      window.tagHub=this;
      upsert.call(this,s);
    };
  })()`);
  const create=(title,options)=>send('POST','/api/sessions',{title,...options});
  const audit=await create('窓と照明の確認',{groupName:'桟橋の修理'});
  const group=audit.group;
  const skill=await create('図面を整理する道具',{group});
  const watched=await create('受付カウンターの照明',{group});
  const fourth=await create('図面の確認',{group});
  const previous=await create('航海日誌');
  const update=(id,patch)=>E(`tagHub.upsert({...tagHub.get(${JSON.stringify(id)}),...${JSON.stringify(patch)}})`);
  const select=(cls,id)=>cls+'[data-session-id="'+id+'"]';
  const option=s=>select('.ult-choice',s.id);
  const tab=s=>select('.ult-pin-tab',s.id);
  const note=s=>select('.ult-notes button',s.id);
  const row=s=>select('.sw-row',s.id);
  const tag=(sel,key)=>sel+' [data-tag="'+key+'"]';
  const expect=(sel,key,value)=>wait(q(tag(sel,key))+'?.textContent==='+JSON.stringify(value),sel+' '+value);
  const filter=(selector,value)=>E(`(()=>{const f=${q(selector)};f.value=${JSON.stringify(value)};f.dispatchEvent(new Event('input'));})()`);
  const fits=async(sel,key)=>{
    const result=await E(`(()=>{
      const el=${q(tag(sel,key))};
      if (!el) return false;
      const r=el.getBoundingClientRect(),box=el.parentElement.getBoundingClientRect();
      return r.width>0 && r.height>0 && r.left>=box.left-1 && r.right<=box.right+1 && r.bottom<=box.bottom+1 &&
        el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1;
    })()`);
    assert(result,sel+' '+key+' must fit at '+await E('innerWidth'));
  };
  await wait(`window.tagHub?.get('${previous.id}')`,'test group');
  await action('resume');
  await mode('log');
  await sleep(500);
  const current=await E(q('.ult-current')+'.dataset.sessionId');
  await click('.ult-current');
  await click(option(previous)+' .ult-pick');
  await wait(q(select('.ult-current',previous.id)),'previous session');
  await click('.ult-last');
  await wait(q(select('.ult-current',current)),'return to original session');
  await sleep(450);
  await update(previous.id,{gmWatched:true});
  await update(current,{gmWatched:true});
  await update(audit.id,{kind:'review',permission:'read',review:{state:'running',round:2,maxRounds:4},gmWatched:true});
  await update(skill.id,{kind:'skill',parent:current});
  await update(watched.id,{gmWatched:true,gmBy:{at:1},runKind:'orch'});
  await update(fourth.id,{permission:'read'});
  await expect('.ult-current','gm','GM');
  await expect('.ult-last','gm','GM');
  await click('.ult-current');
  await visible('.ult-quick:not([hidden])');
  for (const [query,s] of [['ＡＵＤＩＴ',audit],['skill',skill],['gm',watched]]) {
    await filter('.ult-find',query);
    await wait(q(option(s)),'tag search in collapsed group '+query);
    assert(!await E(q(option(fourth))),'nonmatching sessions stay out of tag results');
  }
  await filter('.ult-find','');
  await click('.ult-quick-group[data-group-id="'+group+'"]');
  await expect(option(audit),'audit','AUDIT 2/4');
  await expect(option(skill),'skill','SKILL');
  await expect(option(watched),'gm','GM');
  await expect(option(watched),'raid','RAID');
  await expect(option(fourth),'read','READ');
  for (const s of [audit,skill,watched]) await click(option(s)+' .ult-quick-pin');
  await shot('tags-list');
  await click('.ult-dismiss');
  await expect(tab(audit),'audit','AUDIT 2/4');
  await expect(tab(skill),'skill','SKILL');
  await expect(tab(watched),'gm','GM');
  await update(audit.id,{review:{state:'running',round:3,maxRounds:4}});
  await expect(tab(audit),'audit','AUDIT 3/4');
  await shot('tags-pins');
  const sizes=phone && layouts?[[320,568],[568,320],[370,800],[390,844]]:[[await E('innerWidth'),await E('innerHeight')]];
  for (const [width,height] of sizes) {
    if (phone && layouts) {
      await page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:1});
      await sleep(440);
    }
    await fits('.ult-current','gm');
    await fits('.ult-last','gm');
    await fits(tab(audit),'audit');
    await fits(tab(audit),'gm');
    await fits(tab(skill),'skill');
    await fits(tab(watched),'gm');
    await fits(tab(watched),'raid');
    await shot('tags-pins-'+width);
  }
  await update(current,{kind:'review',permission:'read',review:{state:'active',round:2,maxRounds:4}});
  await expect('.ult-current','audit','AUDIT 2/4');
  await visible('.rv-lockbar');
  await visible('.ult-home');
  if (phone) assert(await E(`(()=>{
    const home=${q('.ult-home')},r=home.getBoundingClientRect();
    return r.right < ${q('.rv-lockbar')}.getBoundingClientRect().left &&
      home.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  })()`),'the return key remains clear of the read-only bar');
  await shot('tags-reading');
  await update(current,{kind:'chat',permission:'ask',review:null});
  await wait(q('.rv-lockbar')+'.hidden','normal composer unlocked');
  await click('.ult-current');
  await expect(option(audit),'audit','AUDIT 3/4');
  await click('.ult-all');
  await visible('.sw-card');
  await expect(row(audit),'audit','AUDIT 3/4');
  await fits(row(audit),'audit');
  await fits(row(audit),'gm');
  await fits(row(skill),'skill');
  await shot('tags-all');
  await filter('#switcher .sw-q','skill');
  await wait(q(row(skill))+' && !'+q(row(audit)),'filter full list by tag');
  await click('.sw-close');
  await mode('log');
  await action('back');
  await mode('desk');
  if (!flat) {
    await action('sessions');
    await mode('board');
    await heading(270);
    const jacket='.ult-notes [data-group-id="'+group+'"]';
    await wait(q(jacket)+'?.textContent.includes("AUDIT 3/4")','representative session tags');
    await shot('tags-group');
    await E(`(()=>{
      const proto=CanvasRenderingContext2D.prototype,print=proto.fillText;
      window.stamps=new Set();
      proto.fillText=function(text,...args) {
        if (/^(GM|AUDIT 3\\/4|SKILL|RAID|READ|AUDIT LGTM)$/.test(text)) stamps.add(text);
        return print.call(this,text,...args);
      };
      window.stopCapture=()=>{proto.fillText=print};
    })()`);
    await hit(await E(q(jacket)+'.dataset.note'));
    await wait(q(note(skill))+' && !'+q('.ult-board[data-unfolding]'),'session slips');
    for (const text of ['GM','AUDIT 3/4','SKILL','RAID','READ']) await wait(`stamps.has('${text}')`,'ink '+text);
    await shot('tags-board');
    await update(audit.id,{review:{state:'closed',verdict:'lgtm'}});
    await wait(`stamps.has('AUDIT LGTM')`,'verdict on the open board');
    await E('stopCapture()');
    await update(watched.id,{gmWatched:false,runKind:null});
    await wait('!'+q(note(watched))+'.textContent.includes("GM")','watch removed from slip');
    await expect(tab(audit),'audit','AUDIT LGTM');
    assert(!await E(q(tag(tab(watched),'gm'))),'creator is not an active watch');
    assert(!await E(q(tag(tab(watched),'raid'))),'completed raid');
    await update(audit.id,{archived:true});
    await wait('!'+q(note(audit))+' && !'+q(tab(audit)),'closed audit leaves active tabs and paper');
    await action('back');
    await mode('desk');
    await action('resume');
    await mode('log');
    await click('.ult-current');
    await click('.ult-all');
    await filter('#switcher .sw-q','audit');
    await expect(row(audit),'audit','AUDIT LGTM');
    await fits(row(audit),'audit');
    await shot('tags-archive');
    await click('.sw-close');
  }
  console.log('ok   session tags, live watch, audit progress, skill, search, pins and paper stamps');
}

// A connection may die after HTTP 200, while the LOG body is in flight.
// Exercise the actual pinned tabs, the previous button and the shared loader.
export async function checkHistoryRecovery({E,q,wait,click,shot,visible,mode,action,send,sleep,page}) {
  const a=await send('POST','/api/sessions',{title:'灯台の点検'});
  const b=await send('POST','/api/sessions',{title:'港の修理'});
  const pin=s=>'.ult-pin-tab[data-session-id="'+s.id+'"]';
  const pick=s=>'.ult-choice[data-session-id="'+s.id+'"] .ult-quick-pin';
  const member=s=>q('.ult-current')+'.dataset.sessionId==='+JSON.stringify(s.id);
  const log=q('#transcript');
  const settled=(s,label)=>wait(member(s)+' && '+log+'.textContent.includes('+JSON.stringify(label)+') && '+
    q('#transcript .msg.ai')+'?.textContent.includes("Ready") && '+
    q('#log-conn')+'.hidden && !'+log+'.hasAttribute("aria-busy")','LOG for '+label,6500);
  await action('resume');
  await mode('log');
  await sleep(360);
  await click('.ult-current');
  for (const s of [a,b]) await click(pick(s));
  await click('.ult-dismiss');
  await E(`(async()=>{
    const {Transcript}=await import('/js/transcript.js');
    const fetch=window.fetch.bind(window), labels={${JSON.stringify(a.id)}:'LIGHTHOUSE',${JSON.stringify(b.id)}:'HARBOUR'};
    const h=window.historyTest={next:[],release:[],limits:[],monitorReads:0};
    const turn=(id,text,now=Date.now())=>({id,display:{text},startedAt:now-500,endedAt:now,
      outcome:'ok',events:[{type:'text.delta',text:'Ready',t:now}]});
    window.fetch=async (url,init={})=>{
      const path=new URL(url,location.href);
      if (path.pathname==='/api/monitor') h.monitorReads++;
      const parts=path.pathname.split('/'),id=parts.at(-1);
      if (id==='turns' && labels[parts.at(-2)] && path.searchParams.get('before')==='1') {
        return new Response(JSON.stringify({turns:[turn('earlier','EARLIER',Date.now()-1500)],from:0}));
      }
      if (!labels[id] || !path.searchParams.has('lean') || !path.searchParams.has('last')) return fetch(url,init);
      const fault=h.next.shift();
      h.limits.push(Number(path.searchParams.get('last')));
      const response=await fetch(url,init);
      const data=await response.json();
      data.turns=[turn('demo-turn',labels[id])];
      data.turnsFrom=fault==='paged'?1:0;
      data.session.turns=data.turnsTotal=data.turnsFrom+1;
      if (fault==='cut') return new Response('{"session":',{status:200});
      if (fault==='stalled') {
        // Headers arrive. The body never finishes until the request timeout aborts it.
        return new Response(new ReadableStream({start(controller) {
          init.signal.addEventListener('abort',()=>{
            h.timedOut=true;
            controller.error(new DOMException('Timeout','AbortError'));
          },{once:true});
        }}));
      }
      if (fault==='wrong') data.session.id='unrelated';
      if (fault==='hold') {
        await new Promise(done=>h.release.push(done));
        data.turns[0].display.text='STALE';
      }
      if (fault==='wait') await new Promise(done=>h.release.push(done));
      if (fault==='late-error') {
        await new Promise(done=>h.release.push(done));
        throw new DOMException('cancelled','AbortError');
      }
      if (fault==='paint') {
        const add=Transcript.prototype.addUser;
        Transcript.prototype.addUser=function(...args) {
          Transcript.prototype.addUser=add;
          throw new Error('test paint failure');
        };
      }
      return new Response(JSON.stringify(data),{status:200});
    };
  })()`);
  await click(pin(a));
  await settled(a,'LIGHTHOUSE');
  await click('#input');
  await page.send('Input.insertText',{text:'Draft alpha'});
  await E("historyTest.next.push('cut')");
  await click(pin(b));
  await wait(q('#log-conn')+'.hidden===false','retry notice',1400);
  await visible('#log-conn button');
  await shot('history-interrupted');
  await settled(b,'HARBOUR');
  assert.deepEqual(await E('historyTest.limits.slice(-2)'),[3,1],'retry only the latest turn');
  assert(!await E(log+'.textContent.includes("LIGHTHOUSE")'),'no previous LOG after retry');
  console.log('ok   session recovery after a truncated HTTP 200, monitor requests during switch:',await E('historyTest.monitorReads'));
  await E("historyTest.next.push('hold','wait')");
  await click('.ult-last');
  await wait('historyTest.release.length===1','first held request');
  await click(pin(b));
  await wait('historyTest.release.length===2','second held request');
  await click(pin(a));
  await settled(a,'LIGHTHOUSE');
  await E('historyTest.release.splice(0).forEach(done=>done())');
  await sleep(340);
  assert(await E(log+'.textContent.includes("LIGHTHOUSE") && !'+log+'.textContent.match(/STALE|HARBOUR/)'),'stale data ignored');
  assert.equal(await E(q('#input')+'.value'),'Draft alpha');
  await E("historyTest.next.push('wrong','paint')");
  await click(pin(b));
  await settled(b,'HARBOUR');
  await shot('history-recovered');
  console.log('ok   A/B/A, late responses, draft, wrong session and interrupted render');
  await E("historyTest.next.push('late-error','wait')");
  await click(pin(a));
  await wait('historyTest.release.length===1','first pending request');
  const reload='.history-opening button:not([hidden])';
  await wait(q(reload),'manual retry',4500);
  await visible(reload);
  await shot('history-pending');
  await click(reload);
  await wait('historyTest.release.length===2','manual retry in flight');
  assert.deepEqual(await E('historyTest.limits.slice(-2)'),[3,1],'manual retry requests only the latest turn');
  const count=await E('historyTest.limits.length');
  await E('historyTest.release.shift()()');
  await sleep(150);
  await E("document.dispatchEvent(new Event('visibilitychange'))");
  await sleep(290);
  assert.equal(await E('historyTest.limits.length'),count,'a stale abort must not unlock the newer request on resume');
  assert(await E(log+'.getAttribute("aria-busy")==="true" && '+q('#log-conn')+'.hidden'),'pending UI belongs to latest request');
  await E('historyTest.release.shift()()');
  await settled(a,'LIGHTHOUSE');
  assert.equal(await E(q('#input')+'.value'),'Draft alpha');
  console.log('ok   manual retry, late abort, resume during a pending request and draft preservation');
  await E("historyTest.next.push('stalled','paged')");
  await click(pin(b));
  await wait('historyTest.timedOut','body read timeout',16500);
  await settled(b,'HARBOUR');
  await wait(log+'.textContent.includes("EARLIER")','earlier turns after a lightweight retry');
  assert.deepEqual(await E('historyTest.limits.slice(-2)'),[3,1]);
  assert.equal(await E(log+'.querySelectorAll(".msg.ai").length'),2);
  assert(await E(log+'.textContent.indexOf("EARLIER")<'+log+'.textContent.indexOf("HARBOUR")'));
  console.log('ok   automatic timeout after headers and previous turns restored in order');
  await E("historyTest.next.push('hold')");
  await click(pin(a));
  await wait('historyTest.release.length===1','delayed LOG before sending');
  await click('#input');
  await E(q('#input')+'.select()');
  await page.send('Input.insertText',{text:'[say] A new request'});
  await click('#btn-send:enabled');
  await wait(q('#transcript .msg.ai'),'mock request accepted');
  await wait('!'+log+'.hasAttribute("aria-busy")','no pending history while working');
  await E('historyTest.release.shift()()');
  await wait(log+'.textContent.includes("EARLIER")','older history still available above the new request');
  await sleep(350);
  assert(!await E(log+'.textContent.includes("STALE")'),'a late LOG must not overwrite a new request');
  assert(await E(log+'.textContent.indexOf("A new request")>'+log+'.textContent.indexOf("EARLIER")'),'new request stays below earlier turns');
  console.log('ok   sending a new request while the previous history response is pending');
}

export async function checkSessionRoutes({
  page,phone,flat,layouts,E,q,wait,click,shot,visible,mode,swipe,action,heading,hit,send,sleep,keypress,reload,renderer,
}) {
  const create=(title,options)=>send('POST','/api/sessions',{title,...options});
  const current=id=>wait(q('.ult-current')+'.dataset.sessionId==='+JSON.stringify(id)+
    ' && location.hash.slice(1)==='+JSON.stringify(id),'session title and document agree');
  const option=id=>'.ult-choice[data-session-id="'+id+'"]';
  const folder=id=>'.ult-quick-group[data-group-id="'+id+'"]';
  const tab=id=>'.ult-pin-tab[data-session-id="'+id+'"]';
  const insert=text=>page.send('Input.insertText',{text});
  const menu='.sgrp-menu:not([hidden])';
  const text=key=>E("import('/js/i18n.js').then(m=>m.t("+JSON.stringify(key)+"))");
  const menuItem=async key=>{
    const value=await text(key);
    await click(key,"[...document.querySelectorAll('.sgrp-menu .sgrp-mi')].find(b=>b.querySelector('b').textContent==="+JSON.stringify(value)+")");
  };
  const edit=async value=>{
    await wait(q(menu+' input')+'===document.activeElement','name field focused');
    await insert(value);
    await keypress('Enter');
    await wait('!'+q(menu),'saved name');
  };
  const centre=sel=>E(`(()=>{const r=${q(sel)}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  async function drag(from,to) {
    await E(`${q(from)}.scrollIntoView({block:'nearest',behavior:'instant'})`);
    const a=await centre(from),b=await centre(to);
    const mouse=(type,p,buttons)=>page.send('Input.dispatchMouseEvent',{type,...p,button:'left',buttons,clickCount:1});
    await mouse('mouseMoved',a,0);
    await mouse('mousePressed',a,1);
    for (let i=1;i<=12;i++) {
      await mouse('mouseMoved',{x:a.x+(b.x-a.x)*i/12,y:a.y+(b.y-a.y)*i/12},1);
      await sleep(25);
    }
    const marked=await E('!!'+q('#switcher .ult-drop'));
    await mouse('mouseReleased',b,0);
    assert(marked,'drag destination highlighted');
    await wait('!'+q('#switcher .ult-dragged'),'cleared drag');
  }
  async function context(sel,paper=false) {
    await wait(q(sel),'target '+sel);
    const pos=await E(`(()=>{
      const el=${q(sel)};
      if(!${paper}) el.scrollIntoView({block:'nearest',behavior:'instant'});
      const r=el.getBoundingClientRect(),x=r.x+r.width*.4,y=r.y+r.height*.5;
      const top=document.elementFromPoint(x,y);
      return {x,y,hit:${paper}?top.matches('#ult-room canvas'):el.contains(top)};
    })()`);
    assert(pos.hit,'context target exposed '+sel);
    const {x,y}=pos;
    if (phone) {
      await page.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      await sleep(640);
      await page.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    } else {
      for (const type of ['mousePressed','mouseReleased']) {
        await page.send('Input.dispatchMouseEvent',{type,button:'right',buttons:type==='mousePressed'?2:0,x,y,clickCount:1});
      }
    }
    await wait(q(menu),'context menu for '+sel);
    await sleep(210);
    await visible(menu);
  }
  const open=async (sel=phone?'.ult-toggle':'.ult-current')=>{
    await click(sel);
    await visible('.ult-quick:not([hidden])');
  };
  const pick=async id=>{
    await click(option(id)+' .ult-pick');
    await current(id);
    assert(await E(q('.ult-quick')+'.hidden'));
  };
  const settle=()=>wait('!'+q('.ult-board[data-unfolding]'),'slips at rest');
  assert.equal(await E(q('.ult-mark b')+'.firstChild.textContent'),'CRUNCH CODE');
  const first=await create('受付の照明を調整',{groupName:'酒場の改修'});
  const group=first.group;
  const second=await create('窓に当たる雨の音',{group});
  const third=await create('蓄音機の選曲リスト',{group});
  const fourth=await create('桟橋のライトを点検',{groupName:'港の整備'});
  await create('夜間の巡回記録',{groupName:'航海日誌'});
  const long=await create('掲示板のピンを修理して港の見取り図と夜間の巡回ルートを更新する',{group});
  const loose=await create('航路メモ');
  await action('resume');
  await mode('log');
  await sleep(480);
  await open();
  await visible(folder(group));
  await visible(option(loose.id));
  assert(!await E(q(option(first.id))),'group entries start collapsed');
  assert.equal(await E(q(folder(group))+".getAttribute('aria-expanded')"),'false');
  await shot('route-groups');
  await click('.ult-find');
  await insert('＃'+second.seq);
  await wait(q(option(second.id)),'search inside a closed group');
  await E(`const field=${q('.ult-find')};field.value='';field.dispatchEvent(new Event('input'))`);
  assert(!await E(q(option(second.id))),'clearing the query restores collapsed groups');
  await click(folder(group));
  await visible(option(first.id));
  assert(!await E(q(option(fourth.id))),'only the selected group opens');
  await shot('route-expanded');
  if (phone) {
    if (!await E('matchMedia("(prefers-reduced-motion: reduce)").matches')) {
      await wait(q(option(long.id)+' .ult-pick b .marq-in'),'long session name scrolls in the list',6500);
    }
    assert(!await E(q(option(first.id)+' .ult-pick b .marq-in')),'short session name remains still');
    await click(folder(group));
  } else {
    await keypress('ArrowDown');
    assert(await E(q(option(first.id)+' .ult-pick')+'===document.activeElement'),'arrow enters the group');
    await keypress('ArrowLeft');
  }
  assert(!await E(q(option(first.id))),'collapse sessions');
  await context(folder(group));
  await wait(q(menu+' .sgrp-mi'),'group menu from the log');
  await keypress('Escape');
  await wait('!'+q(menu),'group menu closed');
  await click(folder(group));
  await pick(first.id);
  await click('#input');
  await insert('Draft alpha');
  await open();
  await pick(second.id);
  await wait(q('#input')+'.value===""','other session has its own draft');
  await click('.ult-last');
  await current(first.id);
  await wait(q('#input')+'.value==="Draft alpha"','draft restored');
  await click('.ult-last');
  await current(second.id);
  for (const [sel,item] of [['.ult-current',second],['.ult-last',first]]) {
    const number=q(sel+' .ult-tab-name small');
    assert.equal(await E(number+'.textContent'),'#'+item.seq);
    assert(await E(number+'.offsetWidth>0'),'visible session number '+sel);
  }
  await open('.ult-current');
  assert(await E(q(option(first.id)+' [data-tag="draft"]')),'draft mark');
  await click(folder(fourth.group));
  await pick(fourth.id);
  await open();
  await pick(first.id);
  await open();
  await shot('route-previous');
  assert.equal(await E("document.querySelectorAll('.ult-choice.previous').length"),1);
  assert(await E(`(()=>{const ids=[...document.querySelectorAll('.ult-choice')].map(n=>n.dataset.sessionId);
    return ids.length===new Set(ids).size && !ids.includes(${JSON.stringify(first.id)})})()`),'unique choices');
  await click('.ult-find');
  await insert('港の整備');
  assert.equal(await E("document.querySelectorAll('.ult-choice').length"),1);
  await keypress('Enter');
  await current(fourth.id);
  await click('.ult-last');
  await current(first.id);
  await open();
  await click('.ult-find');
  await insert('#'+second.seq);
  await wait(q(option(second.id)),'number filter');
  assert.equal(await E("document.querySelectorAll('.ult-choice').length"),1);
  await keypress('Escape');
  await mode('log');
  await context('.ult-current');
  await shot('route-menu');
  await menuItem('ult.pin');
  await visible(tab(first.id));
  await open();
  for (const id of [second.id,fourth.id]) await click(option(id)+' .ult-quick-pin');
  await click(option(third.id)+' .ult-quick-pin');
  assert.equal(await E("document.querySelectorAll('.ult-pin-tab').length"),3,'pin limit');
  await click('.ult-dismiss');
  await visible(tab(fourth.id));
  await click(tab(fourth.id));
  await current(fourth.id);
  await wait('!'+q('#toast[data-live]'),'notice settled');
  await shot('route-pins-live');
  if (phone && layouts) {
    for (const [width,height] of [[320,568],[568,320],[844,390],[390,844]]) {
      await page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:width===390?2:1});
      await sleep(500);
      for (const sel of ['.ult-current','.ult-last',tab(first.id),tab(second.id),tab(fourth.id)]) {
        await visible(sel);
        assert(await E(`(()=>{
          const el=${q(sel)},r=el.getBoundingClientRect();
          return r.height>=44 && r.width>=44 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        })()`),'phone target '+sel+' at '+width);
      }
      await shot('route-rail-'+width);
      await open('.ult-current');
      await visible('.ult-quick-search');
      await visible('.ult-quick-footer');
      assert(await E(q('.ult-quick-list')+'.clientHeight >= 44'),'one full choice at '+width);
      await click('.ult-dismiss');
    }
    console.log('ok   pinned and previous sessions in narrow portrait and landscape layouts');
  }
  await context(tab(first.id));
  await menuItem('grp.menu.renameSession');
  await edit('カウンターの照明');
  await wait(q(tab(first.id)+' b')+'.textContent==="カウンターの照明"','renamed pinned tab');
  await current(fourth.id);
  await click(tab(first.id));
  await current(first.id);
  await keypress('F2');
  await edit('受付の照明');
  await wait(q('.ult-current b')+'.textContent==="受付の照明"','F2 rename');
  if (!phone) {
    const target=await centre(tab(first.id));
    for (const clickCount of [1,2]) for (const type of ['mousePressed','mouseReleased']) {
      await page.send('Input.dispatchMouseEvent',{type,button:'left',...target,clickCount});
    }
    await wait(q(menu+' input')+'===document.activeElement','pinned name double click');
    await keypress('Escape');
    await wait('!'+q(menu),'cancel rename');
  }
  console.log('ok   live folders, ungrouped sessions, search, previous, draft, pins, menu and F2');
  await open();
  await context(option(third.id)+' .ult-pick');
  await E('window.menuRow='+q(option(third.id))+';true');
  await send('PATCH','/api/sessions/'+second.id,{title:'雨音を調整'});
  await wait(q(option(second.id)+' b')+'.textContent==="雨音を調整"','live update while the menu is open');
  assert(await E('window.menuRow==='+q(option(third.id))),'another session does not replace the menu anchor');
  await menuItem('grp.menu.newGroup');
  await edit('音響設備');
  const moved="[...document.querySelectorAll('.ult-quick-group')].find(el=>el.querySelector('b').textContent==='音響設備')";
  await wait(moved,'new group in the log');
  await click('.ult-quick-group',moved);
  await wait(q(option(third.id)+' small')+'.textContent==="音響設備"','new group on another session');
  await current(first.id);
  await click('.ult-all');
  await visible('.sw-card');
  await sleep(340);
  if (phone) {
    assert(await E(`(()=>{
      const search=${q('#switcher .sw-q')}, r=search.getBoundingClientRect();
      return document.activeElement!==search && r.bottom<=${q('#switcher .sw-list')}.getBoundingClientRect().top &&
        document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===search;
    })()`),'phone search stays above the list without opening the keyboard');
    const h=await E(q('.sw-row:not(.sw-gmaster)')+'.getBoundingClientRect().height');
    assert(h>=44 && h<65,'compact touch list '+h);
    await shot('route-all');
  }
  const swTarget='.sw-row[data-session-id="'+third.id+'"]';
  if (!phone) {
    await drag(swTarget+' .sw-title','.sw-group[data-group-id="'+group+'"]');
    await wait(`(()=>{let r=${q(swTarget)};while(r && !r.matches('.sw-group')) r=r.previousElementSibling;
      return r?.dataset.groupId===${JSON.stringify(group)}})()`,'drop into another group');
    console.log('ok   desktop double-click and drag to a different session group');
  }
  await context(swTarget);
  await shot('route-switcher');
  await menuItem('grp.menu.removeFrom');
  await wait('!'+q(menu),'removed from group');
  await click('.sw-close');
  await mode('log');
  await open();
  await wait(q(option(third.id)+' small')+'.textContent==='+JSON.stringify(await text('grp.sw.ungrouped')),'group removed');
  await click('.ult-dismiss');
  if (flat) {
    if (phone) {
      await swipe('.ult-current','right');
      await visible('.sw-card');
      await click('.sw-close');
    }
    return;
  }
  const count=phone?13:25;
  let far;
  for (let i=0;i<count;i++) far=await create('航路 '+i,{group});
  await open();
  await click('.ult-find');
  await insert('航路 '+(count-1));
  await pick(far.id);
  await sleep(410);
  if (phone) {
    await swipe('#transcript','right',async()=>{
      const x=await E(q('.log-panel')+'.getBoundingClientRect().x');
      assert(x>80 && x<210,'right drag moves with the log');
    });
  } else await action('sessions');
  await mode('board');
  await heading(270);
  const active='.ult-notes [aria-current="true"]';
  await wait(q(active)+'?.dataset.sessionId==='+JSON.stringify(far.id),'correct group after returning');
  await visible(active);
  await context(active,true);
  await mode('board');
  await shot('route-paper');
  await menuItem('grp.menu.renameSession');
  await edit('島の連絡橋');
  await wait(q(active)+'.textContent.includes("島の連絡橋")','paper updated');
  await keypress('Escape');
  const jacket='.ult-notes [data-group-id="'+group+'"]';
  await context(jacket,true);
  await menuItem('grp.menu.renameGroup');
  await edit('灯台管理');
  await wait(q(jacket)+'.textContent.includes("灯台管理")','renamed jacket');
  await hit(await E(q(jacket)+'.dataset.note'));
  await visible('.ult-board[data-level="sessions"] .ult-book-name');
  await settle();
  await click('.ult-book button');
  await wait(q(menu),'group action without long press');
  await keypress('Escape');
  await mode('board');
  await hit(await E(q('.ult-notes [data-session-id="'+first.id+'"]')+'.dataset.note'));
  await current(first.id);
  assert.equal(await E(q('#input')+'.value'),'Draft alpha','draft survives board trip');
  await click('.ult-session-more');
  await menuItem('ult.unpin');
  await wait('!'+q(tab(first.id)),'unpin active session');
  await reload();
  await renderer();
  await mode('log');
  await current(first.id);
  await visible(tab(second.id));
  await visible(tab(fourth.id));
  assert(!await E(q(tab(first.id))),'unpin survives reload');
  await context(tab(fourth.id));
  await menuItem('grp.menu.archiveSession');
  await wait('!'+q(tab(fourth.id)),'closed session leaves pins');
  await current(first.id);
  if (phone) {
    await action('back');
    await mode('desk');
  }
  await action('retro');
  await wait('!'+q('.ult-quick')+' && !'+q('.ult-rail')+' && !'+q('.ult-paper-origin'),'room elements removed');
  await wait('!'+q('#log-session')+'.hidden','original session title restored');
  await sleep(550);
  if (phone) {
    await click('#m-open-menu');
    await sleep(500);
  }
  const retro='#sessions .stab[data-id="'+third.id+'"]';
  await context(retro);
  await menuItem('grp.menu.renameSession');
  await wait(q(retro+' .stab-title input'),'2D keeps its inline editor');
  await keypress('Escape');
  console.log('ok   quick group actions, board menus, current page, persistence, close and 2D inline rename');
}
