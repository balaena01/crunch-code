// Short mechanical transients and resonances routed through the existing
// master, limiter, voice budget and reverb. No samples or separate audio clock.
import { hoist, phonograph, printer, watch } from './motion.js';
import { prepareGlass, breakGlass } from './glass-sound.js';

export function tavernSound(sfx,signal,buttons=document,position=()=>null) {
  prepareGlass();
  // Use the same C major pentatonic pitch ladder as the counter and raid.
  const pitch=i=>261.63 * 2**(Math.floor(i/5)+[0,2,4,7,9][i%5]/12);
  let step=0;
  let pickupNote=0, lastPickup=-Infinity, cancelPickup;
  const cue=(name,detail)=>{
    if (name==='glassPickup') {
      cancelPickup?.();
      if (signal.aborted || sfx.muted) return;
      // The gesture handler may still be unlocking audio on the first touch.
      // Keep only this gesture and never queue a sound on a blocked clock.
      if (!sfx.ctx && !sfx.live) sfx.init?.();
      const ctx=sfx.ctx;
      if (!sfx.live && ctx && ctx.state!=='closed') {
        const expires=performance.now()+80;
        const cancel=()=>{
          clearTimeout(timer);
          ctx.removeEventListener('statechange',ready);
          cancelPickup=null;
        };
        const ready=()=>{
          cancel();
          if (sfx.ctx===ctx && sfx.live && performance.now()<=expires) cue(name,detail);
        };
        const timer=setTimeout(cancel,80);
        cancelPickup=cancel;
        ctx.addEventListener('statechange',ready,{once:true,signal});
        return;
      }
    }
    if (!sfx.live) return;
    const quiet=sfx.recordPlayer?.playing && !['blocked','error','approval','done'].includes(name);
    const gain=quiet ? .57 : 1;
    const tone=(t,f,end,dur,level,pan=0,wet=.16,type='sine')=>
      sfx.tone({t,f,f2:end,dur,vol:level*gain,pan,wet,type,a:.002});
    const grain=(t,f,end,dur,level,pan=0,q=1.3)=>
      sfx.noise({t,f,f2:end,dur,vol:level*gain,pan,q,wet:.1});
    const latch=(t,pan,force=1)=>{
      grain(t,2700,980,.024,.092*force,pan);
      tone(t+.005,285,128,.07,.076*force,pan,.06,'triangle');
      grain(t+.036,1400,2400,.012,.03*force,pan);
    };
    const ring=(t,f,level,pan,dur=.62)=>{
      tone(t,f,0,dur,level,pan,.38);
      tone(t,f*2.016,0,dur*.62,level*.38,pan,.23);
      tone(t,f*3.31,0,dur*.28,level*.18,pan,.25);
    };
    const paper=(t,pan)=>{
      grain(t,4100,1700,.134,.084,pan,.86);
      grain(t+.07,900,4800,.132,.062,pan*.42,.8);
      tone(t+.135,152,83,.1,.082,pan*.42,.06);
    };
    const gate=(key,ms)=>sfx.gate('tavern-'+key,ms);
    switch (name) {
      case 'key': {
        step++;
        if (!gate(name,19)) return;
        const {kind,combo,crit}=detail;
        const pan=Math.random()*.36-.18;
        grain(0,kind==='space'?940:2950,1350,.021,.064,pan);
        tone(.002,kind==='space'?174:276+Math.random()*32,122,.044,.044,0,.045,'triangle');
        sfx.shepard({step,dur:.123,vol:.024*gain,pan,harmony:combo>=100?3:combo>=50?2:combo>=25?1:0});
        if (crit) ring(.023,pitch(8),.029,pan,.35);
        break;
      }
      case 'erase':
        grain(0,1900,470,.046,.095,-.08);
        sfx.shepard({step:--step,dur:.096,vol:.021*gain,type:'triangle'});
        break;
      case 'enter':
        if (detail?.combo && !sfx.typingOff) {
          const arp=[0,4,7,12,16,19,24].slice(0,2+Math.floor(detail.combo/12));
          arp.forEach((n,i)=>sfx.shepard({step:step+n,t:.024+i*.043,dur:.31,vol:.039*gain,
            harmony:detail.mult>=12?2:detail.mult>=3?1:0,pan:(i/arp.length-.5)*.43}));
          step+=arp.at(-1);
        }
        latch(0,-.14);
        break;
      case 'send':
        if (!gate('send',80)) return;
        tone(.012,pitch(2),pitch(7),.106,.042,-.09,.26);
        break;
      case 'ticket': {
        if (!gate(name,260)) return;
        const pan=position(printer)??-.34;
        tone(0,146,305,.39,.033,pan,.09,'triangle');
        for (let i=0;i<7;i++) grain(.028+i*.046,1300+i*95,850,.036,.062,pan);
        paper(.31,pan);
        latch(.495,pan,.74);
        break;
      }
      case 'report':
        if (!gate(name,360)) return;
        paper(.04,.29);
        ring(.18,659,.036,.18,.48);
        break;
      case 'needle': {
        if (!gate(name,160)) return;
        const pan=position(phonograph)??.22;
        latch(0,pan,.77);
        grain(.08,1800,760,.38,.031,pan,.65);
        grain(.174,3200,0,.013,.06,pan);
        break;
      }
      case 'lift':
        grain(0,500,2400,.058,.065,position(phonograph)??.12);
        latch(.07,position(phonograph)??.22,.6);
        break;
      case 'grind': {
        const pan=position(hoist)??-.31;
        grain(0,1530+Math.random()*620,830,.05,.039,pan,3.31);
        tone(.006,161,90,.045,.024,pan,.09,'triangle');
        break;
      }
      case 'sand': {
        const pan=position(watch)??.25;
        grain(.008,4700,1390,.12,.036,pan,.84);
        tone(0,detail%2?1175:1397,0,.075,.026,pan,.28);
        if (detail%4===3) sfx.shepard({step:detail,t:.071,dur:.53,vol:.022*gain,pan});
        break;
      }
      case 'tool': {
        const {kind,n}=detail;
        const pan=position(hoist)??-.31;
        if (kind==='scan') {
          grain(0,4310,2720,.018,.042,pan);
          tone(0,1175,0,.64,.029,pan,.58);
          tone(.16,1175,0,.47,.008,pan*.6,.43);
        } else if (kind==='read') {
          grain(0,1800,5100,.101,.064,pan,.86);
          grain(.076,750,320,.083,.058,pan,1.22);
        } else if (kind==='search') {
          grain(0,4360+Math.random()*410,3200,.015,.052,pan,2.71);
          if (n%6===0) ring(.008,1568,.019,pan,.31);
        } else if (kind==='exec') {
          for (let i=0;i<3;i++) grain(i*.033,2570+Math.random()*740,1130,.014,.044,pan,2.2);
          tone(.01,215,112,.058,.043,pan,.066,'triangle');
        } else if (kind==='forge') {
          tone(0,126,54,.117,.149,pan,.09);
          grain(.014,5200,2300,.139,.068,pan,.78);
          sfx._clink({base:881,vol:.047*gain,decay:.32,pan,partials:4});
        } else if (kind==='summon') {
          ring(0,pitch(7+n%6),.027,pan,.64);
          tone(.042,pitch(4+n%6),0,.59,.019,pan,.54,'triangle');
        } else if (kind==='rummage') {
          grain(0,2340,713,.102,.065,pan);
          if (n%2===1) latch(.033,pan,.47);
        } else {
          latch(0,pan,.44);
          tone(.055,220,330,.126,.026,pan,.21);
        }
        break;
      }
      case 'glassPickup': {
        // Let every successful lift speak. Thin only the overlapping rim tones.
        const now=sfx.ctx?.currentTime??performance.now()/1000;
        const quick=now-lastPickup<.115;
        lastPickup=now;
        const pan=position(detail)??0;
        const rim=pitch([11,10,11,12][pickupNote++%4])*(.99+.02*Math.random());
        grain(0,1670,610,.026,.074,pan,.95);
        tone(0,326,174,.078,.062,pan,.06,'triangle');
        tone(.004,rim,0,quick?.15:.26,quick?.026:.038,pan,.22);
        if (!quick) tone(.004,rim*1.017,0,.147,.013,pan,.16);
        tone(.005,rim*2.63,0,.083,.012,pan,.14);
        break;
      }
      case 'glass': {
        if (!gate(name,70)) return;
        const pan=position(detail)??-.3;
        const detune=1+(Math.random()-.5)*.055;
        // Keep the wood impact under the glass, on the same audio clock.
        breakGlass(sfx,gain,pan);
        grain(0,3900*detune,960,.053,.082,pan,.79);
        tone(.001,245*detune,108,.106,.049,pan,.07,'triangle');
        grain(.003,810,340,.074,.051,pan,1.1);
        break;
      }
      case 'tap': {
        const {n,stage,crit,light,voice}=detail;
        const force=.79+.13*stage+(crit ? .41 : 0);
        const pan=.18+Math.random()*.14;
        if (!light) {
          grain(0,3200+Math.random()*900,800,.018,.11*force,pan);
          tone(0,190,73,.071+.009*stage,.12*force,pan,.05);
          if (voice===0) grain(.003,980,460,.068,.17*force,pan);
          if (voice===1) sfx._clink({t:.004,base:1760,vol:.034*force*gain,decay:.18,pan});
          if (voice===2) tone(.004,1568,1175,.13,.045*force,pan,.32);
          if (stage>=2 || crit) sfx.sub({f:75,f2:36,dur:.18+stage*.027,vol:gain*force*.147});
        }
        const rising=(n-1)%15;
        tone(.01,pitch(rising+5),0,.143,.025,pan,.31,'triangle');
        for (let i=0;i<1+stage+(crit?2:0);i++) {
          sfx._clink({t:.015+i*.026,base:2100+rising*67+Math.random()*250,
            vol:.022*gain/(1+.22*i),decay:.105,partials:3,pan});
        }
        if (!light && gate('brass',82)) {
          const f=pitch(crit?11:9);
          ring(.004,f,.045*force,.22,.71);
          tone(.01,f*1.009,0,.37,.028,.18,.43);
        }
        if (rising===14 || crit) ring(.05,pitch(13),.052,-.15,1.03);
        break;
      }
      case 'card':
        paper(0,detail%2 ? .23 : -.28);
        grain(.11,750,140,.07,.105);
        break;
      case 'reels':
        if (!detail.from) {
          latch(0,.27,1.23);
          tone(.012,89,192,.35,.066,.23,.12,'triangle');
          grain(.03,390,1800,.26,.106,.22,.84);
        }
        for (let t=detail.from;t<detail.from+detail.dur;t+=.061)
          grain(t,1300+Math.random()*850,920,.031,.042,Math.random()*.5-.25,2);
        break;
      case 'stopReel': {
        const pan=(detail-2)*.2;
        latch(0,pan,1.16);
        tone(0,175,53,.108,.146,pan);
        ring(.02,pitch(4+detail),.026,pan,.28);
        break;
      }
      case 'tick':
        if (!gate('switch',49)) return;
        latch(0,.04,.6);
        tone(.01,860,1160,.048,.024,.03,.23);
        break;
      case 'back':
      case 'open': {
        if (!gate('switch',67)) return;
        const back=name==='back';
        latch(0,back?-.18:.14);
        grain(.014,back?1800:430,back?430:1800,.14,.052,0,.77);
        tone(.025,back?784:523,back?523:784,.13,.031,back?-.16:.16,.32);
        break;
      }
      case 'switch':
        if (!gate('switch',80)) return;
        paper(0,-.23);
        ring(.1,587,.025,.11,.31);
        break;
      case 'approval':
      case 'blocked':
        if (!gate('attention',290)) return;
        latch(0,0,1.6);
        tone(0,182,85,.31,.112);
        ring(.038,pitch(7),.077,-.16,.5);
        ring(.198,pitch(5),.066,.15,.53);
        if (detail==='high' || name==='blocked') ring(.41,pitch(7),.063,0,.67);
        break;
      case 'clear': {
        const rank=Math.max(0,['D','C','B','A','S'].indexOf(detail));
        sfx.sub({f:89,f2:46,dur:.34,vol:.125*gain});
        for (let i=0;i<3+rank;i++) ring(.07*i,pitch(3+i),.039,(i-2)*.105,.53+.064*i);
        if (rank>1) sfx.brass({t:.22,notes:[0,4,7,14],dur:.28+rank*.085,vol:.036*gain});
        break;
      }
      case 'done':
        if (!gate(name,400)) return;
        ring(0,pitch(4),.052,-.18,.54);
        ring(.12,pitch(7),.047,.1,.74);
        ring(.245,pitch(10),.036,.2,.77);
        break;
      case 'approved':
        latch(0,.07);
        ring(.048,880,.043,.13,.37);
        break;
      case 'cross':
        if (!gate(name,300)) return;
        paper(0,.38);
        ring(.12,784,.042,.36,.46);
        break;
      case 'error':
      case 'denied':
        if (!gate('error',180)) return;
        for (const t of [0,.128]) {
          latch(t,-.07);
          tone(t+.01,330,165,.145,.074,-.08,.1,'triangle');
        }
        break;
    }
  };
  sfx.tavern=cue;
  signal.addEventListener('abort',()=>{
    cancelPickup?.();
    if (sfx.tavern===cue) sfx.tavern=null;
  },{once:true});
  // Run in capture so keys that move into a different panel still sound once.
  buttons.addEventListener('click',e=>{
    const b=e.target.closest?.('button');
    if (!b || b.disabled || b.getAttribute('aria-disabled')==='true') return;
    const action=b.dataset.action;
    if (action==='tap' || b.closest('#encounter,.record-tracks') || b.matches('[data-record="play"],[data-record="prev"],[data-record="next"]')) return;
    if (action==='back' || b.matches('[data-record="cancel"],.opt-close,.sw-close,.ns-close')) cue('back');
    else if (action && !['retro','sound','more'].includes(action)) cue('open');
    else if (b.closest('#ult-ui,.input-tools,.model-menu,.modal,.ult-tools-page')) cue('tick');
  },{capture:true,signal});
  return cue;
}
