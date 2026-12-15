// The glass follows the achievement. Only the finish follows VISUAL.
const flights={
  combo:[0,4,3,5,4,5],
  chain:[3,0,5,4,3,5],
  battle:[4,3,0,5,4,5],
};
const cordial=[0xe2eafa,0x48caff,0x40ffab,0xff445c,0xffbc26,0xf65bd8,0xffeb83];
export function flight({track,stage,look}) {
  if (!Object.hasOwn(flights,track) || !Number.isInteger(stage) || stage<1 || !Number.isInteger(look) || !cordial[look]) return;
  // Above MAX, rotate the spectrum once per six rounds without changing the stage label.
  const phase=look===6 && stage>6 ? (stage-6)%6/6 : 0;
  return {type:flights[track][Math.min(stage,6)-1],color:cordial[look],look,phase};
}

// A small counterpart to the poured glass, also visible while phone WebGL sleeps.
const bowls={
  0:'M7 9H28V35H7Z M28 14H35V28H28 M12 14V30M17 14V30',
  3:'M3 10H37L20 26Z M20 26V36M11 36H29',
  4:'M13 5H27L25 21Q20 29 15 21Z M20 25V36M12 36H28',
  5:'M9 10H31Q36 27 20 27Q4 27 9 10Z M20 27V36M11 36H29',
};

export function flightNotice(signal) {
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
  let timer;
  function clear() {
    clearTimeout(timer);
    plate.remove();
  }
  signal.addEventListener('abort',clear);
  document.addEventListener('visibilitychange',clear,{signal});
  return ({title,sub,stage,soft,quiet},{type,color,look,phase},header)=>{
    if (soft && plate.isConnected && !plate.classList.contains('soft')) return;
    clear();
    plate.className='ult-flight'+(soft?' soft':'')+(look>=5?' prism':'')+(look===6?' royal':'')+(quiet || soft?' still':'');
    plate.style.setProperty('--pour','#'+color.toString(16).padStart(6,'0'));
    plate.style.setProperty('--steps',Math.min(6,stage));
    plate.querySelector('linearGradient').setAttribute('gradientTransform',`rotate(${phase*360} .5 .5)`);
    plate.querySelector('path').setAttribute('d',bowls[type]);
    plate.querySelector('strong').textContent=title;
    plate.querySelector('small').textContent=sub;
    (header || document.body).append(plate);
    if (!quiet && !soft && !matchMedia('(prefers-reduced-motion: reduce)').matches)
      plate.animate([{opacity:.4,translate:'-16px 0'},{opacity:1,translate:'0 0'}],{duration:190});
    timer=setTimeout(clear,soft?1450:2150);
  };
}
