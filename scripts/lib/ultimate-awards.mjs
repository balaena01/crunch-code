import assert from 'node:assert/strict';
import { flight } from '../../web/js/ultimate/flight.js';

export function testAwardRecipes() {
  for (const [stage,type] of [[1,4],[2,3],[3,5]]) {
    const look=stage*2;
    assert.deepEqual(flight({track:'payout',stage,look}),{type,look,color:[0,0x40ffab,0xffbc26,0xffeb83][stage],phase:0});
  }
  for (const track of ['prize','milestone','victory']) {
    for (let stage=1;stage<=6;stage++) {
      const recipe=flight({track,stage,look:stage});
      assert.ok([0,3,4,5].includes(recipe.type));
      assert.equal(recipe.look,stage);
    }
  }
}

// Run on the disposable LOG page, without starting a turn or sending input.
export async function checkAwardNotices(E) {
  const result=await E(`(async()=>{
    const {Drinks}=await import('/js/ultimate/drinks.js');
    const {celebrate,payoutFinale,showBanner}=await import('/js/celebrate.js');
    const original=Drinks.prototype.serve;
    const orders=[];
    const plate=()=>document.querySelector('.ult-flight');
    const title=()=>plate()?.querySelector('strong').textContent;
    const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    const id='sample-'+performance.now();
    Drinks.prototype.serve=function(...args){
      const before=this.row.length;
      const recipe=original.apply(this,args);
      orders.push([recipe?.type,this.row.length-before]);
      return recipe;
    };
    try {
      showBanner('SAMPLE',{kind:'money'});
      celebrate(3,'SAMPLE',{kind:'special'});
      payoutFinale(1234567,2,'S',id);
      payoutFinale(1234567,2,'S',id);
      const start=[title(),orders.length];
      const deadline=performance.now()+5000;
      while (title()==='TOTAL WIN' && performance.now()<deadline) await sleep(50);
      const hit=[title(),orders.length];
      const streak={kind:'rank',award:'streak',turnId:id};
      celebrate(3,'SAMPLE STREAK',streak);
      celebrate(3,'SAMPLE STREAK',streak);
      await sleep(120);
      const sub=plate()?.querySelector('small');
      return {start,hit,orders,stable:title(),amount:sub?.textContent,fits:sub?.scrollWidth<=sub?.clientWidth};
    } finally {
      Drinks.prototype.serve=original;
    }
  })()`);
  assert.deepEqual(result.start,['TOTAL WIN',0]);
  assert.deepEqual(result.hit,['MEGA WIN!!',1]);
  assert.deepEqual(result.orders,[[3,1],[3,1]],'one glass per confirmed achievement');
  assert.equal(result.stable,'MEGA WIN!!','streak waits for the payout');
  assert.match(result.amount,/^\+1,234,567 ◆\s+·\s+RANK S$/);
  assert.ok(result.fits,'the amount and rank fit without truncation');
}
