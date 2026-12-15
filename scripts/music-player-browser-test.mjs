// Run only against a disposable music library and fake agents on port 4187.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { findBrowser, launchBrowser } from './lib/cdp.mjs';
import { featureWorld } from './lib/feature-world.mjs';
import { request, startServer } from './lib/testserver.mjs';
import { tone } from './lib/music-fixture.mjs';
import { id3 } from './music-samples.mjs';

const scratch = process.env.CRUNCH_SCRATCH;
const root = fileURLToPath(new URL('../', import.meta.url));
const port = 4187;
const { world, home, keep, cleanup } = featureWorld('music-player', scratch);
const folder = path.join(home, 'Vinyl');
const sub = path.join(folder, 'Side B');
const out = path.join(scratch, 'music-player');
const only = process.argv[2] || '';
const crt = only === 'crt';

function track(name, hz, title, cover) {
  const wav = tone(hz, 60);
  const tags = id3({ title, art: cover });
  // The shared ID3 fixture has a 3 second TLEN. Use the WAV duration here.
  tags.write('XXXX', tags.indexOf('TLEN'));
  const header = Buffer.from('id3     ');
  header.writeUInt32LE(tags.length, 4);
  const data = Buffer.concat([wav, header, tags, Buffer.alloc(tags.length % 2)]);
  data.writeUInt32LE(data.length - 8, 4);
  fs.writeFileSync(path.join(folder, name), data);
}

async function run(browser, base, mobile, lang) {
  const name = (mobile ? 'phone-' : 'pc-') + lang + (crt ? '-crt' : '');
  const page = await browser.page(mobile ? { width: 390, height: 844, mobile } : { width: 1440, height: 900 });
  const E = expr => page.eval(expr);
  const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const audio = q('#music-audio');
  const playing = audio + '.currentTime>0.05 && !' + audio + '.paused';
  const until = async (expr, what, timeout = 12000) => {
    for (const end = Date.now() + timeout; Date.now() < end;) {
      if (await E('!!(' + expr + ')').catch(() => false)) return;
      await wait(75);
    }
    const flags = await E(`({
      ready:document.readyState, room:document.documentElement.dataset.tavern, calls:window.calls,
      renderer:document.querySelector('#ult-room')?.dataset.renderer, hidden:document.hidden,
      playing:!document.querySelector('#music-audio')?.paused, songs:document.querySelectorAll('[data-track]').length,
      current:document.querySelector('[data-track][aria-current]')?.dataset.track,
      at:Math.floor(document.querySelector('#music-audio')?.currentTime||0),
      errors:document.querySelector('#music-audio')?.error?.code, modals:[...document.querySelectorAll('.modal:not([hidden]),dialog[open]')].map(x=>x.id)
    })`).catch(() => ({}));
    throw Error('Timeout ' + what + ' ' + JSON.stringify(flags) + ' JS errors ' + page.errors.length);
  };
  const picture = tag => path.join(out, name + '-' + tag + '.png');
  const shot = async tag => {
    // Do not photograph paths from the disposable welcome card.
    await E("document.querySelectorAll('.empty-hint .setup-line code').forEach(el=>el.textContent='Demo')");
    await wait(180);
    if (crt) {
      assert.equal(page.errors.length,0);
      assert.equal(await E("performance.getEntriesByType('resource').filter(r=>r.responseStatus===404).length"),0);
    }
    await page.shot(picture(tag));
  };
  const click = async selector => {
    await until(q(selector) + '?.getClientRects().length', selector);
    const pos = await E(`(() => {
      const b=${q(selector)};
      b.scrollIntoView({block:'nearest'});
      const r=b.getBoundingClientRect(), x=Math.round(r.x+r.width/2), y=Math.round(r.y+r.height/2);
      return b.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
    })()`);
    assert(pos, 'covered ' + selector);
    await tap(pos);
  };
  const tap = async pos => {
    if (mobile) {
      await page.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[pos] });
      await page.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
    } else for (const type of ['mousePressed','mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { ...pos, type, button:'left', clickCount:1 });
    }
    await wait(mobile ? 150 : 85);
  };
  const button = id => '#music-panel [data-record="' + id + '"]';
  const press = id => click(button(id));
  const tab = id => click('[data-tab="' + id + '"][data-record=tab]');
  const row = index => '[data-at="' + index + '"] ';
  const current = index => q('[data-track="' + index + '"][aria-current]');
  const mini = id => click('#music-mini [data-record="' + id + '"]');
  const tavern = id => click('[data-action="' + id + '"]' + (id === 'back' ? '.ult-home' : ''));
  const mode = id => until('document.documentElement.dataset.tavern==="' + id + '"', id);
  const insert = text => page.send('Input.insertText', { text });
  const fill = async (selector, text) => {
    await click(selector);
    await E(q(selector) + '.select()');
    await insert(text);
    await wait(200);
  };
  const layout = async () => {
    const state = await E(`(() => {
      const root=document.querySelector('#music-panel'), list=root.querySelector('.record-tracks');
      const bars=[root,...root.querySelectorAll('.music-tabs,.music-deck,.record-controls,.record-library,.music-row,.music-sub')];
      return {
        overflow:bars.filter(b=>b.scrollWidth>b.clientWidth+2).map(b=>b.className),
        outside:[...root.querySelectorAll('button:enabled')].filter(b=>{
          if(!b.offsetWidth || b.closest('.record-tracks,.record-dialog')) return false;
          const r=b.getBoundingClientRect();
          return r.top<0||r.left<0||r.bottom>innerHeight+1||r.right>innerWidth+1;
        }).map(b=>b.dataset.record||b.dataset.action), rows:list.clientHeight
      };
    })()`);
    assert.deepEqual(state.overflow, [], name + ' horizontal overflow ' + JSON.stringify(state));
    assert.deepEqual(state.outside, [], name + ' outside ' + JSON.stringify(state));
    assert(state.rows > 42, name + ' short list ' + state.rows);
    if (mobile && await E("document.documentElement.dataset.tavern==='music'")) {
      const size = await E(`(()=>{
        const b=document.querySelector('.ult-home'),r=b.getBoundingClientRect();
        const bottom=window.visualViewport?.height+window.visualViewport?.offsetTop || innerHeight;
        const neighbors=document.querySelectorAll('#music-panel :is(button,input,.record-tracks)');
        const overlaps=[...neighbors].some(n=>{
          if(n===b || !n.offsetWidth || n.matches('.record-tracks *')) return false;
          const a=n.getBoundingClientRect();
          return a.right>r.left && r.right>a.left && a.bottom>r.top && r.bottom>a.top;
        });
        return [innerWidth,r.width,r.height,b.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2)),
          r.y,bottom,overlaps];
      })()`);
      assert(size[1]>=44 && size[2]>=44 && size[3], 'back button ' + JSON.stringify(size));
      assert(size[4]>size[5]*.65 && size[4]+size[2]<=size[5]+1 && !size[6], 'reach ' + JSON.stringify(size));
      console.log('back', JSON.stringify(size));
    }
  };
  const menu = async selector => {
    if (mobile) {
      await click('#m-open-menu');
      await wait(420);
    }
    await click(selector);
  };
  const enterTavernPlayer = async () => {
    await menu('#btn-options');
    await click('.opt-tab[data-id=visual]');
    await click('#opt-ultimate');
    await until("document.querySelector('#ult-room')?.dataset.renderer && !document.querySelector('#ult-arrival').open", 'room', 48000);
    await mode('desk');
    await until(q('#ult-ui .ult-footer #music-mini') + '?.offsetWidth>0','mini at the bar');
    if (!crt) await shot('desk');
    await tavern('music');
    await mode('music');
    await wait(1000);
    await shot('tavern');
    await layout();
    assert(await E(`!document.querySelector('#music-dialog').open &&
      getComputedStyle(document.body,'::after').display==='none' &&
      getComputedStyle(document.querySelector('#ult-ui #music-panel'),'::after').content==='none'`), 'no retro overlay in the tavern');
  };
  const signal = 'window.frame()';
  try {
    if (mobile && lang === 'en') await page.send('Page.addScriptToEvaluateOnNewDocument', { source:
      "for (const name of ['captureStream','mozCaptureStream']) Object.defineProperty(HTMLMediaElement.prototype,name,{value:undefined,configurable:true})" });
    await page.go(base + '/api/music');
    await until("document.readyState==='complete' && location.pathname==='/api/music'", 'origin');
    await E(`localStorage.clear(); localStorage.setItem('adhd-herness:lang','${lang}');
      localStorage.setItem('adhd-herness:settings:v1',JSON.stringify({colorFix:'4',volume:.7,muted:false,autoArena:false}))`);
    const art = await E(`(()=>{
      const c=document.createElement('canvas');c.width=c.height=112;
      const g=c.getContext('2d');
      g.fillStyle='#142651';g.fillRect(0,0,112,112);
      ['#364880','#594c83','#885379','#e38c76','#ffd298'].forEach((s,i)=>{g.fillStyle=s;g.fillRect(0,24+i*8,112,8)});
      g.fillStyle='#ffdd9e';g.beginPath();g.arc(72,50,19,0,7);g.fill();
      for(let i=0;i<16;i++){g.fillStyle='#0d2040';g.fillRect(i*7,49+Math.floor(Math.sin(i*.54)*12)+6,7,28)}
      for(let i=0;i<12;i++){g.fillStyle=i%3?'#ecae80':'#365684';g.fillRect(67-i/2,67+i*3,17-i,1)}
      return c.toDataURL().split(',')[1];
    })()`);
    track('01 Pulse.wav', 84, 'Harbor Lights', Buffer.from(art,'base64'));
    track('02 Signal.wav', 1400, 'Signal & Rain', null);
    track('03 Glow.wav', 104, 'Paper Moon', null);
    fs.writeFileSync(path.join(sub, '04 Long track name for the narrow window and small screen.wav'), tone(320, 24));
    fs.writeFileSync(path.join(sub, '05 Morning.wav'), tone(240, 24));
    fs.writeFileSync(path.join(folder, 'Midnight.m3u8'), '02 Signal.wav\n01 Pulse.wav\n02 Signal.wav\nmissing.wav\n');
    await request(port, 'DELETE', '/api/music');
    await page.go(base + '/');
    await until(q('#btn-music:not([hidden])') + ' && ' + q('#btn-send') + ' && document.readyState==="complete"', 'app',60000);
    await E('document.fonts.ready.then(()=>true)');
    await wait(850);
    await E("import('/js/music-signal.js').then(m=>{window.frame=m.musicFrame})");
    assert.equal(await E("performance.getEntriesByType('resource').some(r=>/vendor\\/three|assets\\/ultimate/.test(r.name))"),false);
    await menu(mobile ? '#m-music' : '#btn-music');
    await until(q(button('folder')) + '?.disabled===false', 'folder');
    await press('folder');
    await until(q('.record-dialog .fb-row'), 'folders');
    await E("[...document.querySelectorAll('.record-dialog .fb-row')].find(r=>r.querySelector('.fb-name').textContent==='Vinyl').id='music-test-folder'");
    await click('#music-test-folder');
    await until(q('.fb-choose:not(:disabled)') + ' && ' + q('#music-panel .fb-path') + '.value.endsWith("Vinyl")', 'fake folder');
    await click('#music-panel .fb-choose');
    await until(current(0), 'five songs');
    await until(q('.music-sleeve img') + '?.naturalWidth===112', 'embedded cover');
    assert(await E(audio + '.paused && !' + audio + '.hasAttribute("src")'));
    await press('play');
    await until(playing, 'play');
    assert(await E(`(()=>{
      const d=document.querySelector('#music-dialog:modal'), glass=getComputedStyle(d,'::after');
      return glass.content!=='none' && glass.pointerEvents==='none' &&
        glass.backgroundImage===getComputedStyle(document.body,'::after').backgroundImage &&
        glass.backgroundAttachment.split(',').every(a=>a.trim()==='fixed');
    })()`),'modal uses the viewport CRT without taking clicks');
    await shot('2d');
    await layout();
    if (crt) {
      // Compare the same flat part of the play button with just the
      // dialog glass removed. The stripe phase is relative to the screen.
      await E(`const plain=document.createElement('style');plain.id='plain-player';
        plain.textContent='#music-dialog::after{display:none!important}';void document.head.append(plain)`);
      await shot('plain');
      await E("document.getElementById('plain-player').remove()");
      const { decodePNG } = await import('./lib/png.mjs');
      const [before,after] = ['plain','2d'].map(tag=>decodePNG(fs.readFileSync(picture(tag))));
      const [x,y,scale] = await E(`(()=>{
        const b=document.querySelector('#music-panel [data-record=play]').getBoundingClientRect();
        return [Math.round(b.left)+6,Math.round(b.top)+6,devicePixelRatio];
      })()`);
      const rgb = (img,i) => {
        const at = 4 * ((y+i)*img.width+x)*scale;
        return img.data[at]+img.data[at+1]+img.data[at+2];
      };
      for (let i=0;i<24;i++) {
        const factor = (y+i)%3===0 ? .84 : 1;
        // Allow one level per channel for integer rounding and dithering.
        assert(rgb(before,i)>30 && Math.abs(rgb(after,i)-rgb(before,i)*factor)<=3,
          'CRT row ' + (y+i) + ' RGB sum ' + rgb(before,i) + ' -> ' + rgb(after,i));
      }
      console.log(name,'plain/CRT RGB sums',rgb(before,0),[0,1,2].map(i=>rgb(after,i)));
      assert(await E(`(()=>{
        const d=document.querySelector('#music-dialog');
        d.querySelector('.music-query').focus();
        document.querySelector('#music-mini button').focus();
        return d.contains(document.activeElement);
      })()`),'modal traps focus');
      await click('#music-panel .music-mix input');
      await until('Math.abs('+audio+'.volume-.35)<.03','volume through CRT');
      await press('play');
      await until(audio+'.paused','pause through CRT');
      // Fill the queue to exercise a real scroll without changing the fixture.
      for (let i=0;i<14;i++) await E(q(row(i%5)+'[data-record=add]')+'.click()');
      await tab('queue');
      const pos = await E(`(()=>{
        const list=document.querySelector('.record-tracks');
        const r=list.getBoundingClientRect();
        list.addEventListener('scrollend',()=>{window.queueAtRest=true},{once:true});
        return {x:Math.round(r.left+r.width/2),y:Math.round(r.bottom-60)};
      })()`);
      if (mobile) {
        await page.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[pos]});
        for (let i=1;i<=6;i++) await page.send('Input.dispatchTouchEvent',{
          type:'touchMove',touchPoints:[{x:pos.x,y:pos.y-25*i}]});
        await page.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      } else await page.send('Input.dispatchMouseEvent',{type:'mouseWheel',...pos,deltaX:0,deltaY:138});
      // Tapping during kinetic scrolling stops the fling on a touch screen.
      await until('window.queueAtRest && '+q('.record-tracks')+'.scrollTop>30 && !'+q('#music-dialog')+'.scrollTop','queue scroll');
      await press('play');
      await until(playing,'resume through CRT');
      await tab('songs');
      for (const type of ['keyDown','keyUp']) await page.send('Input.dispatchKeyEvent',
        {type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await until('!'+q('#music-dialog')+'.open','Esc closes player');
      if (mobile && await E(q('#m-main')+'.classList.contains("dim")')) {
        await E(q('#m-scrim')+'.click()');
        await wait(400);
      }
      await mini('open');
      if (!mobile) {
        await tap({x:12,y:12});
        await until('!'+q('#music-dialog')+'.open','backdrop closes player');
        await mini('open');
      }
      await press('close');
      assert(await E('!'+q('#music-dialog')+'.open && '+playing));
      await enterTavernPlayer();
      assert(await E(playing));
      assert.equal(page.errors.length,0);
      console.log('PASS',name,'scanlines, focus, scroll, playback, volume, close and tavern');
      return;
    }
    if (mobile && lang === 'en') {
      assert(await E(signal + '.playing && !frame().active && !frame().bands.some(Boolean) && !frame().beat'));
      await E("window.prefixedCapture=0;void Object.defineProperty(HTMLMediaElement.prototype,'mozCaptureStream',{value(){window.prefixedCapture++}})");
    } else {
      await until(signal + '.active && frame().bass>.18', 'real bass');
      const low = await E('[frame().bass,frame().level,frame().track]');
      console.log(name, 'low tone', low);
      await press('next');
      await until(current(1) + ' && ' + playing + ' && frame().active && frame().level>.18 && frame().bass<.1', 'real high tone');
      console.log(name, 'high tone', await E('[frame().bass,frame().level,frame().track]'));
      await press('prev');
      await until(current(0) + ' && ' + playing, 'previous');
    }
    await press('mute');
    assert(await E(audio + '.muted && frame().playing && !frame().active && !frame().level'));
    await press('unmute');
    await until('!' + audio + '.muted && ' + playing, 'unmute');
    if (mobile && lang === 'en') await press('mute');
    await E(`(()=>{
      const send=window.fetch;
      window.shortReplies=0;
      window.firstRow=document.querySelector('.music-song');
      window.fetch=async (url,init)=>{
        const res=await send(url,init);
        if (String(url).startsWith('/api/music?ifRevision=')) {
          const data=await res.clone().json();
          if(data.unchanged && Object.keys(data).length===2 && url.endsWith(data.revision)) window.shortReplies++;
        }
        return res;
      };
    })()`);
    const before = await E(audio + '.currentTime');
    const other = await browser.page();
    await other.send('Page.bringToFront');
    await wait(400);
    const hidden = await E('document.hidden');
    if (!hidden) await E("Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'))");
    await wait(360);
    assert(await E('frame().playing && !frame().active && !frame().beat'));
    await page.send('Page.bringToFront');
    other.close();
    if (!hidden) await E("delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))");
    await until('!document.hidden && ' + playing + ' && ' + audio + '.currentTime>' + (before + .3), 'foreground');
    await until('window.shortReplies>0','unchanged library');
    assert(await E("firstRow===document.querySelector('.music-song')"), 'rows survive the short reply');
    if (mobile && lang === 'en') {
      assert(await E(audio + '.muted && frame().playing && !frame().active && prefixedCapture===0'));
      await press('unmute');
      await until('!' + audio + '.muted && ' + playing, 'unmute after foreground');
      assert(await E('!frame().active && !frame().bands.some(Boolean) && prefixedCapture===0'));
      console.log('PASS no capture, prefixed capture unused, unmute after foreground');
    }
    console.log(name, hidden ? 'tab background' : 'simulated visibility', 'continued');
    if (!(mobile && lang === 'en')) await until('frame().active && frame().bass>.15', 'signal after foreground');

    if (name === 'pc-en') {
      // A foreground check can finish while a folder picker is open. The
      // explicit selection must follow it, even if the selection then fails.
      await press('folder');
      await until(q('#music-panel .fb-choose:enabled'), 'registration test');
      await E(`(()=>{
        const send=window.fetch;
        window.tagChecks=0;
        window.musicChanges=0;
        window.beforeFolder=document.getElementById('music-audio').currentTime;
        window.fetch=(url,init)=>{
          if (String(url).startsWith('/api/music?ifRevision=') && !window.tagChecks++) {
            return new Promise(resolve=>{window.finishCheck=()=>resolve(Response.json({
              unchanged:true,revision:url.split('=')[1]
            }))});
          }
          if (url==='/api/music' && init.method==='POST' && window.musicChanges<2) {
            window.musicChanges++;
            if (window.musicChanges===1) return Promise.resolve(Response.json({}, {status:400}));
            return Promise.reject(new TypeError('Interrupted'));
          }
          return send(url,init);
        };
        document.dispatchEvent(new Event('visibilitychange'));
      })()`);
      await until('window.finishCheck','pending library check');
      await click('#music-panel .fb-choose');
      assert.equal(await E('window.musicChanges'),0);
      await E('window.finishCheck()');
      await until("window.musicChanges===1 && document.querySelector('.record-notice[data-error]')",'rejected folder');
      await press('refresh');
      await until("window.musicChanges===2 && document.querySelector('.record-notice[data-error]')",'interrupted scan');
      assert(await E(playing + ' && ' + current(0) + ' && ' + audio + '.currentTime>window.beforeFolder'));
      await E("document.dispatchEvent(new Event('visibilitychange'))");
      await until("window.tagChecks>=2 && !document.querySelector('.record-notice[data-error]')",'check after failure');
      console.log('PASS queued POST, invalid folder, interrupted scan, continuous audio');
      await click(row(2) + '[data-record=options]');
      for (const type of ['keyDown','keyUp']) {
        await page.send('Input.dispatchKeyEvent',{ type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27 });
      }
      await until(q('#music-dialog[open]')+' && document.activeElement===' + q(row(2)+'[data-record=options]'),
        'keyboard focus back to the row');
      // Only the visibility of the empty approval layer is simulated.
      await E("document.querySelector('#encounter').hidden=false");
      await until("!document.querySelector('#music-dialog').open && !document.querySelector('#encounter').hidden",'approval unobstructed');
      await E("document.querySelector('#encounter').hidden=true");
      assert(await E(playing));
      await mini('open');
      console.log('PASS keyboard return, approval layer and continuous audio');
    }

    await click(row(0) + '[data-record=star]');
    await click(row(2) + '[data-record=add]');
    await click(row(1) + '[data-record=options]');
    await press('first');
    await tab('queue');
    await until(q(row(0) + '[data-track="1"]'), 'queue priority');
    await click(row(1) + '[data-record=up]');
    await until(q(row(0) + '[data-track="2"]'), 'queue up');
    await press('saveQueue');
    await fill('.music-form input', 'Mix 1');
    await press('save');
    await click(row(0) + '[data-record=remove]');
    await press('next');
    await until(playing + ' && ' + q('.music-info strong') + '.textContent==="Signal & Rain"', 'queue playback');
    await tab('lists');
    await click('[data-card="0"]');
    await click(row(0) + '[data-record=down]');
    await press('rename');
    await fill('.music-form input', 'Night mix');
    await press('save');
    await until(q('.music-sub strong') + '.textContent==="Night mix"', 'rename');
    await press('parent');
    await click('[data-card="1"]');
    await until("document.querySelectorAll('[data-track]').length===3", 'm3u duplicates');
    await press('playList');
    await until(playing + ' && ' + current(1), 'm3u');
    await E(audio + '.currentTime=' + audio + '.duration-.24');
    await until(playing + ' && ' + current(0), 'm3u ended');
    await press('repeat');
    await press('repeat');
    await E(audio + '.currentTime=' + audio + '.duration-.24');
    await until(playing + ' && ' + current(0) + ' && ' + audio + '.currentTime<3', 'repeat one');
    await press('repeat');
    await press('shuffle');
    assert.equal(await E(q(button('shuffle')) + '.ariaPressed'), 'true');
    await press('shuffle');
    await tab('albums');
    await shot('albums');
    await click('[data-card="0"]');
    await until("document.querySelectorAll('[data-track]').length===3", 'album filter');
    await tab('songs');
    await fill('.music-query', 'Echo Signal');
    await until("document.querySelectorAll('[data-track]').length===1", 'artist search');
    assert.equal(await E(q('.music-actions small') + '.textContent'), lang === 'ja' ? '1 曲' : '1 track');
    await tab('stars');
    await until("document.querySelectorAll('[data-track]').length===1", 'favorite');
    await click(row(0) + '[data-record=options]');
    await press('addList');
    assert.equal(await E(q(button('newWithTrack')) + '.textContent'),
      lang === 'ja' ? 'この曲でリストを作る' : 'Create playlist with this track');
    await press('newWithTrack');
    await fill('.music-form input','Sunrise');
    await press('save');
    await tab('lists');
    await click('[data-card="1"]');
    assert(await E(q(row(0) + '[data-track="0"]')));
    await press('delete');
    await press('confirmDelete');
    assert.equal(await E("document.querySelectorAll('[data-card]').length"),2);
    await tab('songs');
    await click(row(2) + '.music-song');
    await until(playing + ' && ' + current(2), 'selected');
    await press('close');
    if (mobile && await E(q('#m-main') + '.classList.contains("dim")')) {
      await E(q('#m-scrim') + '.click()');
      await wait(400);
    }
    await mini('resume');
    assert(await E(audio + '.paused && !frame().playing && !frame().active'));
    await mini('resume');
    await until(playing, 'mini resume');
    await mini('skip');
    await until(q('#music-mini span') + '.textContent.includes("Long track") && ' + playing, 'mini next');
    await click('#input');
    await insert('[say] A calm evening at the harbor.');
    await click('#btn-send');
    await until(q('#transcript .msg.ai'), 'mock reply', 24000);
    await shot('mini');
    await mini('open');
    await press('refresh');
    await until(current(3) + ' && ' + playing + ' && !' + q(button('refresh')) + '.disabled', 'reload tracks');
    await until(q(row(0) + 'strong') + '.textContent==="Harbor Lights"', 'refreshed titles');
    await click(row(0) + '.music-song');
    await until(current(0) + ' && ' + playing, 'first');
    await press('close');
    await E(`window.deck=${audio};window.changes=0;deck.addEventListener('pause',()=>changes++);deck.addEventListener('emptied',()=>changes++);window.t0=deck.currentTime`);
    await enterTavernPlayer();
    if (mobile) {
      for (const [width,height] of [[320,568],[844,390],[768,1024],[390,844]]) {
        await page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile,deviceScaleFactor:1});
        await shot('view-' + width);
        await layout();
        if (width===844) {
          await tavern('back');
          await mode('desk');
          await tavern('music');
          await mode('music');
        }
      }
    }
    await tavern('back');
    await tavern('resume');
    await mode('log');
    await shot('tavern-mini');
    await mini('open');
    await mode('music');
    await tavern('back');
    await mode('log');
    await tavern('back');
    await mode('desk');
    await tavern('retro');
    await until("!document.querySelector('#ult-room')", 'retro');
    assert(await E('deck===' + audio + ' && !deck.paused && deck.currentTime>t0 && changes===0'), 'same uninterrupted audio');
    await mini('open');
    await press('play');
    await E(`const seek=document.querySelector('.record-line input');seek.value=250;seek.dispatchEvent(new Event('input'));
      const v=document.querySelector('.music-mix input');v.value=43;v.dispatchEvent(new Event('input'));window.oldPage=true`);
    await until('Math.abs(deck.currentTime-15)<.2', 'seek');
    if (!mobile) await E(`(()=>{
      // Recreate the combined dev record using this isolated fixture only.
      const key=Object.keys(localStorage).find(k=>/^crunch:music:v1:[a-z0-9-]+$/.test(k));
      const order=JSON.parse(localStorage.getItem(key));
      const stars=JSON.parse(localStorage.getItem(key+':stars'));
      const lists=JSON.parse(localStorage.getItem(key+':lists'));
      if ('${lang}'==='ja') {
        order.stars=stars;
        order.lists=lists.map(({name,ids})=>({name,ids}));
        localStorage.removeItem(key+':stars');
        localStorage.removeItem(key+':lists');
      } else {
        order.stars=[];
        order.lists=[{name:'Obsolete',ids:[]}];
      }
      localStorage.setItem(key,JSON.stringify(order));
    })()`);
    await page.send('Page.reload');
    await until('!window.oldPage && ' + q('#music-mini:not([hidden])') + ' && document.readyState==="complete"', 'passive restore',60000);
    assert(await E(audio + '.paused && !' + audio + '.hasAttribute("src") && Math.abs(' + audio + '.volume-.301)<.01'));
    await mini('resume');
    await until(playing + ' && ' + audio + '.currentTime>14.9', 'resume seek');
    await mini('open');
    await tab('lists');
    assert(await E(q('[data-card="0"] strong') + '.textContent==="Night mix"'));
    await tab('stars');
    assert.equal(await E("document.querySelectorAll('[data-track]').length"),1);
    if (!mobile) {
      await press('shuffle');
      await press('shuffle');
      assert(await E(`(()=>{
        const key=Object.keys(localStorage).find(k=>/^crunch:music:v1:[a-z0-9-]+$/.test(k));
        const order=JSON.parse(localStorage.getItem(key));
        const lists=JSON.parse(localStorage.getItem(key+':lists'));
        return !('stars' in order) && !('lists' in order) && lists.length===1 &&
          !!lists[0].uid && lists[0].name==='Night mix' && lists[0].ids.length===2 &&
          JSON.parse(localStorage.getItem(key+':stars')).length===1;
      })()`));
      console.log('PASS',lang==='ja' ? 'combined dev record migrated' : 'newer split records retained');
    }
    if (name === 'pc-ja') {
      const peer = await browser.page();
      const checkPeer = async (expr, label) => {
        for (let i=0; i<120; i++) {
          if (await peer.eval('!!(' + expr + ')').catch(()=>false)) return;
          await wait(75);
        }
        throw Error('Other tab: ' + label);
      };
      const peerClick = selector => peer.send('Runtime.evaluate',{ expression:q(selector)+'.click()',userGesture:true });
      try {
        await peer.go(base + '/');
        await peer.send('Page.bringToFront');
        await checkPeer(q('#music-mini:not([hidden])') + ' && ' + audio + '.paused','restored');
        assert(await E(playing));
        await peerClick('#music-mini [data-record=resume]');
        await checkPeer(playing,'playing');
        await until(audio + '.paused','handoff to second tab');
        await peerClick('#music-mini [data-record=open]');
        await checkPeer(q(row(1) + '[data-record=star]'),'tracks');
        await peerClick(row(1) + '[data-record=star]');
        await until("document.querySelectorAll('[data-track]').length===2",'stars from second tab');
        await peerClick('[data-tab=lists]');
        await peerClick(button('new'));
        await peer.eval(q('.music-form input') + '.value="New from tab"');
        await peerClick(button('save'));
        await checkPeer("document.querySelectorAll('[data-card]').length===3",'playlist');
        await page.send('Page.bringToFront');
        await press('play');
        await until(playing,'handoff to first tab');
        await checkPeer(audio + '.paused','second tab paused');
        await press('shuffle');
        await press('shuffle');
        await tab('lists');
        assert(await E(q('[data-card="1"] strong')+'.textContent==="New from tab"'));
        await tab('stars');
        assert.equal(await E("document.querySelectorAll('[data-track]').length"),2);
        assert(await E(`Object.keys(JSON.parse(localStorage.getItem('crunch:music:owner'))).sort().join(',')==='id,time'`));
        assert.equal(peer.errors.length,0);
        console.log('PASS two tabs, both playback handoffs and live favorites and playlists');
      } finally { peer.close(); }
    }
    await press('eject');
    await press('forget');
    await until(audio + '.paused && !' + audio + '.hasAttribute("src") && !document.querySelector("[data-track]")', 'forget');
    assert(await E(`Object.keys(localStorage).filter(k=>k.startsWith('crunch:music')).every(k=>!/(Vinyl|Pulse|blob:|\\.wav)/i.test(localStorage[k]+k))`));
    if (name === 'pc-ja') {
      // Exercise the old local picker with the real media element. The
      // compatibility endpoint is the only permitted music request here.
      await press('close');
      await E(`window.oldPage=true;localStorage.removeItem('crunch:music:last')`);
      await page.send('Page.reload');
      await until('!window.oldPage && document.readyState==="complete" && ' + q('#btn-music:not([hidden])'), 'legacy page',60000);
      await E('document.fonts.ready.then(()=>true)');
      await wait(850);
      await E(`(()=>{
        const original=window.fetch;
        window.calls=0;
        window.fetch=(url,init)=>{
          if(!String(url).startsWith('/api/music')) return original(url,init);
          window.calls++;
          return Promise.resolve(new Response('{}',{status:404}));
        };
      })()`);
      await click('#btn-music');
      await until('window.calls===1 && !' + q(button('folder')) + '.disabled', 'local fallback');
      await E(`(()=>{
        const picker=document.querySelector('.record-library input'), files=new DataTransfer();
        const bytes=Uint8Array.from(atob('${tone(88,12).toString('base64')}'),c=>c.charCodeAt(0));
        for (let i=0;i<171;i++) {
          const file=new File([[0,1,3,169].includes(i)?bytes:''], 'Track '+i+(i===170?'.mp4':'.wav'));
          Object.defineProperty(file,'webkitRelativePath',{value:'Songs/'+file.name});
          files.items.add(file);
        }
        picker.files=files.files;picker.dispatchEvent(new Event('change'));
      })()`);
      assert.equal(await E("document.querySelectorAll('[data-track]').length"),80);
      await press('play');
      await until(playing, 'local playing');
      await press('prev');
      await until(current(169) + ' && ' + playing, 'local last page');
      assert.equal(await E("document.querySelectorAll('[data-track]').length"),10);
      await press('next');
      await until(current(0) + ' && ' + playing,'local wrap');
      await press('more');
      await E(`window.held=document.querySelector('[data-at="94"] .music-song');held.focus();
        window.offsetBefore=document.querySelector('.record-tracks').scrollTop`);
      const held = "held===document.activeElement && offsetBefore>0 && offsetBefore===document.querySelector('.record-tracks').scrollTop";
      const endTrack = () => E(audio + '.currentTime=' + audio + '.duration-.24');
      await endTrack();
      await until(playing + ' && ' + q('.music-info strong') + '.textContent==="Track 1"','local ended');
      assert(await E(held),'focus and scroll after end');
      await endTrack();
      await until(playing + ' && ' + q('.music-info strong') + '.textContent==="Track 3"','auto skip bad file');
      assert(await E(held),'focus and scroll after auto skip');
      assert(await E(q('.record-notice') + '.textContent.includes("飛ばしました")'));
      await press('more');
      await press('earlier');
      await click(row(84) + '.music-song');
      await until(audio + '.error && ' + audio + '.paused', 'invalid track stops');
      await wait(450);
      assert(await E(current(84) + ' && ' + audio + '.paused'));
      await press('eject');
      await press('forget');
      assert.equal(await E('window.calls'),1);
      assert(await E('!' + audio + '.hasAttribute("src")'));
      console.log('PASS legacy, 170 audio files, focus and scroll, automatic skip, manual stop, no upload');
    }
    if (name === 'pc-en') {
      await E(`(()=>{
        const original=window.fetch;
        window.batches=[];
        const revision='b'.repeat(32);
        window.fetch=(url,init)=>{
          if(url==='/api/music?ifRevision='+revision) {
            window.sameLarge=true;
            return Promise.resolve(Response.json({unchanged:true,revision}));
          }
          if(url==='/api/music') return Promise.resolve(Response.json({folder:'/demo/Albums',partial:true,revision,
            tracks:Array.from({length:20000},(_,i)=>({id:'id'+i,title:'File '+i,ext:'wav',dir:'Disc'}))
          }));
          if(url==='/api/music/metadata'){
            const ids=JSON.parse(init.body).ids;
            if(ids.length===40 && !window.heldTags){
              window.heldTags=true;
              return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{
                window.interrupted=true;
                reject(new DOMException('Interrupted','AbortError'));
              },{once:true}));
            }
            window.batches.push(ids.length);
            return Promise.resolve(Response.json({tracks:ids.map(id=>({id,artist:'Player '+id,album:'Cloud'}))}));
          }
          return original(url,init);
        };
      })()`);
      await press('close');
      // The current page has no registered folder. Reopen via the folder
      // browser to install the synthetic response without a disk scan.
      await click('#btn-music');
      await press('folder');
      await until(q('#music-panel .fb-choose:enabled'), 'mock folder');
      await click('#music-panel .fb-choose');
      await until('window.batches.length>0', 'visible batch');
      await wait(300);
      assert(await E('batches.reduce((a,b)=>a+b,0)<40'));
      assert.equal(await E("document.querySelectorAll('[data-track]').length"),80);
      assert(await E(q('.record-notice') + '.textContent.includes("playlists")'));
      const visible = await E('batches.length');
      await tab('albums');
      await wait(400);
      assert.equal(await E('batches.length'),visible,'the unread folder does not continually request new previews');
      await tab('songs');
      await fill('.music-query','File 19999.wav');
      await until(q('[data-track="19999"] small') + '?.textContent.startsWith("Player id19999")', 'last visible tag');
      await E("window.found=document.querySelector('.music-song')");
      await press('tagMore');
      await until('window.heldTags','bulk tag request');
      await E(`Object.defineProperty(document,'hidden',{value:true,configurable:true});
        document.dispatchEvent(new Event('visibilitychange'));
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'))`);
      await until('window.interrupted && window.sameLarge','short response after interrupted tags');
      await until('batches.reduce((a,b)=>a+b,0)>400', 'manual tags');
      assert(await E('Math.max(...batches)<=40 && batches.reduce((a,b)=>a+b,0)<450'));
      assert(await E("found===document.querySelector('.music-song')"),'stable search row during tag updates');
      await shot('large');
      console.log('PASS 20000 tracks, visible tags first and 400 requested, interrupted tags resume, async search');
      const fallback = await E(`(async()=>{
        const {createLibraryView}=await import('/js/music-view.js');
        const {libraryOf}=await import('/js/music-library.js');
        const root=document.querySelector('#music-panel').cloneNode(true);
        root.querySelector('.music-tabs').replaceChildren();
        root.querySelector('.music-query').value='';
        const library=libraryOf({tracks:Array.from({length:250},(_,i)=>({id:'m'+i,title:'Song '+i,dir:'',ext:'wav'}))});
        const reads=[];
        const player={library,shelf:{stars:new Set()},order:{queue:[]},tags:{count:0,want:ids=>reads.push(...ids)}};
        const saved=window.IntersectionObserver;
        try {
          window.IntersectionObserver=undefined;
          const view=createLibraryView(root,player,{});
          view.draw();
          view.stop();
          return [root.querySelectorAll('.music-row').length,reads.length];
        } finally { window.IntersectionObserver=saved; }
      })()`);
      assert.deepEqual(fallback,[80,12]);
      console.log('PASS no IntersectionObserver, 80 rows and 12 initial tag requests by ID');
    }
    assert.equal(await E("performance.getEntriesByType('resource').filter(r=>r.name.startsWith('http')&&new URL(r.name).origin!==location.origin).length"),0);
    assert.equal(page.errors.length,0);
    console.log('PASS',name,'controls, queue, lists, M3U, mute, mini, room continuity, reload and forget');
  } catch (error) {
    if (page.errors.length) console.log('JS error types', page.errors.map(e => e.match(/\w+Error/)?.[0]));
    throw error;
  } finally { page.close(); }
}

let browser;
try {
  fs.mkdirSync(sub, { recursive:true });
  fs.mkdirSync(out, { recursive:true });
  const { base } = await startServer({ root, world, port, keep });
  if (process.platform === 'win32') {
    process.env.CHROME_PATH = findBrowser();
    process.env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
    process.env.APPDATA = path.join(home, 'AppData', 'Roaming');
    for (const dir of [process.env.LOCALAPPDATA, process.env.APPDATA]) fs.mkdirSync(dir, { recursive:true });
  }
  browser = await launchBrowser({ group:true, profiles:path.join(scratch,'music-profiles') });
  assert(browser, 'Browser unavailable');
  keep.track(browser.pid, 'browser', process.platform !== 'win32');
  for (const mobile of [false,true]) for (const lang of ['ja','en']) {
    if (!only || only === (mobile ? 'phone-' : 'pc-') + lang || (crt && lang==='ja')) await run(browser, base, mobile, lang);
  }
} finally {
  if (browser) { await browser.close(); keep.stop(browser.pid); }
  await cleanup();
}
