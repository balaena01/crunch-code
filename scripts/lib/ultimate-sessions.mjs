// Browser coverage for shortcuts, context menus and the physical session board.
// The caller supplies the same isolated fixture and CDP driver as the room tests.
import assert from 'node:assert/strict';

// Use the mock GM to exercise real shared items and the original chat's draft.
export async function checkTodoPage({page,phone,E,q,wait,click,shot,visible,mode,swipe,action,send,sleep,keypress}) {
  assert(phone,'use --todo with --phone');
  const open=async()=>{
    await swipe('.log-panel .panel-title','left');
    await mode('todo');
    await visible('#todo:not([hidden])');
  };
  const resize=async(width,height)=>{
    await page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:width<960,deviceScaleFactor:1});
    await sleep(480);
  };
  await action('resume');
  await mode('log');
  await sleep(460);
  const initial=await E('location.hash');
  await click('#input');
  await page.send('Input.insertText',{text:'Draft before swiping'});
  await swipe('#transcript','short');
  await mode('log');
  assert(await E(q('#todo')+'.hidden'),'a cancelled swipe keeps the progress tab');
  await open();
  assert.equal((await send('GET','/api/gm')).gm.exists,false,'viewing TODO does not create a GM');
  await visible('#todo .todo-none');
  await keypress('Escape');
  await mode('log');
  await sleep(280);
  const gm=(await send('POST','/api/gm/start',{modelRef:'mock/mock-agent'})).session;
  const content='[gm-todo-add] kind=later text="Check the counter lights and the record player"';
  await send('POST','/api/sessions/'+gm.id+'/turn',{content,display:{text:content}});
  await open();
  const words='.todo-memo .todo-text';
  await wait(q(words),'live TODO item');
  await sleep(250);
  assert(await E(`!${q('#toast[data-live]')} || ${q('#toast')}.getBoundingClientRect().bottom<=${q('.ult-todo-page')}.getBoundingClientRect().top`),'notice does not cover TODO');
  await shot('todo-item');
  await swipe(words,'short');
  await mode('todo');
  assert(!await E(q('#chips .chip-todo')),'a short swipe does not add a tag');
  await swipe(words,'right');
  await mode('log');
  assert(!await E(q('#chips .chip-todo')),'swiping over an item does not select it');
  await open();
  await click(words);
  await mode('log');
  await sleep(280);
  await visible('#chips .chip-todo');
  assert(await E(`(()=>{const button=${q('#chips .chip-todo button')},r=button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()`),'new tag can be removed');
  await shot('todo-draft');
  assert.equal(await E('location.hash'),initial);
  assert.equal(await E(q('#input')+'.value'),'Draft before swiping');
  assert(await E(q('#todo')+'.hidden'),'normal session returns to quest log');
  await open();
  await visible('.todo-memo.picked');
  await resize(320,568);
  await visible('.ult-todo-nav .ult-home');
  await visible('.ult-todo-nav [data-action="returnLog"]');
  assert(await E(q('#todo')+'.scrollWidth <= '+q('#todo')+'.clientWidth'),'no horizontal overflow');
  await shot('todo-narrow');
  await resize(568,320);
  await visible('.ult-todo-nav');
  await swipe('#todo','up');
  await mode('todo');
  assert(await E(q('#todo')+'.scrollTop>0'),'small landscape TODO scrolls');
  await shot('todo-wide');
  await resize(1280,800);
  await mode('log');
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
  await create('掲示板のピンを修理',{group});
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
  if (phone) await click(folder(group));
  else {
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
  await open('.ult-current');
  assert(await E(q(option(first.id)+' .ult-draft')),'draft mark');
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
  assert(await E(q('.ult-page')+'.textContent.startsWith("2 /")'),'return to current page');
  await context(active,true);
  await mode('board');
  await shot('route-paper');
  await menuItem('grp.menu.renameSession');
  await edit('島の連絡橋');
  await wait(q(active)+'.textContent.includes("島の連絡橋")','paper updated');
  await action('groups');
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
  await hit('note-0');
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
