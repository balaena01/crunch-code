// A read-only view of the live ARENA, sampled on rendered frames. A skipped
// frame must never advance a job, reveal its text or pay a reward twice.
import { ease } from './motion.js';

const clamp=x=>Math.max(0,Math.min(1,x));
const heatColors=[[.034,.68,1],[.04,1,.48],[1,.092,.038],[1,.58,.046]];
const colors={
  scan:[.03,.99,.81], read:[.25,.74,1], search:[1,.54,.06], exec:[.21,1,.45],
  forge:[1,.204,.035], summon:[.66,.148,1], rummage:[1,.68,.196], generic:[.027,.88,.91],
};
export const patterns=['starfall','spiral','sunburst','lightning','fireworks','marquee','ripple','fountain'];
export const jobs=Object.keys(colors);
const heights=[.09,.31,.47,.61,.75,.92];
const motifs={
  combo:[.023,.761,1],chain:[.09,.96,.68],rank:[1,.63,.123],level:[1,.528,.13],
  card:[.44,.337,1],think:[.387,.252,1],raid:[1,.192,.029],money:[1,.51,.043],
  special:[.146,.64,1],payout:[1,.54,.052],finale:[1,.63,.147],
};

export class Activity {
  constructor() {
    this.phase='idle';
    this.age=this.charge=this.drop=this.pulse=this.burst=this.intensity=0;
    this.serial=0;
    this.start=this.beatAt=this.keyAt=this.phaseAt=this.stampAt=-1e6;
    this.stars=0;
    this.job='generic';
    this.clock=0;
    this.show=null;
  }

  celebrate(at,level,kind,styles,tier,delay=0,duration) {
    const n=Math.max(1,Math.min(5,level));
    if (this.show && at<this.show.until && kind!=='payout' && kind!=='finale'
      && (n<this.show.level || this.show.kind==='payout' || this.show.kind==='finale')) return;
    const mask=patterns.reduce((bits,key,i)=>styles.includes(key)?bits|(1<<i):bits,0);
    const color=(kind==='combo'||kind==='chain') && tier ? heatColors[Math.min(3,tier-1)] : motifs[kind];
    this.show={at,hit:at+delay,level:n,kind,mask,color:color||motifs.level,rainbow:tier>=5 || (kind==='finale' && tier>=3),
      until:at+delay+(duration||1.02+n*.406)};
    this.serial++;
  }

  update(t,dt,arena,phase) {
    this.clock+=dt;
    if (this.phase!==phase || (phase==='clear' && this.result!==arena.res)) {
      this.phase=phase;
      this.phaseAt=t;
      this.result=arena.res;
    }
    this.age=t-this.phaseAt;
    this.failed=phase==='clear' && !!(arena.res?.cleared===false || arena.res?.failed || arena.res?.aborted);
    const combo=arena.idle?.combo||0, power=arena.idle?.power||0;
    if (combo>this.combo || power>this.power) this.keyAt=t;
    this.combo=combo;
    this.power=power;
    this.key=1-ease((t-this.keyAt)/.45);
    const energy=phase==='idle'?clamp((Math.log2(1+power)*.031+combo*.009)+this.key*.15):0;
    this.charge+=(energy-this.charge)*(1-Math.exp(-dt*6));
    const pf=arena.pf;
    this.walls=phase==='prefill'?pf?.walls:null;
    this.cache=!!this.walls?.find(w=>!w.broken)?.cached;
    this.hot=phase==='prefill' && !!pf?.hot?.length;
    this.load=phase==='prefill'?clamp((pf?.crunched||0)/Math.max(1,pf?.total||0)):0;
    const th=arena.th;
    this.stars=phase==='think'?Math.min(32,Math.max(3,th?.nodes?.length||0,
      Math.floor(Math.sqrt((th?.tokens||0)+1)*1.8),Math.floor(this.age*1.7))):0;
    this.insight=phase==='think'?Math.max(th?.milestone||0,Math.floor(Math.log2(1+this.age/4))):0;
    const wr=arena.wr;
    this.writing=phase==='write';
    this.pot=wr?clamp((wr.tokens-wr.lastJackpot)/Math.max(1,wr.nextJackpot-wr.lastJackpot))||0:0;
    this.coin=wr?.glow||0;
    this.stash=phase==='write'?Math.min(14,Math.floor(Math.log2(1+(wr?.loot||0))*1.5)):0;
    this.wait=arena.waitShown?.()?Math.max(0,arena.quiet||0):0;

    // The active card already contains the animation beat, current stage
    // and actual count of displayed results. Do not estimate completion.
    const card=phase==='tool'?arena.tl?.cur:null;
    const work=phase==='tool' || phase==='think' || phase==='write' || phase==='prefill';
    if (this.card!==card) {
      this.card=card;
      this.start=t;
      this.beat=this.shown=-1;
      this.stampAt=-1e6;
    }
    this.drop=clamp(this.drop+dt*(work?1.92:-2.24));
    this.job=Object.hasOwn(colors,card?.kind)?card.kind:'generic';
    if (work) this.station=phase==='tool'?this.job:phase;
    this.mode=card?.phase||'work';
    this.stage=Math.min(8,card?.grand||0);
    this.tier=Math.min(5,card?.fake && !card.fake.done ? card.fake.from : card?.r?.tier||0);
    this.chargeTime=card?.workStart!=null ? Math.max(0,(arena.t||0)-card.workStart) : 0;
    const beats=card?.act?.beats||0, shown=card?.act?.shown||0;
    if (this.beat!==beats || this.shown!==shown) this.beatAt=t;
    if (this.mode==='exit' && this.stampAt<0) this.stampAt=t;
    this.beat=beats;
    this.shown=shown;
    this.stamped=1-ease((t-this.stampAt)/.52);
    this.pulse=1-ease((t-this.beatAt)/.34);
    this.fizzle=!!(card?.result && card.result.ok===false);
    this.stack=Math.min(5,(arena.tl?.queue?.length||0));
    this.raid=phase==='party'||phase==='swarm'||phase==='workflow';
    const lane=phase==='workflow'?arena.raidPhase?.():null;
    this.count=phase==='workflow'?lane?.members?.length:
      phase==='swarm'?arena.swarmBoard?.agents?.size:arena.pm?.lanes?.size;
    this.count=this.raid ? Math.min(8,this.count ?? 0) : Math.min(8,this.count || 3);
    this.enraged=clamp(arena.wf?.enrage||0);
    this.rank=Math.max(0,['C','B','A','S'].indexOf(arena.res?.rank));
    this.alert=phase==='boss';
    this.high=this.alert && arena.enc?.risk==='high';
    if (this.show && t>=this.show.until) this.show=null;
    const show=this.show;
    this.elapsed=show?Math.max(0,t-show.hit):0;
    this.lead=show && show.hit>t?ease((t-show.at)/(show.hit-show.at)):0;
    this.burst=show?heights[show.level]*ease(this.elapsed/.078)*ease((show.until-t)/.75):0;
    this.intensity=(phase==='tool'?this.pulse*.36+this.stamped*.42:0)+this.burst+.26*this.lead;
  }

  palette(base) {
    if (this.failed && this.age<3.5) return [1,.19,.062];
    if (this.phase==='tool') return this.fizzle?[1,.08,.043]:colors[this.job];
    if (this.cache) return [.044,.71,.97];
    if (this.hot) return [1,.143,.018];
    if (this.phase==='idle' && this.charge>.08) return heatColors[Math.min(3,Math.floor(this.charge*4))];
    return base;
  }
}
