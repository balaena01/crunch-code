// Slow just the local test room, without blocking the mock server or the UI.
import assert from 'node:assert/strict';

export async function checkShortcut({E,click,wait,sleep}) {
  if (await E('document.querySelector("#m-menu-btns #btn-ultimate") !== null')) {
    await click('#m-open-menu');
    await sleep(400);
  }
  await E("document.getElementById('btn-ultimate').scrollIntoView({block:'nearest'})");
  await wait(`(() => {
    const b=document.getElementById('btn-ultimate'), opt=document.getElementById('btn-options');
    const l=b.getBoundingClientRect(), r=opt.getBoundingClientRect();
    return b.nextElementSibling===opt && b.title.includes('3D') && b.title===b.getAttribute('aria-label')
      && l.width>0 && l.left>=0 && l.right<=r.left && r.right<=innerWidth && l.top===r.top
      && [b,opt].every(el=>{
        const rect=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
      });
  })()`,'3D and OPTIONS visible together');
  await click('#btn-ultimate');
  assert(await E("JSON.parse(localStorage.getItem('adhd-herness:settings:v1')).ultimate"),'shortcut saves 3D');
}

export async function checkArrival({page,E,click,wait,visible,shot,renderer,reload,mode,flat,phone,sleep}) {
  const gate="document.getElementById('ult-arrival')";
  const stage="document.getElementById('ult-room')";
  const logo=async compact=>{
    const file=compact?'icon/icon-128.png':'logo/crunch-logo.png';
    await wait(`document.querySelector('.ult-mark img')?.currentSrc.endsWith('/assets/branding/${file}') &&
      document.querySelector('.ult-mark img').naturalWidth>0`,'official logo loaded');
    await visible('.ult-mark img');
    await visible('.ult-nav');
    assert(await E(`document.querySelector('.ult-mark img').getBoundingClientRect().right <=
      document.querySelector('.ult-nav').getBoundingClientRect().left`),'logo fits beside navigation');
  };
  const ready=async()=>{
    await renderer();
    await wait('!'+gate+'.open','arrival screen released');
  };
  const intercept=`(()=>{
    const fetchBefore=window.fetch;
    window.fetch=async (url,init)=>{
      const key=new URL(url,location.href).pathname;
      if (key==='/assets/ultimate/irradiance.bin') await new Promise(ok=>window.releaseRoom=ok);
      if (key==='/assets/ultimate/dynamics.wasm' && window.withoutDynamics) return new Response(null,{status:404});
      return fetchBefore(url,init);
    };
  })()`;
  const covered=async()=>{
    await wait(gate+'.open && '+gate+'.dataset.stage==="assets" && window.releaseRoom','room behind loading screen');
    await visible('.ult-port');
    await visible('#ult-arrival-status');
    assert(await E(gate+'.contains(document.elementFromPoint(innerWidth/2,innerHeight/2))'),'screen covers the scene');
    assert(await E('!document.querySelector(".ult-flat").getClientRects().length'),'no temporary flat host');
    assert(await E(gate+'.scrollWidth<='+gate+'.clientWidth && '+gate+'.scrollHeight<='+gate+'.clientHeight'),'loading screen fits');
  };
  await E(intercept);
  if (flat) await click('#opt-ultimate');
  else {
    await click('.opt-close');
    await checkShortcut({E,click,wait,sleep});
  }
  if (flat) {
    await ready();
    assert(await E('!!document.querySelector(".ult-flat").getClientRects().length'),'usable fallback without WebGL');
    console.log('ok   light view replaces the loading screen on unsupported browsers');
    return;
  }
  await covered();
  await wait('document.querySelector("#ult-arrival-title img.ready")','loading screen logo');
  await visible('#ult-arrival-title img');
  await wait('parseInt(document.querySelector(".ult-arrival-count").textContent)>8','progress from asset requests');
  await shot('arrival');
  await E('releaseRoom()');
  await ready();
  await mode('desk');
  assert.equal(await E(stage+'.dataset.dynamics'),'wasm','C++ runtime loaded');
  await logo(false);
  await shot('arrival-room');
  if (phone) {
    for (const width of [320,375,390]) {
      await page.send('Emulation.setDeviceMetricsOverride',{width,height:width===320?568:844,deviceScaleFactor:2,mobile:true});
      await sleep(240);
      await logo(width===320);
      if (width!==390) await shot('arrival-room-'+width);
    }
  }
  console.log('ok   progress follows real asset responses, room with WebAssembly rendered');
  // Leave the URL free of a session hash, as on a normal visit to the bar.
  await page.send('Page.addScriptToEvaluateOnNewDocument',{source:intercept+`;
    const earlyFetch=window.fetch;
    window.fetch=async (url,init)=>{
      if(new URL(url,location.href).pathname==='/api/config') await new Promise(ok=>window.releaseConfig=ok);
      return earlyFetch(url,init);
    };`});
  await E("history.replaceState(null,'',location.pathname)");
  await reload();
  await wait('window.releaseConfig && '+gate+'.open','saved mode covers first boot');
  await shot('arrival-boot');
  await E('window.withoutDynamics=true;releaseConfig()');
  await covered();
  await E('releaseRoom()');
  await ready();
  assert.equal(await E(stage+'.dataset.dynamics'),'baked','WebGL survives missing Wasm');
  console.log('ok   cold boot, live room preserved on missing Wasm');
  await E("history.replaceState(null,'',location.pathname)");
  await reload();
  await wait('window.releaseConfig && '+gate+'.open','boot before early exit');
  await wait('!'+gate+'.querySelector("button").hidden','return shortcut during session restoration',5300);
  await visible('#ult-arrival button');
  await E('releaseConfig()');
  await covered();
  if (phone) {
    await page.send('Emulation.setDeviceMetricsOverride',{width:667,height:320,deviceScaleFactor:2,mobile:true});
    await sleep(270);
    await visible('.ult-port');
    await visible('#ult-arrival button');
    await visible('#ult-arrival-status');
  }
  await shot('arrival-slow');
  await click('#ult-arrival button');
  await wait('!'+gate+'.open && !'+stage,'return to 2D during load');
  await E('releaseRoom()');
  await sleep(460);
  assert(await E('!'+gate+'.open && !'+stage+' && !document.documentElement.hasAttribute("data-tavern")'),'late assets ignored');
  console.log('ok   early 2D exit, delayed response ignored');
  const saved="JSON.parse(localStorage.getItem('adhd-herness:settings:v1'))";
  assert.equal(await E(saved+'.ultimate'),false);
  await reload();
  await wait('window.releaseConfig','2D boot');
  assert(!await E(gate+'.open'),'no cover after choosing 2D');
  await E('releaseConfig()');
  await wait('document.querySelector("#log-session:not([hidden])")','2D log restored');
  assert(await E('!'+stage+' && !window.releaseRoom'),'no room assets on 2D boot');

  // Restore the saved preference but cancel before the initial configuration arrives.
  await E(`localStorage.setItem('adhd-herness:settings:v1',JSON.stringify({...${saved},ultimate:true}))`);
  await reload();
  await wait('window.releaseConfig && '+gate+'.open && !'+gate+'.querySelector("button").hidden','early return button');
  await click('#ult-arrival button');
  await E('releaseConfig()');
  await wait('document.querySelector("#log-session:not([hidden])")','2D log after cold cancel');
  assert.equal(await E(saved+'.ultimate'),false);
  assert(await E('!'+gate+'.open && !'+stage+' && !window.releaseRoom'),'cancelled before the room module');
  console.log('ok   early exit before session restoration, 2D preference survives reload');
}
