// A game is a position in the tavern, not a second viewport. Casino still
// owns the authorised moves. Bind the current controls to objects in this
// scene and drop those references as soon as a deal or a phase changes.
import * as T from '../../vendor/three/three.module.min.js';
import { t } from '../i18n.js';
import { Objects3D, Piece, brass, iron, teal, words, wrap } from './game-parts.js';
import { link, label, linesOf, read } from './game-controls.js';
import { atTable, table, ease, handle } from './motion.js';
import { dragDelta, dragStart } from './look.js';
import { cardsOnCounter } from './tables.js';
import { machineControls } from './machine.js';
import { drums } from './reels.js';

// The top of the lever follows an arc in depth. Project that arc once per
// grab so the knob follows the finger at any aspect ratio or camera distance.
export function leverTrack(slot,camera,height) {
  const point=new T.Vector3();
  const path=[0];
  const y=angle=>point.set(handle.x,handle.y+handle.length*Math.cos(angle),handle.z+handle.length*Math.sin(angle))
    .applyMatrix4(slot.matrixWorld).project(camera).y;
  const top=y(0), length=(top-y(handle.angle))*height/2;
  for (let i=1;i<=16;i++) {
    // Avoid an initial jump as the upright handle starts to rotate.
    path.push(Math.max(length*i/48,(top-y(handle.angle*i/16))*height/2));
  }
  return path;
}

export class Games {
  constructor({scene,slot,lever,host,canvas,uniforms,defines,casino,lightweight,clear,redraw,signal}) {
    Object.assign(this,{scene,slot,arm:lever,host,canvas,uniforms,defines,casino,lightweight,clear,redraw});
    this.controls=casino.body;
    this.hostName=label('host');
    this.wheels=drums(slot,uniforms,defines);
    this.epoch=null;
    this.view='desk';
    this.press=null;
    this.lifted=null;
    this.armAngle=0;
    this.released=-1000;
    this.keys=document.createElement('div');
    this.keys.id='ult-play';
    this.keys.setAttribute('role','group');
    this.keys.tabIndex=-1;
    this.keys.hidden=true;
    document.body.appendChild(this.keys);
    this.observer=new MutationObserver(()=>this.changed());
    this.observer.observe(casino.body,{subtree:true,childList:true,attributeFilter:['class','disabled','data-spin','aria-expanded','inert','data-sym']});
    this.controls.addEventListener('input',()=>this.changed(),{signal});
    document.addEventListener('keydown',e=>this.keydown(e),{capture:true,signal});
    this.keys.addEventListener('focusin',e=>this.highlight(e.target.dataset.play));
    this.keys.addEventListener('focusout',()=>this.highlight(null));
    canvas.addEventListener('pointerdown',e=>this.down(e),{signal});
    canvas.addEventListener('pointermove',e=>this.move(e),{signal});
    canvas.addEventListener('pointerup',e=>this.up(e),{signal});
    const cancel=e=>{
      if (e.type==='blur' || e.pointerId===this.press?.id) this.release();
    };
    canvas.addEventListener('pointercancel',cancel,{signal});
    canvas.addEventListener('lostpointercapture',cancel,{signal});
    window.addEventListener('blur',cancel,{signal});
    this.ray=new T.Raycaster();
    this.pointer=new T.Vector2();
  }

  get active() { return atTable(this.view) || this.view==='slot'; }
  get locked() {
    return this.casino.pending || this.controls.inert || performance.now()<this.casino.lockUntil;
  }

  viewAt(view,aspect) {
    if (this.view===view && aspect===this.aspect) return;
    this.aspect=aspect;
    if (this.view!==view) {
      this.release();
      const leaveTable=atTable(this.view) && !atTable(view);
      this.view=view;
      this.epoch=null;
      this.edit=null;
      this.help=false;
      this.page=0;
      this.lifted=null;
      this.hover=null;
      this.lever=null;
      this.gripLight=null;
      this.spinning=false;
      this.rolling=false;
      this.arm.userData={};
      this.wheels.idle(view!=='slot');
      this.released=-1000;
      this.spring=null;
      this.keys.hidden=!this.active;
      this.keys.replaceChildren();
      this.actions=[];
      this.arm.rotation.x=0;
      this.retiring?.dispose();
      this.retiring=leaveTable?this.kit:null;
      if (!leaveTable) this.kit?.dispose();
      this.kit=null;
      delete this.host.dataset.play;
      if (this.active) {
        const parent=view==='slot'?this.slot:this.scene;
        this.kit=new Objects3D(parent,this.uniforms,this.defines,this.lightweight()?1024:2048,1024);
        if (atTable(view)) this.kit.group.position.set(table.x,table.y,table.z);
        this.keys.setAttribute('aria-label',label(this.view));
        this.keys.focus({preventScroll:true});
      }
    }
    this.changed();
  }

  changed() {
    if (!this.active) return;
    this.dirty=true;
    this.redraw();
  }

  rebuild(now) {
    this.dirty=false;
    const c=this.controls;
    if (this.view!==this.casino.mode) return;
    const epoch=c.querySelector('.cz-head,.cz-dbl');
    const step=this.casino.S?.[this.view]?.step;
    const changed=epoch!==this.epoch || step!==this.step;
    if (changed) {
      this.dealt=now;
      this.epoch=epoch;
      this.step=step;
      this.lifted=null;
      this.help=false;
      this.page=0;
      if (this.edit && !this.edit.input.isConnected) this.edit=null;
    }
    if (this.view==='slot') {
      const spinning=!!c.dataset.spin;
      if (spinning && !this.spinning && now-this.released>480) this.releaseArm(now);
      this.spinning=spinning;
      this.wheels.sync(this.casino.slot,now);
      // The five stops change only UVs. Rebuild the keys and lamps once
      // playback reaches the luck/score phase, and again for each pattern.
      if (spinning && c.querySelector('.sl-col.rolling') && this.rolling) return;
      this.rolling=!!c.querySelector('.sl-col.rolling');
    }
    this.lever=null;
    this.gripLight=null;
    this.arm.userData={};
    this.kit.reset();
    if (this.view==='slot') machineControls(this);
    else cardsOnCounter(this);
    this.actions=[...this.kit.targets];
    if (this.lever && !this.help && !this.edit && !c.querySelector('.sl-run.details')) {
      this.arm.userData={...this.lever,key:'lever',point:[0,handle.length,0],name:label('lever')};
      this.actions.push(this.arm);
      const rim=new Piece();
      rim.ring([0,0,0],handle.rim,.0017,teal);
      this.gripLight=this.kit.add(rim);
    }
    this.kit.finish();
    this.buildKeys();
    this.host.dataset.play=this.view;
  }

  // Keyboard and screen-reader equivalents follow the physical keys in
  // tab order. They receive no pointer input and draw nothing over the room.
  buildKeys() {
    const active=document.activeElement;
    const restore=active?.dataset.play;
    const focused=this.keys.contains(active);
    const c=this.controls;
    const items=document.createDocumentFragment();
    const summary=document.createElement('div');
    summary.setAttribute('role','status');
    const controls=[...c.querySelectorAll('.cz-head,.cz-msg,.cz-count,.cz-pot,.cz-potbig,.cz-stack,.cz-hand,.cz-note,.sl-info,.sl-left,.sl-total,.sl-tip')];
    const state=controls.map(node=>node.matches('.cz-msg')?this.tableMessage():linesOf(node));
    if (this.edit) state.unshift(this.edit.value+' Cr');
    if (this.help) state.push(...this.rules());
    if (this.view==='slot' && c.querySelector('.sl-run') && !this.spinning) {
      state.push(this.casino.slot.cells.map(s=>s.title).join(' '));
    } else if (atTable(this.view) && !this.locked) {
      state.push([...c.querySelectorAll('.cz-card:not(.slot,.cz-cover)')].map(n=>n.getAttribute('aria-label')||linesOf(n)).join(' '));
    }
    summary.textContent=this.locked?label('send'):state.filter(Boolean).join(' · ');
    items.appendChild(summary);
    let next=null;
    for (const obj of this.actions) {
      const {key,name}=obj.userData;
      const b=document.createElement('button');
      b.type='button';
      b.dataset.play=key;
      b.textContent=name;
      b.disabled=this.locked;
      b.addEventListener('click',()=>this.use(obj));
      obj.userData.button=b;
      if (key===restore && !this.locked) next=b;
      items.appendChild(b);
    }
    this.keys.replaceChildren(items);
    this.keys.setAttribute('aria-busy',String(this.locked));
    if (focused) (next||this.keys).focus({preventScroll:true});
    this.highlight(next?restore:this.hover,true);
    this.project=true;
  }

  highlight(key,force=false) {
    if (!this.active || !force && key===this.hover) return;
    this.hover=key;
    const obj=this.actions.find(o=>o.userData.key===key);
    this.kit.highlight(this.locked?null:obj);
    if (this.gripLight) this.gripLight.visible=!this.locked && obj===this.arm;
    this.redraw();
  }

  // The shared 2D controls describe the mascot. Only the tavern deals against the host.
  tableMessage() {
    const result=this.casino.S?.holdem?.result;
    const msg=this.controls.querySelector('.cz-msg');
    if (this.view!=='holdem' || result?.folded!=='cpu' || !msg?.querySelector('.cz-how')) return linesOf(msg);
    const copy=msg.cloneNode(true);
    copy.querySelector('.cz-how').textContent=' '+t('casino.holdem.theyFold',{name:this.hostName});
    return linesOf(copy);
  }

  rules() {
    if (this.view==='double') return [t('casino.double.rule'),t('casino.double.won')];
    const out=['rule1','rule2','rule3'].map(k=>t('casino.'+this.view+'.'+k,{name:this.hostName}));
    const bonus=read(this.controls,'.sl-favline');
    if (bonus) out.push(bonus);
    return out;
  }

  toggleHelp() {
    this.help=!this.help;
    this.page=0;
    this.changed();
  }

  // A bound paper booklet in a metal holder. The physical page keys also
  // let a long payout breakdown be read on a phone without shrinking type.
  manual(rack,rows=this.rules(),close) {
    this.kit.targets.length=0;
    const {width:w,height:h,angle}=rack;
    const piece=new Piece();
    piece.box([0,0,-.01],[w,h,.019],iron);
    piece.box([0,0,0],[w-.006,h-.005,.006],brass);
    piece.box([0,.024,.003],[w*.932,h*.728,.012],[0xc0a570,.74]);
    const test=document.createElement('canvas').getContext('2d');
    const lines=rows.flatMap(row=>wrap(test,row,30,660));
    const count=Math.max(1,Math.ceil(lines.length/8));
    this.page=Math.min(count-1,Math.max(0,this.page));
    const title=(close?t('casino.slot.details'):label('rules'))+'    '+(this.page+1)+' / '+count;
    const printed=lines.slice(this.page*8,(this.page+1)*8);
    const page={w:720,h:468,draw(ctx,W,H) {
      ctx.fillStyle='#f7e1b7'; ctx.fillRect(0,0,W,H);
      words(ctx,title,360,41,38,'#703123',646,900);
      ctx.strokeStyle='#94512b'; ctx.strokeRect(20,14,680,440);
      ctx.fillStyle='#823c32'; ctx.fillRect(30,73,660,3);
      printed.forEach((s,i)=>words(ctx,s,360,105+i*43,30,'#1b1b1c',663,700));
    }};
    piece.face([0,h*.087,.01],w*.918,h*.736,[],page,.45);
    for (let i=-4;i<=4;i++) piece.ring([i*w*.091,h*.441,.01],.009,.002,brass,[0,Math.PI/2,0]);
    this.kit.add(piece,rack.at(0,0),[angle,0,0]);
    for (const sign of [-1,1]) {
      const enabled=sign>0?this.page<count-1:this.page>0;
      const key=sign>0?'next':'previous';
      const action=link('page-'+key,()=>{this.page+=sign;this.changed();},label(key));
      rack.key(sign*.319,-.39,.242,.159,enabled?action:null,[sign<0?'‹':'›'],'ink');
    }
    rack.key(0,-.39,.357,.159,close || link('close',()=>this.toggleHelp(),label('close')),[label('close')],'main');
  }

  beginAmount(input) {
    const maxDigits=1+Math.floor(Math.log10(Number(input.max)||Number.MAX_SAFE_INTEGER));
    const value=input.value;
    const expanded=/e/i.test(value) ? Number(value).toLocaleString('en-US',{useGrouping:false}) : value;
    this.edit={input,value:expanded,maxDigits,fresh:true};
    this.changed();
  }
  digit(key) {
    const e=this.edit;
    if (!e) return;
    if (key==='ok') {
      e.input.value=e.value;
      e.input.dispatchEvent(new Event('input',{bubbles:true}));
      this.edit=null;
    } else if (key==='cancel') this.edit=null;
    else {
      if (key==='x') e.value=e.value.slice(0,-1);
      else if (key==='c') e.value='';
      else if (e.fresh || e.value.length<e.maxDigits) e.value=(e.fresh || e.value==='0'?'':e.value)+key;
      e.fresh=false;
    }
    this.changed();
  }

  lift(index) {
    const start=performance.now();
    this.lifted={index,start,lower:this.lifted?.index===index && !this.lifted.lower};
    this.project=true;
    for (const {userData:d} of this.actions) {
      if (!d.key.startsWith('peek-')) continue;
      d.button.textContent=d.key==='peek-'+index && !this.lifted.lower ? label('returnCards') : d.name;
    }
    this.redraw();
  }
  raised(index,ms) {
    const p=this.lifted;
    if (!p || p.index!==index) return 0;
    const t=ease((ms-p.start)/251);
    if (p.lower && t>=1) this.lifted=null;
    return p.lower?1-t:t;
  }

  keydown(e) {
    if (!this.active || !this.clear() || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    if (e.key==='Escape') {
      const close=this.controls.querySelector('.sl-back,.sl-swap ~ .cz-acts .dim,.sl-total[aria-expanded="true"],.sl-patch[aria-expanded="true"]');
      if (this.edit) this.digit('cancel');
      else if (this.help) this.toggleHelp();
      else if (this.lifted) this.lift(this.lifted.index);
      else if (close && !this.locked) close.click();
      else if (this.controls.querySelector('.sl-leave.hot')) this.casino.slot.disarmLeave();
      else return;
    } else if (this.edit && !e.repeat && (/^[0-9]$/.test(e.key) || e.key==='Backspace' || e.key==='Enter' && !e.target.dataset.play)) {
      this.digit(e.key==='Backspace'?'x':e.key==='Enter'?'ok':e.key);
    } else if (e.repeat && this.keys.contains(e.target) && ['Enter',' '].includes(e.key)) {
      // Holding Enter must not commit another wager after the server replies.
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  pick(e) {
    if (!this.active || !this.camera || this.locked || this.dirty || this.travelling || !this.clear()) return null;
    const b=this.canvas.getBoundingClientRect();
    this.pointer.set((e.clientX-b.left)*2/b.width-1,1-(e.clientY-b.top)*2/b.height);
    this.ray.setFromCamera(this.pointer,this.camera);
    return this.ray.intersectObjects(this.actions,false).find(hit=>hit.object.visible)?.object || null;
  }

  use(obj) {
    if (!this.active || !this.actions.includes(obj) || this.locked || this.dirty || this.travelling || !this.clear()) return;
    const {key,control}=obj.userData;
    if (this.lifted && !key.startsWith('peek-')) this.lifted=null;
    if (typeof control==='function') {
      this.casino.sfx.tick();
      control();
    } else if (control.isConnected && !control.disabled && this.controls.contains(control)) {
      control.click();
    }
  }

  down(e) {
    if (!this.active || e.button!==0 || !e.isPrimary) return;
    const obj=this.pick(e);
    if (!obj) return;
    this.canvas.setPointerCapture(e.pointerId);
    this.press={...dragStart(e),obj};
    if (obj===this.arm) this.press.path=leverTrack(this.slot,this.camera,this.canvas.clientHeight);
    if (obj.userData.travel) {
      this.spring={key:obj.userData.key,down:performance.now(),up:Infinity};
    }
    this.highlight(obj.userData.key);
    this.redraw();
  }

  move(e) {
    if (!this.press || this.press.id!==e.pointerId || this.press.obj!==this.arm) return;
    const {dx,dy}=dragDelta(this.press,e);
    if (Math.hypot(dx,dy)>=12) this.press.dragged=true;
    const path=this.press.path;
    const travel=Math.max(0,Math.min(path.at(-1),dy));
    let i=1;
    while (i<path.length-1 && path[i]<travel) i++;
    const fraction=(travel-path[i-1])/(path[i]-path[i-1]);
    this.armAngle=handle.angle*(i-1+fraction)/(path.length-1);
    this.press.pulled=travel>=Math.max(16,path.at(-1)*.35);
    this.project=true;
    this.redraw();
  }

  releaseArm(now) {
    this.released=now;
    this.releasePos=this.armAngle;
    this.armAngle=0;
  }
  release() {
    if (!this.press) return;
    const {id}=this.press;
    this.press=null;
    if (this.spring) this.spring.up=performance.now();
    if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
    this.armAngle=0;
    this.highlight(null);
    this.redraw();
  }
  up(e) {
    if (this.press?.id!==e.pointerId) return;
    const {obj}=this.press;
    const pull=obj===this.arm;
    // A fast swipe may end past the last delivered move. Resolve the pull at
    // the release point, and let the player cancel by returning the handle.
    if (pull) this.move(e);
    const hit=pull ? (this.press.pulled || !this.press.dragged) : this.pick(e)===obj;
    if (hit && pull) this.releaseArm(performance.now());
    this.release();
    if (hit) this.use(obj);
  }

  animate(ms,camera,travelling,seat) {
    this.camera=camera;
    this.travelling=travelling;
    if (this.press && !this.clear()) this.release();
    // The tray rises from the recessed counter. Keep its last deal on the
    // way down, but detach all input as soon as the player turns away.
    const tray=atTable(this.view)?this.kit:this.retiring;
    if (tray) {
      const height=ease((seat-.075)/.84);
      tray.group.position.y=table.y-.411*(1-height);
      tray.group.visible=height>0;
      if (this.retiring && !height) {
        this.retiring.dispose();
        this.retiring=null;
      }
    }
    if (!this.active) return false;
    // Apply the balance and update its hit targets together. Replacing a
    // pressed chip mid-gesture would silently discard the player's tap.
    if (!this.press && this.casino.balancePending) {
      this.casino.refreshStake();
      if (this.observer.takeRecords().length) this.dirty=true;
    }
    if (this.dirty) this.rebuild(ms);
    let moving=false;
    for (const run of this.kit.motion) if (run(ms)) moving=true;
    if (this.spring) {
      const {key,down,up}=this.spring;
      const button=this.actions.find(o=>o.userData.key===key);
      const travel=button?.userData.travel;
      if (travel) {
        const t=(ms-Math.max(down+57,up))/133;
        const offset=travel*ease((ms-down)/48)*(1-ease(t));
        button.translateZ((button.userData.depth||0)-offset);
        button.userData.depth=offset;
        if (t>=1) this.spring=null;
        else moving=ms<down+57 || Number.isFinite(up) || moving;
      } else this.spring=null;
    }
    if (this.view==='slot') {
      const t=(ms-this.released)/620;
      const start=this.releasePos||0;
      let angle=this.armAngle;
      if (t<1 && this.press?.obj!==this.arm) {
        angle=t<.45?start+(handle.angle-start)*ease(t/.45):handle.angle*(1-ease((t-.45)/.55));
        moving=true;
      }
      this.arm.rotation.x=angle;
      if (this.gripLight?.visible) {
        this.gripLight.position.set(0,handle.length,0).applyQuaternion(this.arm.quaternion).add(this.arm.position);
      }
      if (this.wheels.animate(ms)) moving=true;
    }
    return moving;
  }

  // Move focus anchors after drawing, when camera and object matrices agree.
  positionKeys(moving) {
    if (!this.active || !this.actions) return;
    if (moving || this.travelling) this.project=true;
    if (!this.project) return;
    const p=new T.Vector3();
    for (const obj of this.actions) {
      p.fromArray(obj.userData.point || [0,0,0]);
      p.applyMatrix4(obj.matrixWorld).project(this.camera);
      const b=obj.userData.button;
      b.style.left=(p.x*.5+.5)*100+'%';
      b.style.top=(.5-p.y*.5)*100+'%';
    }
    this.project=!!moving || !!this.travelling;
  }

  dispose() {
    this.release();
    this.observer.disconnect();
    this.kit?.dispose();
    this.retiring?.dispose();
    this.wheels.dispose();
    this.keys.remove();
  }
}
