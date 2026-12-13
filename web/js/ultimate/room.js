import * as T from '../../vendor/three/three.module.min.js';
import { actorVertex, actorFragment, surfaceVertex, surfaceFragment } from './shaders.js';
import { furniture, makeDecals } from './furniture.js';
import { buildHall } from './hall.js';
import { signs } from './architecture.js';
import { lightCoordinates, lightSize } from './light-uv.js';
import { lookAround } from './look.js';
import { swipePages } from './swipe.js';
import { bindContext } from '../sessions.js';
import { optics } from './optics.js';
import { Games } from './games.js';
import { loadGameFont } from './game-parts.js';
import { Rewards } from './rewards.js';
import { CounterBell } from './tap.js';
import { Turntable } from './turntable.js';
import { NoticeBoard } from './board.js';
import { HostMotion, touchesHost } from './host.js';
import { Shift } from './shift.js';
import { ease, framing, characterWidth, printer, quarter, bearing, station, travel, table, stereo } from './motion.js';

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

async function lightingData(name, width, height, depth = 1) {
  const response = await fetch(asset+name+'.bin');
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
  const lightweight = () => coarse.matches || host.clientWidth < 760;
  // The room is already filtered in the HDR pass. Skip the extra full-screen
  // multisample resolve for every frame of the live foreground.
  const context = canvas.getContext('webgl2', { alpha:false, antialias:false, powerPreference:'low-power' });
  if (!context) throw new Error('No WebGL 2');
  const loader = new T.TextureLoader();
  let assets;
  try {
    const font = loadGameFont();
    assets = await Promise.all([
      ...['tavern','kujira','slot','walnut','metal','ruin','detail','city','props','light'].map(name => loader.loadAsync(asset+name+'.webp')),
      lightingData('irradiance',32,14,32),lightingData('kujira-relief',384,256),
    ]);
    await font;
    if (options.signal.aborted) throw new Error('Tavern closed');
  } catch (error) {
    context.getExtension('WEBGL_lose_context')?.loseContext();
    throw error;
  }
  const [wall,figures,fascia,wood,salvaged,ruin,detail,city,props,lightmap,volume,relief] = assets;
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
    fascia:value(fascia), walnut:value(wood), deckCentre:value(0), dealer:value(new T.Vector3()),
    salvaged:value(salvaged), ruin:value(ruin), detail:value(detail), city:value(city), signs:value(lettering),
    props:value(props), lightmap:value(lightmap),
    frame:value(0), time:value(0), printing:value(0), breath:value(0), hologram:value(0), hazeSteps:value(6),
    grip:value(new T.Vector3()), elbow:value(new T.Vector3()), seal:value(new T.Vector3()),
    head:value(new T.Vector3()), face:value(new T.Vector4()),
    lamps:value(new T.Vector4(.035,.64,.84,.07)), sweep:value(new T.Vector4()), motor:value(new T.Vector4()),
    work:value(new T.Vector4()),flair:value(new T.Vector4()),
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
  const shiftState = new Shift();
  const schedule = () => {
    if (!raf && !stopped && !document.hidden) raf = requestAnimationFrame(draw);
  };
  const games=new Games({
    scene,slot,lever,host,canvas,uniforms,defines,casino:options.casino,lightweight,
    signal:navigation.signal,clear:options.allowLook,
    redraw() { lensPass.invalidate();schedule(); },
  });
  const rewards=new Rewards(foreground,uniforms,options.tapButton,lightweight,options.soft);
  function tableReward(result) {
    if (document.hidden || !games.active || view!==result.game) return false;
    rewards.game(result,aspect);
    schedule();
    return true;
  }
  options.casino.tableReward=tableReward;
  const gong=new CounterBell({
    scene,uniforms,defines,arena:options.arena,button:options.tapButton,guide:options.guide,
    onStrike:(host,crit,stage)=>rewards.tap(host?contact:null,camera,crit,stage),
    canvas,pick,clear:options.allowLook,signal:navigation.signal,redraw:games.redraw,
  });
  const board=new NoticeBoard({
    scene,uniforms,defines,lightweight,redraw:games.redraw,clear:options.allowLook,...options.bulletin,
  });
  const cancelPageSwipe=swipePages(canvas,{
    enabled:()=>board.open && !source && options.bulletin.phone.matches && options.allowLook(),
    preview:dx=>board.preview(dx),turn:delta=>board.turn(delta),signal:navigation.signal,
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

  function resize() {
    const w = host.clientWidth || innerWidth, h = host.clientHeight || innerHeight;
    aspect = w/h;
    portrait = aspect <= .9 || (w <= 740 && aspect <= 7/6);
    measuredMotion=false;
    scale=1;
    load=0;
    sizeBuffer();
    current = destination = framing(aspect,view,portrait,heading,elevation);
    gong.resize(framing(aspect,'desk',portrait),w,h,portrait);
    board.resize(w,h);
    games.viewAt(view,aspect);
    source = null;
    camera.aspect = aspect;
    schedule();
  }

  function pose(t) {
    const action = hostMotion.action(t);
    const gesture = action.paper && !action.frame ? 'print' : action.frame === 1 ? 'take' : action.frame === 2 ? 'give' : action.envelope ? 'slide' : 'idle';
    if (host.dataset.gesture !== gesture) host.dataset.gesture = gesture;
    uniforms.frame.value = action.frame;
    sleeves.visible = action.frame === 2;
    uniforms.printing.value = action.light || 0;
    uniforms.printSheet.value = action.paper ? 1 : 0;
    uniforms.tension.value = action.tension || 0;
    uniforms.sliding.value = action.envelope ? action.slide*(1-action.leave) : 0;
    if (action.grip) {
      uniforms.grip.value.fromArray(action.grip);
      uniforms.elbow.value.fromArray(action.elbow);
    }
    if (action.seal) {
      const seal = uniforms.seal.value.fromArray(action.seal);
      // Reach towards the viewer even when the log offsets the camera.
      // Ease back to the original path as the envelope lands on the desk.
      seal.x += current.x/current.z * Math.min(.20,seal.z-.04) * (1-action.slide);
    }
    // Kujira takes the low seat opposite the player as the camera moves in.
    const seat=current.seat;
    hostMotion.pose(t,{action,view,bellTime:gong.down/1000,seat},uniforms);
    const play=seat && games.locked && games.active ? 1 : 0;
    const nod=play?Math.sin(Math.PI*ease((1000*t-games.dealt)/430)):0;
    uniforms.dealer.value.set(table.x*seat,(portrait ? -.326 : -.345)*seat-.013*nod,.219*seat+.019*nod);
    actor.position.set(0,.85,0).add(uniforms.dealer.value);
    // The plane pivots at waist height behind the counter.
    const lean = action.lean || 0;
    actor.rotation.set(.085*lean+.034*nod,0,action.grip ? .022*lean : 0);
    ticket.visible = !!action.paper;
    report.visible = !!action.envelope;
    if (ticket.visible) {
      ticket.scale.y = Math.max(.01,action.feed);
      ticket.position.set(printer.x,printer.y,printer.z);
    }
    if (report.visible) {
      const k = action.slide;
      report.position.copy(uniforms.seal.value);
      report.rotation.set(-k*Math.PI/2,0,-.09*k);
    }
  }

  function draw(ms) {
    raf = 0;
    if (stopped || document.hidden) return;
    const moving = source || dragging || hostMotion.busy || gaming || rewards.active;
    const economical = lite || (moving && scale < .85);
    const interval = 1000 / (moving ? (economical ? 24 : 40) : economical ? 15 : 24);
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
        const slow = economical ? 61 : 46;
        if (elapsed>slow) load=Math.max(0,load)+(elapsed>slow*1.5 ? 2 : 1);
        else if (elapsed<(economical ? 53 : 36)) load=Math.min(0,load)-1;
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
    const tapping=gong.animate(ms,view==='desk' || view==='log',front);
    turntable.animate(ms);
    const paging=board.open && board.animate(ms);
    gaming=games.animate(ms,camera,!!source,current.seat) || tapping || paging;
    const size = Math.min(.84,aspect*.52);
    // Leave a clear line of sight between the printer and the outstretched hand.
    deck.position.set(-Math.max(.55,Math.min(.92,.349*aspect))-.09*Math.abs(current.hologram), .86*(1-size),.54*(1-size));
    deck.scale.setScalar(size);
    deck.visible = current.seat<.02 && (!portrait || Math.abs(bearing(yaw))>.18);
    uniforms.deckCentre.value = deck.visible ? deck.position.x : -5;
    uniforms.hologram.value = current.hologram;
    uniforms.time.value = ms/1000;
    shiftState.update(ms/1000,options.arena,options.soft(),gong.down/1000,uniforms);
    pose(ms/1000);
    rewards.animate(ms);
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
    if (view==='log') return pickHost();
    if (view==='music') return source ? null : ray.intersectObjects(turntable.groups,true)[0]?.object.userData.action;
    if (view==='board') {
      if (source) return null;
      return ray.intersectObjects(board.kit.targets,false).find(hit=>hit.object.visible)?.object.userData.action;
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
  function pickHost() {
    return !source && touchesHost(ray.ray.intersectPlane(front,contact),uniforms) ? 'hostTap' : null;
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
    destination = framing(aspect,view,portrait,heading,elevation);
    moveDuration = duration || 1;
    source = duration ? current : null;
    moveStart = performance.now();
    host.toggleAttribute('data-travelling',!!source);
    schedule();
  }

  function look(yaw,tilt,duration=0) {
    if (view !== 'desk') return;
    heading = bearing(yaw);
    elevation = Math.min(.6,Math.max(-.62,tilt));
    options.direction(station(heading),Math.abs(heading)>.06 || Math.abs(elevation)>.06);
    navigate(duration);
  }
  function turn(direction) {
    const goal = direction ? (Math.round(heading/quarter)+direction)*quarter : 0;
    look(goal,0,590+155*Math.abs(bearing(goal-current.yaw)));
  }

  const watch = new ResizeObserver(resize);
  function dispose() {
    if (stopped) return;
    stopped = true;
    navigation.abort();
    cancelAnimationFrame(raf);
    if (pending) context.deleteSync(pending);
    watch.disconnect();
    document.removeEventListener('visibilitychange',schedule);
    canvas.removeEventListener('webglcontextlost',options.lost);
    canvas.removeEventListener('pointermove',hover);
    canvas.removeEventListener('pointerleave',resetHover);
    canvas.removeEventListener('click',activate);
    resetHover();
    gong.dispose();
    turntable.dispose();
    board.dispose();
    if (options.casino.tableReward===tableReward) delete options.casino.tableReward;
    rewards.dispose();
    games.dispose();
    lensPass.dispose();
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
    if (lite) uploadSmallMaps(renderer,[
      [wall,832],[fascia,1024],[wood,768],[salvaged,768],[ruin,896],[detail,1024],[city,1024],
    ]);
    cancelAnimationFrame(raf);
    last = -1000;
    draw(performance.now());
    if (shaderError || context.isContextLost()) throw new Error('Cannot render the tavern');
    host.appendChild(canvas);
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
    document.addEventListener('visibilitychange',schedule);
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    dispose,
    board,
    resize,
    turn,
    pan(point) { return view==='phone' || !current ? 0 : stereo(current,aspect,point); },
    celebrate(...args) {
      shiftState.events.celebrate(performance.now()/1000,...args);
    },
    tap() { if (view==='desk' || view==='log') gong.strike(); },
    reward(amount,crit) { if (view==='desk' || view==='log') gong.reward(amount,crit); },
    setView(next) {
      if (next === view) return;
      const phone = next === 'phone' || view === 'phone';
      gong.release();
      rewards.clear();
      cancelPageSwipe();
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
    clear() { hostMotion.clear(); },
  };
}
