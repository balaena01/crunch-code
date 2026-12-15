// Exercise the actual overlays with local sample events. No rule decisions,
// installation requests or edits to the workspace leave the test page.
import assert from 'node:assert/strict';

export async function checkNotices({page,phone,E,click,shot,sleep,action,mode}) {
  await action('resume');
  await mode('log');
  await E(`(async()=>{
    const {SkillSmithUI}=await import('/js/skill-smith.js');
    const {RulesReview}=await import('/js/rules-review.js');
    const {Hazard}=await import('/js/hazard.js');
    const {celebrate}=await import('/js/celebrate.js');
    const sm=new SkillSmithUI({celebrate}),rv=new RulesReview({}),hz=new Hazard({});
    const rule={id:'example',kind:'path',pattern:'logs/**',path:'logs/night.txt',text:'Keep the original log files.'};
    sm.sessionId='sample';
    sm.ui={place:'repo',confirm:false};
    sm.data={name:'watch-lights',skill:{description:'Compare the evening reports and list the lights that need attention.',look:{icon:'🛠',color:'#ffbd75'}},
      checks:['header','syntax','size','paths'].map(id=>({id,ok:true})),tests:[{command:'check lights'}],
      places:{repo:{rel:'.crunch-code/skills/watch-lights',prohibited:[rule]},home:{rel:'skills/watch-lights'}},text:'Check the lights.'};
    sm.root.hidden=false;
    sm.render();
    window.reviews={sm,rv,hz,rule,sample:sm.data};
  })()`);
  const fits=async (card,body,foot)=>{
    await sleep(290);
    const metrics=await E(`(()=>{
      const card=document.querySelector('${card}'),body=card.querySelector('${body}');
      const controls=[...card.querySelectorAll('${foot} button')].map(b=>{
        const r=b.getBoundingClientRect();
        return r.height>=43 && r.top>=0 && r.bottom<=innerHeight+1 && r.left>=0 && r.right<=innerWidth+1;
      });
      return {width:body.scrollWidth-body.clientWidth,height:body.clientHeight,controls,
        theme:getComputedStyle(card).getPropertyValue('--accent').trim()};
    })()`);
    assert(metrics.theme && metrics.width<=1 && metrics.height>45 && metrics.controls.length>=2 &&
      metrics.controls.every(Boolean),card+' '+JSON.stringify(metrics));
  };
  const skill=()=>fits('.sm:not([hidden]) .sm-card','.sm-body','.sm-foot');
  const rules=()=>fits('.rv:not([hidden]) .rv-card','.rv-list','.rv-foot');
  const warning=()=>fits('.hazard:not([hidden]) .hz-card','.hz-body','.hz-actions');
  await skill();
  await shot('skill-install');
  assert(await E('reviews.sm.root.querySelector(".sm-install").disabled'));
  await E('reviews.sm.root.querySelector(".sm-prohibited input").click()');
  assert(!await E('reviews.sm.root.querySelector(".sm-install").disabled'));
  await click('.sm:not([hidden]) .sm-foot button:nth-child(2)');
  await skill();
  await shot('skill-revise');
  await E('reviews.sm.close()');
  assert.equal(await E('Array.from(document.querySelectorAll(".sm-reopen")).filter(b=>b.offsetWidth).length'),1);
  await shot('skill-reopen');
  await E(`reviews.sm.installed({sessionId:'sample',name:'watch-lights'},'sample')`);
  assert(await E('!reviews.sm.reopenBtn.offsetWidth'),'the review shortcut disappears on installation');
  await sleep(350);
  await shot('skill-notice');
  await E(`reviews.sm.close(true); reviews.rv.open({gateId:'fixture',files:[{file:'AGENTS.md'}],candidates:[
    {cid:'1',kind:'checked',text:reviews.rule.text,paths:['logs/**'],commands:[],examples:[],source:{file:'AGENTS.md',line:4,quote:reviews.rule.text}},
    {cid:'2',kind:'instruction',text:'Record the work before moving on.',paths:[],commands:[],examples:[],source:{file:'AGENTS.md',line:8}}
  ]})`);
  await rules();
  await shot('rules-review');
  await E('reviews.rv.root.querySelector(".rv-choice button.decline").click()');
  assert.equal(await E('reviews.rv.choice.get("1")'),'decline');
  await E(`reviews.rv.root.hidden=true; reviews.hz.open({id:'mock-call',target:'logs/night.txt',
    prohibited:{kind:'path',hits:[reviews.rule],items:[reviews.rule],why:'Record a change from the night shift.'}})`);
  await warning();
  await shot('prohibited');
  await click('.hazard:not([hidden]) .hz-stop');
  assert(await E('reviews.hz.isOpen && !reviews.hz.hold'),'a quick tap does not decide a warning');
  if (phone) for (const [width,height] of [[320,568],[568,320]]) {
    await page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:1});
    await warning();
    await shot('prohibited-'+width);
    await E('reviews.hz.root.hidden=true;reviews.rv.root.hidden=false');
    await rules();
    await shot('rules-review-'+width);
    await E('reviews.rv.root.hidden=true;reviews.sm.data=reviews.sample;reviews.sm.root.hidden=false;reviews.sm.render()');
    await skill();
    await shot('skill-install-'+width);
    await E('reviews.sm.root.hidden=true;reviews.hz.root.hidden=false');
  }
  console.log('ok   skill installation gate, revise, reopen, rule review, warning and hold controls');
}
