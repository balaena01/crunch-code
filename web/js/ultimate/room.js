import * as T from '../../vendor/three/three.module.min.js';
import { actorVertex, actorFragment, surfaceVertex, surfaceFragment } from './shaders.js';
import { furniture, makeDecals } from './furniture.js';
import { placeCards } from './counter-machines.js';
import { aimSeal, placeTicket, placeReport } from './stationery.js';
import { buildHall } from './hall.js';
import { signs } from './architecture.js';
import { lightCoordinates, lightSize } from './light-uv.js';
import { lookAround } from './look.js';
import { swipeBoard } from './swipe.js';
import { bindContext } from '../sessions.js';
import { settings, catchingUp } from '../app-state.js';
import { fmtBig } from '../theme.js';
import { musicFrame } from '../music-signal.js';
import { MusicLight } from './music-light.js';
import { optics } from './optics.js';
import { Games } from './games.js';
import { loadGameFont } from './game-parts.js';
import { Rewards } from './rewards.js';
import { CounterBell } from './tap.js';
import { Drinks } from './drinks.js';
import { Turntable } from './turntable.js';
import { NoticeBoard } from './board.js';
import { HostMotion, setCustomHead, touchesHost } from './host.js';
import { hostRelief, hostEyes } from './host-art.js';
import { Shift } from './shift.js';
import { loadDynamics, grid } from './dynamics.js';
import { ease, framing, characterWidth, quarter, bearing, station, travel, table, stereo } from './motion.js';

const asset = '/assets/ultimate/';
const value = (v) => ({ value:v });

// Use one staging surface for the scaled uploads. Restore the source reference
// afterwards so Three can rebuild a texture without retaining a second copy.
// The host, lettering, paper and precomputed lighting keep their full precision.
function uploadSmallMaps(renderer, maps) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d',{alpha:false});
  if (!ctx) return;
  for (const [texture,limit] of maps) {
    const image = texture.image;
    const ratio = limit/Math.max(image.width,image.height);
    if (ratio >= 1) continue;
    canvas.width = Math.round(image.width*ratio);
    canvas.height = Math.round(image.height*ratio);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    texture.image = canvas;
    try { renderer.initTexture(texture); }
    finally { texture.image = image; }
  }
  canvas.width = canvas.height = 1;
}

async function lightingData(name, width, height, depth, signal) {
  const response = await fetch(asset+name+'.bin',{signal});
  const data = new Uint8Array(await response.arrayBuffer());
  if (!response.ok || data.length !== width*height*depth*4) throw new Error('Invalid lighting data');
  const map = depth > 1 ? new T.Data3DTexture(data,width,height,depth) : new T.DataTexture(data,width,height);
  map.minFilter = map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export async function createRoom(host, options) {
  const canvas = document.createElement('canvas');
  const coarse = matchMedia('(pointer: coarse)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const lightweight = () => coarse.matches || host.clientWidth < 760;
  // Thin guards, needles and rotating rims are drawn after the room's edge
  // filter. Keep the extra multisample buffer off touch and narrow displays.
  const context = canvas.getContext('webgl2', { alpha:false, antialias:!lightweight(), powerPreference:'low-power' });
  if (!context) throw new Error('No WebGL 2');
  const loader = new T.TextureLoader();
  let assets, dynamics;
  try {
    const textures = [
      ...['tavern','kujira','slot','walnut','metal','ruin','detail','city','props','light'].map(name => loader.loadAsync(asset+name+'.webp')),
      lightingData('irradiance',32,14,32,options.signal),lightingData('kujira-relief',384,256,1,options.signal),
    ];
    const jobs = [...textures,loadGameFont(),loadDynamics(options.signal)];
    let loaded=0;
    options.loading?.('assets',0,jobs.length);
    const results=await Promise.all(jobs.map(async job=>{
      const result=await job;
      if (!options.signal.aborted) options.loading?.('assets',++loaded,jobs.length);
      return result;
    }));
    assets=results.slice(0,textures.length);
    dynamics=results.at(-1);
    if (options.signal.aborted) throw new Error('Tavern closed');
    options.loading?.('lighting');
    // Paint the last progress update before shader compilation occupies the main thread.
    if (!document.hidden) await new Promise(resolve=>{
      const timer=setTimeout(resolve,80);
      requestAnimationFrame(()=>{clearTimeout(timer);setTimeout(resolve,0);});
    });
    if (options.signal.aborted) throw new Error('Tavern closed');
  } catch (error) {
    context.getExtension('WEBGL_lose_context')?.loseContext();
    throw error;
  }
  const [wall,figures,fascia,wood,salvaged,ruin,detail,city,props,lightmap,volume,relief] = assets;
  const reflected = new T.Data3DTexture(dynamics?.pixels || new Uint8Array(4),...(dynamics ? grid : [1,1,1]));
  reflected.minFilter = reflected.magFilter = T.LinearFilter;
  reflected.needsUpdate = true;
  assets.push(reflected);
  if (lightmap.image.width !== lightSize || lightmap.image.height !== lightSize) throw new Error('Invalid lightmap');
  lightmap.generateMipmaps = false;
  lightmap.minFilter = T.LinearFilter;
  wood.wrapS = wood.wrapT = T.MirroredRepeatWrapping;
  wood.anisotropy = lightweight() ? 2 : 4;
  const renderer = new T.WebGLRenderer({ canvas, context, alpha:false });
  const camera = new T.PerspectiveCamera(38,1,.04,24);
  const scene = new T.Scene();
  const decals = makeDecals(), lettering = signs();
  const uniforms = {
    wall:value(wall), figures:value(figures), volume:value(volume), relief:value(relief), decals:value(decals),
    customHost:value(false), eyeMap:value(null), reflectedField:value(reflected),
    fascia:value(fascia), walnut:value(wood), deckCentre:value(0), dealer:value(new T.Vector3()),
    salvaged:value(salvaged), ruin:value(ruin), detail:value(detail), city:value(city), signs:value(lettering),
    props:value(props), lightmap:value(lightmap),
    frame:value(0), time:value(0), printing:value(0), breath:value(0), hologram:value(0), hazeSteps:value(6),
    grip:value(new T.Vector3()), elbow:value(new T.Vector3()), seal:value(new T.Vector3()),
    head:value(new T.Vector3()), face:value(new T.Vector4()), customHead:value(new T.Matrix4()),
    lamps:value(new T.Vector4(.035,.64,.84,.07)), sweep:value(new T.Vector4()), motor:value(new T.Vector4()),
    work:value(new T.Vector4()),flair:value(new T.Vector4()),
    musicLight:new MusicLight(musicFrame),
    printSheet:value(0), tension:value(0), sliding:value(0), sleeves:value(false),
  };
  const defines = context.getExtension('EXT_color_buffer_float') ? {FLOAT_LIGHT:1} : {};
  const surface = new T.ShaderMaterial({ uniforms, defines, vertexShader:surfaceVertex, fragmentShader:surfaceFragment });
  surface.defaultAttributeValues.lightUV = [0,0];
  const sprite = new T.ShaderMaterial({ uniforms, vertexShader:actorVertex, fragmentShader:actorFragment, transparent:true });
  // Twelve source pixels per vertex around the shoulder, elbow and fingers.
  const actor = new T.Mesh(new T.PlaneGeometry(characterWidth,1.7,56,86),sprite);
  const {room,slot,lever,deck,ticket,report} = furniture(surface);
  for (const mesh of [room,deck,ticket,report]) mesh.layers.enable(2);
  lever.layers.enable(1);
  const {hall,targets} = buildHall(surface);
  lightCoordinates([room,...hall.children]);
  scene.add(room,slot,deck,ticket,report,hall);
  const foreground = new T.Group();
  foreground.add(actor);
  const lensPass = optics(renderer,camera,scene,foreground,uniforms,defines);
  // Keep the coat on its own plane while the hands come towards the lens.
  // Share the atlas, lighting and room depth. Only the pose flag differs.
  const sleeves = new T.Mesh(actor.geometry,new T.ShaderMaterial({
    uniforms:{...uniforms,sleeves:value(true)},vertexShader:actorVertex,fragmentShader:actorFragment,transparent:true,
  }));
  sleeves.visible = false;
  sleeves.renderOrder = 1;
  actor.add(sleeves);
  const turntable = new Turntable(scene,lensPass.moving,uniforms,defines,options.music);
  const navigation = new AbortController();

  let view = 'desk', aspect = 1, portrait = false, lite = false, stopped = false;
  let current, source, destination, moveStart = 0, moveDuration = 680;
  let heading = 0, elevation = 0, dragging = false;
  let pending = null;
  let last = 0, raf = 0, scale = 1, load = 0, measuredMotion = false;
  const hostMotion = new HostMotion();
  let hostPreview = false;
  const shiftState = new Shift();
  let preparing=true;
  const schedule = () => {
    if (!preparing && !raf && !stopped && !document.hidden) raf = requestAnimationFrame(draw);
  };
  function visibility() {
    if (document.hidden) {
      uniforms.musicLight.reset();
      drinks.cancelThrows();
    }
    else schedule();
  }
  const games=new Games({
    scene,slot,lever,host,canvas,uniforms,defines,casino:options.casino,lightweight,
    signal:navigation.signal,clear:options.allowLook,
    redraw() { lensPass.invalidate();schedule(); },
  });
  const rewards=new Rewards(foreground,uniforms,options.tapButton,lightweight,options.soft,dynamics);
  const gains=new Map();
  function clearGains() {
    for (const gain of gains.values()) gain.remove();
    gains.clear();
  }
  function glassGain(amount,target,impactMs) {
    if (stopped || document.hidden || (view!=='desk' && view!=='log')) return;
    if (impactMs!==null && !catchingUp) rewards.glass(target,aspect,impactMs);
    const p=target.clone().project(camera);
    const gain=document.createElement('span');
    gain.className='ult-gain';
    gain.textContent='+'+fmtBig(amount)+' Cr';
    options.tapButton.closest('#ult-ui').append(gain);
    const margin=gain.offsetWidth/2+8;
    // On the wide desk the nameplate starts just right of the impact.
    const x=(1+p.x)*innerWidth/2-(view==='desk' && !portrait ? margin : 0);
    gain.style.left=Math.max(margin,Math.min(innerWidth-margin,x))+'px';
    const y=Math.max(64,Math.min(innerHeight-12,(1-p.y)*innerHeight/2));
    const step=gain.offsetHeight+6;
    let slot=0;
    while (gains.has(slot)) slot++;
    gain.style.top=Math.max(48,y-slot*step)+'px';
    gains.set(slot,gain);
    const start='translate(-50%,calc(-100% - 6px))';
    gain.animate([{opacity:1,transform:start},{opacity:1,offset:.72},
      {opacity:0,transform:'translate(-50%,calc(-100% - 30px))'}],
      {duration:1250,easing:'ease-out'}).onfinish=()=>{
      gain.remove();
      if (gains.get(slot)===gain) gains.delete(slot);
    };
  }
  const drinks=new Drinks(foreground,uniforms,options.arena,glassGain);
  // Settle before Economy's pagehide listener saves and sends the last ops.
  window.addEventListener('pagehide',()=>drinks.cancelThrows(),{capture:true,signal:navigation.signal});
  function tableReward(result) {
    if (document.hidden || !games.active || view!==result.game) return false;
    rewards.game(result,aspect);
    schedule();
    return true;
  }
  options.casino.tableReward=tableReward;
  const gong=new CounterBell({
    drinks,
    scene,moving:lensPass.moving,uniforms,defines,arena:options.arena,button:options.tapButton,guide:options.guide,
    onStrike:(host,crit,stage)=>rewards.tap(host?contact:null,camera,crit,stage),
    canvas,pick,clear:options.allowLook,signal:navigation.signal,redraw:games.redraw,
  });
  const board=new NoticeBoard({
    scene,moving:lensPass.moving,uniforms,defines,lightweight,redraw:games.redraw,clear:options.allowLook,...options.bulletin,
  });
  const cancelBoardSwipe=swipeBoard(canvas,{
    active:()=>board.open,
    enabled:()=>board.open && !source && options.allowLook(),
    scroll:dy=>board.scrollBy(dy),resume:options.bulletin.resume,signal:navigation.signal,
  });
  let gaming=false;

  function sizeBuffer() {
    const w = host.clientWidth || innerWidth, h = host.clientHeight || innerHeight;
    lite = lightweight();
    const budget = lite ? 540000 : 1750000;
    const ratio = Math.min(devicePixelRatio, lite ? 1.35 : 1.65, Math.sqrt(budget/(w*h)));
    const width = Math.max(1,Math.floor(w*ratio)), height = Math.max(1,Math.floor(h*ratio));
    if (width !== canvas.width || height !== canvas.height) renderer.setSize(width,height,false);
    lensPass.resize(width,height);
  }

  // The ordinary phone view crops the printer at the left edge. During a
  // workshop preview include it and the handoff without moving any props.
  function viewpoint() {
    const target = framing(aspect,view,portrait,heading,elevation);
    if (hostPreview && view==='desk' && portrait) {
      target.x=-.054;
      target.y=1.16;
      target.lens=Math.max(target.lens,Math.min(1.3,1.035/(aspect*target.z)));
    }
    return target;
  }

  function finishPreview(restore) {
    if (!hostPreview) return;
    hostPreview=false;
    host.removeAttribute('data-host-preview');
    if (restore && view==='desk') navigate(480);
  }

  function resize() {
    const w = host.clientWidth || innerWidth, h = host.clientHeight || innerHeight;
    aspect = w/h;
    portrait = aspect <= .9 || (w <= 740 && aspect <= 7/6);
    measuredMotion=false;
    scale=1;
    load=0;
    sizeBuffer();
    current = destination = viewpoint();
    gong.resize(framing(aspect,'desk',portrait),w,h,portrait);
    drinks.resize(aspect,portrait,lite);
    board.resize(w,h);
    games.viewAt(view,aspect);
    source = null;
    camera.aspect = aspect;
    schedule();
  }

  function pose(t) {
    const action = hostMotion.action(t);
    if (hostPreview && !hostMotion.busy) finishPreview(true);
    const gesture = action.paper && !action.frame ? 'print' : action.frame === 1 ? 'take' : action.frame === 2 ? 'give' : action.envelope ? 'slide' : 'idle';
    if (host.dataset.gesture !== gesture) host.dataset.gesture = gesture;
    uniforms.frame.value = action.frame;
    sleeves.visible = action.frame === 2 && !uniforms.customHost.value;
    uniforms.printing.value = action.light || 0;
    uniforms.printSheet.value = action.paper ? 1 : 0;
    uniforms.tension.value = action.tension || 0;
    uniforms.sliding.value = action.envelope ? action.slide*(1-action.leave) : 0;
    if (action.grip) {
      uniforms.grip.value.fromArray(action.grip);
      uniforms.elbow.value.fromArray(action.elbow);
    }
    if (action.seal) aimSeal(uniforms.seal.value,action,current);
    // Keep the host at counter height during the move to either card table.
    const seat=current.seat;
    hostMotion.pose(t,{action,view,bellTime:gong.down/1000,seat},uniforms);
    if (uniforms.customHost.value) setCustomHead(uniforms);
    const play=seat && games.locked && games.active ? 1 : 0;
    const nod=play?Math.sin(Math.PI*ease((1000*t-games.dealt)/430)):0;
    uniforms.dealer.value.set(table.x*seat,-.013*nod,.219*seat+.019*nod);
    actor.position.set(0,.85,0).add(uniforms.dealer.value);
    // The plane pivots at waist height behind the counter.
    const lean = action.lean || 0;
    actor.rotation.set(.085*lean+.034*nod,0,action.grip ? .022*lean : 0);
    // Workshop drawings normally have empty hands. A pose that already holds
    // paper takes over while the physical prop is off the counter.
    const taking = uniforms.customHost.value && action.frame === 1;
    const giving = uniforms.customHost.value && action.frame === 2;
    if (taking) {
      actor.position.x -= .045*lean;
      actor.rotation.z += .052*lean;
    }
    ticket.visible = taking ? !drawnProps.ticket : !!action.paper;
    report.visible = giving ? !drawnProps.report : !!action.envelope;
    if (ticket.visible) placeTicket(ticket,action,taking);
    if (report.visible) placeReport(report,action,uniforms.seal.value,giving);
  }

  function draw(ms) {
    raf = 0;
    if (stopped || document.hidden) return;
    // Sample the dial at the interaction rate without invalidating the static room.
    const moving = source || dragging || hostMotion.busy || gaming || rewards.active || gong.dial.visible;
    const economical = lite || (moving && scale < .85);
    const interval = 1000 / (moving ? (economical ? 30 : 60) : economical ? 15 : 24);
    const elapsed = ms-last;
    if (elapsed < interval-1) return schedule();
    if (pending) {
      // Poll with zero timeout. Never queue more work behind a busy GPU.
      if (context.clientWaitSync(pending,0,0) === context.TIMEOUT_EXPIRED) return schedule();
      context.deleteSync(pending);
      pending = null;
      // Ignore cached frames, time spent reading the log and background tabs.
      // Respond quickly to a slow pan, and require sustained headroom before
      // trying a larger buffer. No allocation changes during the movement.
      if (measuredMotion && elapsed < 440) {
        const slow = economical ? 48 : 32;
        if (elapsed>slow) load=Math.max(0,load)+(elapsed>slow*1.5 ? 2 : 1);
        else if (elapsed<(economical ? 39 : 22)) load=Math.min(0,load)-1;
        else load=0;
        if (load>=4) {
          scale=Math.max(.56,scale*.82);
          load=0;
        } else if (load<=-28) {
          scale=Math.min(1,scale*1.1);
          load=0;
        }
      }
    }
    last = ms;
    if (source) {
      const k = ease((ms-moveStart)/moveDuration);
      current = travel(source,destination,k);
      if (k >= 1) source = null;
    } else current = destination;
    const { x,y,z,lens,pan,shift,yaw,pitch } = current;
    // The pointer picks objects. Only a drag or navigation moves the eye,
    // so hovering over a label never shifts it out from under the cursor.
    camera.position.set(x,y,z);
    camera.rotation.set(pitch,-yaw,0,'YXZ');
    camera.fov = Math.atan(lens/2)*360/Math.PI;
    camera.updateProjectionMatrix();
    camera.projectionMatrix.elements[8] = pan;
    camera.projectionMatrix.elements[9] = shift;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    if (view==='desk' || view==='board' || view==='sessions') board.sync();
    const front=view==='desk' && Math.abs(heading)<=.06 && Math.abs(elevation)<=.06;
    const tapping=gong.animate(ms,view==='desk' || view==='log',front,view==='log');
    // The bar keeps moving independently of 2D FX. Dim the flash at impact.
    drinks.spark.value=options.soft()?.55:1;
    const glasses=(view==='desk' || view==='log') && !gong.rack.group.visible;
    drinks.result(options.arena,ms/1000,!glasses || catchingUp);
    drinks.update(ms/1000,glasses,catchingUp,view==='log');
    if (host.hasAttribute('data-drinks')!==!!drinks.row.length) host.toggleAttribute('data-drinks',!!drinks.row.length);
    turntable.animate(ms);
    const unfolding=board.open && board.animate(ms,!!source);
    gaming=games.animate(ms,camera,!!source,current.seat) || tapping || unfolding;
    placeCards(deck,aspect,current.hologram);
    deck.visible = current.seat<.02 && (!portrait || Math.abs(bearing(yaw))>.18);
    uniforms.deckCentre.value = deck.visible ? deck.position.x : -5;
    uniforms.hologram.value = current.hologram;
    uniforms.time.value = ms/1000;
    shiftState.update(ms/1000,options.arena,options.soft(),gong.down/1000,uniforms);
    pose(ms/1000);
    rewards.animate(ms);
    uniforms.musicLight.update(elapsed,view,lite,reduced.matches,settings,shiftState,hostMotion.busy || rewards.active);
    if (dynamics?.update(ms,lite,uniforms,view==='slot',rewards.glow)) reflected.needsUpdate=true;
    const changing = !!source || dragging || hostMotion.busy || gaming;
    measuredMotion=changing;
    // Slow desktop GPUs can skip frames, but keep the same detail even
    // during a turn. Touch devices retain the adaptive shading budget.
    const resolution = changing && coarse.matches ? Math.max(games.active ? .76 : .56,scale) : 1;
    // A quality change must never trigger a synchronous shader rebuild.
    uniforms.hazeSteps.value = lite || resolution<.85 ? 3 : 6;
    const shadow=games.active ? view==='slot'?2:1 : 0;
    lensPass.render(changing,resolution,shadow,lite,shiftState);
    games.positionKeys(changing);
    board.project(camera,changing);
    if (gong.rack.targets.length && (changing || gong.projectNext)) {
      gong.project(camera);
      gong.projectNext=changing;
    }
    if (!source || dragging) {
      const degrees = String((Math.round(yaw*180/Math.PI)%360+360)%360);
      if (host.dataset.heading !== degrees) host.dataset.heading = degrees;
      host.removeAttribute('data-travelling');
    }
    // A full-screen phone log needs only a still background between swipes.
    if (view !== 'phone' || source) {
      pending = context.fenceSync(context.SYNC_GPU_COMMANDS_COMPLETE,0);
      schedule();
    }
  }

  // Pick only the visible geometry. The regular HTML buttons remain available
  // when an object sits outside the phone's field of view.
  const ray = new T.Raycaster();
  const pointer = new T.Vector2();
  function pick(e) {
    if (games.active) return games.pick(e)?.userData.key;
    if (view !== 'desk' && view !== 'board' && view !== 'music' && view !== 'log') return null;
    const bounds = canvas.getBoundingClientRect();
    pointer.set(2*(e.clientX-bounds.left)/bounds.width-1, 1-2*(e.clientY-bounds.top)/bounds.height);
    ray.setFromCamera(pointer,camera);
    if (view==='desk' || view==='log') {
      if (gong.dial.visible) {
        const uv=ray.intersectObject(gong.dial,false)[0]?.uv;
        if (uv && (Math.abs(uv.y-.5)<.22 || Math.hypot((uv.x-.5)*3.8,(uv.y-.5)*2)<=1)) return 'tap';
      }
      const cup=drinks.pick(ray.ray);
      if (cup) return cup;
    }
    if (view==='log') return pickHost();
    if (view==='music') return source ? null : ray.intersectObjects(turntable.groups,true)[0]?.object.userData.action;
    if (view==='board') {
      if (source) return null;
      return ray.intersectObjects(board.kit.targets,false).find(hit=>hit.object.visible &&
        Math.abs(hit.point.y-board.bounds.x)<=board.bounds.y)?.object.userData.action;
    }
    const props=[slot,gong.group,...turntable.groups,...targets,...board.kit.targets];
    if (gong.rack.group.visible) props.push(gong.rack.group);
    if (deck.visible) props.push(deck);
    const hit = ray.intersectObjects(props,true)[0];
    if (!hit) return pickHost();
    if (hit.object === deck) return hit.point.x < deck.position.x ? 'double' : 'holdem';
    return hit.object.userData.action || (hit.object.parent===gong.rack.group ? null : 'slot');
  }
  const front = new T.Plane(new T.Vector3(0,0,1),0);
  const contact = new T.Vector3();
  const localRay = new T.Ray(), inverseActor = new T.Matrix4();
  function pickHost() {
    if (source) return null;
    if (uniforms.customHost.value) localRay.copy(ray.ray).applyMatrix4(inverseActor.copy(actor.matrixWorld).invert());
    return touchesHost(ray.ray.intersectPlane(front,contact),uniforms,localRay) ? 'hostTap' : null;
  }
  // The canvas has a single DOM target. Keep the original sheet's identity
  // during a long press even if an incoming update changes the sort order.
  const contextTarget = e => {
    if (dragging || source || (view!=='board' && view!=='desk' && view!=='log')) return null;
    const key=pick(e);
    if (key==='hostTap') return key;
    const card=key?.startsWith('note-') ? board.card(key) : null;
    return card?.id ? card : null;
  };
  const held=bindContext(canvas,(pressed,e)=>{
    const card=contextTarget(e);
    if (!card || !options.allowLook()) return;
    if (pressed==='hostTap' ? card===pressed : card.id===pressed.id && card.group===pressed.group) {
      options.bulletin.context(card,e);
    }
  },{resolve:contextTarget,signal:navigation.signal});
  function hover(e) {
    if (e.pointerType === 'touch' || dragging) return;
    const item = pick(e);
    if (games.active && !games.press) games.highlight(item);
    gong.highlight(item);
    board.highlight(item);
    canvas.style.cursor = item==='lever' ? 'grab' : item ? 'pointer' : '';
    if (item==='hostTap') canvas.title=options.hostHint;
    else canvas.removeAttribute('title');
    host.dataset.point = item || '';
  }
  function activate(e) {
    if (held() || games.active || !options.allowLook()) return;
    const item = pick(e);
    // Wait for the click. A drag turns the camera and a hold opens the GM menu.
    if (item==='hostTap') return gong.strike('tap',e);
    if (item?.startsWith('drink-')) {
      if (drinks.sip(item,performance.now()/1000)) gong.showRush();
      return;
    }
    if (item?.startsWith('note-')) return board.select(item);
    if (item && item!=='tap' && !item.startsWith('pin-')) options.activate(item);
  }
  function resetHover() {
    games.highlight(null);
    gong.highlight(null);
    board.highlight(null);
    canvas.style.cursor = '';
    canvas.removeAttribute('title');
    delete host.dataset.point;
  }

  function navigate(duration) {
    resetHover();
    destination = viewpoint();
    moveDuration = duration || 1;
    source = duration ? current : null;
    moveStart = performance.now();
    host.toggleAttribute('data-travelling',!!source);
    schedule();
  }

  function look(yaw,tilt,duration=0) {
    if (view !== 'desk') return;
    finishPreview(false);
    heading = bearing(yaw);
    elevation = Math.min(.6,Math.max(-.62,tilt));
    options.direction(station(heading),Math.abs(heading)>.06 || Math.abs(elevation)>.06);
    navigate(duration);
  }
  function turn(direction) {
    const goal = direction ? (Math.round(heading/quarter)+direction)*quarter : 0;
    look(goal,0,590+155*Math.abs(bearing(goal-current.yaw)));
  }

  let hostRequest=0, hostUrl='', drawnProps={};
  function releaseHost() {
    if (uniforms.customHost.value) {
      uniforms.figures.value.dispose();
      uniforms.relief.value.dispose();
      uniforms.eyeMap.value?.dispose();
      uniforms.eyeMap.value=null;
    }
  }
  async function setHost(url, props={}) {
    const request=++hostRequest;
    if (url===hostUrl) {
      drawnProps=props;
      return;
    }
    const next=url ? await loader.loadAsync(url) : figures;
    if (stopped || request!==hostRequest) {
      if (url) next.dispose();
      return;
    }
    let map;
    try { map=url ? hostRelief(next.image) : relief; }
    catch (err) { next.dispose(); throw err; }
    releaseHost();
    uniforms.figures.value=next;
    uniforms.relief.value=map;
    if (url) {
      try { uniforms.eyeMap.value=hostEyes(next.image); }
      catch { /* Optional animation. Keep the original drawing. */ }
    }
    uniforms.customHost.value=!!url;
    hostUrl=url;
    drawnProps=props;
    host.toggleAttribute('data-custom-host',!!url);
    lensPass.invalidate();
    schedule();
  }

  const watch = new ResizeObserver(resize);
  function dispose() {
    if (stopped) return;
    stopped = true;
    finishPreview(false);
    host.removeAttribute('data-custom-host');
    navigation.abort();
    cancelAnimationFrame(raf);
    if (pending) context.deleteSync(pending);
    watch.disconnect();
    document.removeEventListener('visibilitychange',visibility);
    canvas.removeEventListener('webglcontextlost',options.lost);
    canvas.removeEventListener('pointermove',hover);
    canvas.removeEventListener('pointerleave',resetHover);
    canvas.removeEventListener('click',activate);
    resetHover();
    gong.dispose();
    clearGains();
    drinks.dispose();
    host.removeAttribute('data-drinks');
    turntable.dispose();
    board.dispose();
    if (options.casino.tableReward===tableReward) delete options.casino.tableReward;
    rewards.dispose();
    games.dispose();
    lensPass.dispose();
    releaseHost();
    actor.geometry.dispose();
    sleeves.material.dispose();
    scene.traverse(obj => obj.geometry?.dispose());
    for (const resource of [surface,sprite,decals,lettering,...assets,renderer]) resource.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }

  try {
    let shaderError = false;
    renderer.debug.onShaderError = () => { shaderError = true; };
    resize();
    if (!lite && renderer.extensions.has('KHR_parallel_shader_compile')) {
      board.sync();
      await lensPass.prepare();
      if (options.signal.aborted) throw new Error('Tavern closed');
    }
    preparing=false;
    if (lite) uploadSmallMaps(renderer,[
      [wall,832],[fascia,1024],[wood,768],[salvaged,768],[ruin,896],[detail,1024],[city,1024],
    ]);
    cancelAnimationFrame(raf);
    last = -1000;
    draw(performance.now());
    if (shaderError || context.isContextLost()) throw new Error('Cannot render the tavern');
    host.appendChild(canvas);
    host.dataset.dynamics=dynamics?'wasm':'baked';
    canvas.addEventListener('webglcontextlost',options.lost);
    canvas.addEventListener('pointermove',hover);
    canvas.addEventListener('pointerleave',resetHover);
    canvas.addEventListener('click',activate);
    lookAround(canvas,{
      ready:() => view === 'desk' && !gong.held && options.allowLook(),
      start() {
        dragging = true;
        return {yaw:current.yaw,elevation};
      },
      look,
      turn,
      finish() {
        dragging = false;
        const snap = Math.round(heading/quarter)*quarter;
        if (Math.abs(snap-heading)<.19 && Math.abs(elevation)<.145) look(snap,0,215);
      },
      signal:navigation.signal,
    });
    watch.observe(host);
    document.addEventListener('visibilitychange',visibility);
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    dispose,
    setHost,
    setHostName(name) {
      if (games.hostName===name) return;
      games.hostName=name;
      games.changed();
    },
    board,
    resize,
    turn,
    pan(point) { return view==='phone' || !current ? 0 : stereo(current,aspect,point); },
    celebrate(...args) {
      shiftState.events.celebrate(performance.now()/1000,...args);
    },
    settleGlasses() {
      // Settle the old rack synchronously, before showTurnResult serves the rank.
      // The frame loop sees the same result object and won't clear it twice.
      const quiet=catchingUp || (view!=='desk' && view!=='log') || gong.rack.group.visible;
      drinks.result({scene:'clear',res:options.arena.res},performance.now()/1000,quiet);
    },
    serve(event) {
      if (stopped || document.hidden || catchingUp) return;
      const now=performance.now()/1000;
      const recipe=drinks.serve(event,now,view==='phone' || event.soft || event.quiet);
      if (view!=='phone') schedule();
      return recipe;
    },
    tap() { if ((view==='desk' || view==='log') && !gong.held) gong.strike('tap',null,true); },
    reward(amount,crit) { if (view==='desk' || view==='log') gong.reward(amount,crit); },
    setView(next) {
      if (next === view) return;
      finishPreview(false);
      const phone = next === 'phone' || view === 'phone';
      clearGains();
      drinks.cancelThrows();
      gong.release();
      rewards.clear();
      cancelBoardSwipe();
      view = next;
      board.setView(next);
      games.viewAt(view,aspect);
      if (['log','phone','slot','double','holdem','board','music'].includes(next)) {
        heading = elevation = 0;
        options.direction('desk',false);
      }
      const angle = Math.abs(bearing(framing(aspect,view,portrait,heading,elevation).yaw-current.yaw));
      hostMotion.clear();
      navigate((phone ? 330 : 680)+angle*195);
    },
    preview(progress,target) {
      if (view !== 'phone') return;
      const log = framing(aspect,'phone',portrait);
      if (progress > 0) {
        source = null;
        destination = travel(log,framing(aspect,target,portrait),ease(progress));
      } else {
        source = current;
        destination = log;
        moveStart = performance.now();
        moveDuration = 180;
      }
      schedule();
    },
    play(type) {
      if (document.hidden) return false;
      hostMotion.play(type,performance.now()/1000);
      schedule();
      return true;
    },
    previewHost() {
      const now=performance.now()/1000;
      hostMotion.clear();
      hostMotion.play('ticket',now);
      hostMotion.play('report',now);
      if (view==='desk') {
        hostPreview=true;
        host.setAttribute('data-host-preview','');
        navigate(360);
      } else schedule();
    },
    clear() {
      hostMotion.clear();
      finishPreview(true);
    },
  };
}
