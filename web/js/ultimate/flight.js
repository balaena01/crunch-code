// The glass follows the achievement. Only the finish follows VISUAL.
const flights={
  combo:[0,4,3,5,4,5],
  chain:[3,0,5,4,3,5],
  battle:[4,3,0,5,4,5],
  prize:[0,3,4,5,4,5],
  milestone:[3,0,3,4,5,5],
  victory:[0,3,0,4,5,5],
  payout:[4,3,5],
};
const cordial=[0xe2eafa,0x48caff,0x40ffab,0xff445c,0xffbc26,0xf65bd8,0xffeb83];
export function flight({track,stage,look}) {
  if (!Object.hasOwn(flights,track) || !Number.isInteger(stage) || stage<1 || !Number.isInteger(look) || !cordial[look]) return;
  // Above MAX, rotate the spectrum once per six rounds without changing the stage label.
  const phase=look===6 && stage>6 ? (stage-6)%6/6 : 0;
  const types=flights[track];
  return {type:types[Math.min(stage,types.length)-1],color:cordial[look],look,phase};
}

// A small counterpart to the poured glass, also visible while phone WebGL sleeps.
const bowls={
  0:'M7 9H28V35H7Z M28 14H35V28H28 M12 14V30M17 14V30',
  3:'M3 10H37L20 26Z M20 26V36M11 36H29',
  4:'M13 5H27L25 21Q20 29 15 21Z M20 25V36M12 36H28',
  5:'M9 10H31Q36 27 20 27Q4 27 9 10Z M20 27V36M11 36H29',
};

export function flightNotice(signal,header) {
  const plate=document.createElement('div');
  plate.setAttribute('role','status');
  plate.innerHTML=`<svg viewBox="0 0 40 40" aria-hidden="true">
    <defs><linearGradient id="ult-prism" x2="0" y2="1">
    ${['#ff5973','#ffcb50','#75ff93','#55eaff','#ad71ff'].map((c,i)=>`<stop offset="${i/4}" stop-color="${c}"/>`).join('')}
    </linearGradient></defs>
    <path stroke="#fff7d6" stroke-width="1.6" stroke-linejoin="round"/>
    <g fill="#fff" opacity=".85"><circle cx="18" cy="13" r="1.5"/><circle cx="22" cy="17" r="1"/><circle cx="19" cy="20" r=".8"/></g>
    <path fill="white" d="M6 0L7 4L11 5L7 6L6 10L5 6L1 5L5 4Z M33 23L34 28L39 29L34 30L33 35L32 30L27 29L32 28Z"/>
    <path class="crown" fill="#ffd576" d="M11 2L16 5L20 0L24 5L29 2L27 8H13Z"/>
  </svg><div><strong></strong><small></small></div><i aria-hidden="true"></i>`;
  let timer,frame,locked=false;
  const pending=[];
  function clear() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    locked=false;
    plate.remove();
  }
  function reset() {
    pending.length=0;
    clear();
  }
  signal.addEventListener('abort',reset);
  document.addEventListener('visibilitychange',reset,{signal});
  function show(event,recipe,lowFlash) {
    const {title,sub,stage,soft,quiet,track,hold,counter}=event;
    const {type,color,look,phase}=recipe;
    if (locked && track!=='payout') {
      // Queue only the labels. Serving again would pay overflow twice.
      if (!soft && !event.noticeOnly && pending.length<6) pending.push([event,recipe,lowFlash]);
      return;
    }
    if (soft && plate.isConnected && !plate.classList.contains('soft')) return;
    clear();
    locked=track==='payout';
    plate.className='ult-flight'+(soft?' soft':'')+(look>=5?' prism':'')+(look===6?' royal':'')+(quiet || soft || lowFlash?' still':'');
    plate.classList.toggle('award',!!event.award);
    plate.classList.toggle('table',!!event.table);
    plate.classList.toggle('payout',locked);
    plate.classList.toggle('counting',!!counter);
    plate.style.setProperty('--pour','#'+color.toString(16).padStart(6,'0'));
    plate.style.setProperty('--steps',Math.min(6,stage));
    plate.querySelector('linearGradient').setAttribute('gradientTransform',`rotate(${phase*360} .5 .5)`);
    plate.querySelector('path').setAttribute('d',bowls[type]);
    plate.querySelector('strong').textContent=title;
    const detail=plate.querySelector('small');
    detail.textContent=sub;
    (header() || document.body).append(plate);
    if (counter) {
      const tick=()=>{
        detail.textContent=counter();
        frame=requestAnimationFrame(tick);
      };
      tick();
    }
    if (!quiet && !soft)
      plate.animate([{opacity:.4,translate:'-16px 0'},{opacity:1,translate:'0 0'}],{duration:190});
    timer=setTimeout(()=>{
      clear();
      if (pending.length) show(...pending.shift());
    },hold ?? (soft?1450:2150));
  }
  show.place=()=>{
    if (!plate.isConnected) return;
    const parent=header() || document.body;
    if (plate.parentElement!==parent) parent.append(plate);
  };
  return show;
}
