import * as T from '../../vendor/three/three.module.min.js';
import { exposure, indirect } from './shaders.js';
import { meter } from './music-light.js';
import { gameShadows } from './game-shadows.js';
import { counterReflection } from './reflections.js';
import { machinery } from './industry.js';
import { air } from './air.js';

const vertexShader = /* glsl */ `
varying vec2 uvScreen;
void main() {
  uvScreen = position.xy*.5+.5;
  gl_Position = vec4(position.xy,0.,1.);
}
`;

const sampleLight = /* glsl */ `
uniform sampler2D lightBuffer;
uniform vec2 pixel;
uniform vec2 extent;
varying vec2 uvScreen;
vec4 readLight(vec2 uv) {
  vec4 q = texture2D(lightBuffer,clamp(uv,pixel*.5,1.-pixel*.5)*extent);
  #ifndef FLOAT_LIGHT
    q.rgb *= 4.*q.rgb;
  #endif
  return q;
}
`;

// Threshold in linear light. Filter small bulbs before building a pyramid,
// so a one-pixel filament won't disappear as the camera turns.
const downsample = sampleLight + /* glsl */ `
vec3 bulb(vec2 d) {
  vec3 c = readLight(uvScreen+d).rgb;
  float peak = max(max(c.r,c.g),c.b);
  return clamp(c*smoothstep(.46,1.68,peak),vec3(0.),vec3(4.));
}
void main() {
  vec3 c = bulb(pixel)+bulb(-pixel)+bulb(vec2(-pixel.x,pixel.y))+bulb(vec2(pixel.x,-pixel.y));
  gl_FragColor = vec4(c/16.,1.);
}
`;

// Apply moving light to the cached color using the same world position as
// the original BRDF pass. The perspective camera uses .04 and 24 m clips.
const atmosphere = indirect + /* glsl */ `
uniform mat4 inverseLens;
uniform mat3 orientation;
uniform float time;
uniform highp sampler2D distanceBuffer;
uniform vec2 depthStep;
uniform vec4 lamps;
uniform vec4 sweep;
uniform vec4 motor;
uniform vec4 flair;
uniform vec2 musicLight;

vec3 glass(vec3 sky,vec3 ray) {
  float tx = (4.2-sign(ray.x)*cameraPosition.x)/max(.00001,abs(ray.x));
  float tz = (2.+cameraPosition.z)/max(.00001,-ray.z);
  vec3 pane = cameraPosition+ray*min(tx,tz);
  vec2 p=vec2(tx<tz ? pane.z*sign(ray.x) : pane.x,pane.y);
  vec2 cell=p*vec2(133.,3.85);
  vec2 seeds=fract(floor(cell.x)*vec2(.1031,.2197));
  float speed=fract(72.93*seeds.x*seeds.y);
  float y=fract(cell.y+speed*18.+time*(.32+speed*1.49));
  float amount=smoothstep(.77,1.,y)*(1.-smoothstep(.04,.41,abs(fract(cell.x)-.5)));
  // A second, windblown curtain falls beyond the slow rivulets on the pane.
  vec2 slant=vec2(p.x+p.y*.21,p.y)*vec2(72.,5.8);
  float drop=fract(slant.y+time*4.7+fract(floor(slant.x)*.716)*87.2);
  amount+=.53*smoothstep(.62,1.,drop)*(1.-smoothstep(.04,.21,abs(fract(slant.x)-.5)));
  vec3 color=mix(vec3(.11,.56,.92),lamps.rgb,clamp(lamps.w*.83,0.,.91));
  float cone=1.-smoothstep(0.,.21,abs(dot(p-vec2(.0,1.38),sweep.xy)-.42));
  float clouds=.94+.065*sin(dot(p,vec2(5.9,2.1))-time*.97);
  vec3 hue=mix(vec3(1.),vec3(.4)+color,clamp(lamps.w,0.,1.));
  vec3 wet=sky*sky*hue*vec3(.82,.76,.84)*clouds;
  wet+=color*(.014+.28*amount+cone*(.039+.13*lamps.w)+.17*sweep.z);
  wet+=lamps.w*lamps.rgb*vec3(.22,.047,.04)+.063*flair.rgb*flair.a;
  if (musicLight.y>0. && tz<tx) {
    // Light reflected in the wet inner edge of the round brass aperture.
    vec2 rim=p-vec2(0.,1.38);
    float edge=smoothstep(.12,.68,dot(rim,rim));
    wet+=color*musicLight.y*(.016+.14*edge)*(.82+amount)*max(1.-wet,0.);
  }
  return sqrt(max(wet,vec3(0.)));
}

// Pair the shades and the long ceiling tubes with their pools on the floor.
// The tubes are line sources: measure from the nearest point on each one.
vec3 aisleLight(vec3 p) {
  vec2 station=vec2(abs(p.x)-2.49,p.z-2.2);
  vec2 rail=vec2(abs(p.x)-.8,max(0.,abs(p.z-2.145)-1.215));
  vec3 bulb=p.x>0. ? vec3(.099,.023,.009) : vec3(.074,.045,.014);
  vec3 tube=vec3(.003,.047,.055);
  if (p.y<.12) {
    vec3 floorLight=bulb/(1.+2.7*dot(station,station))+tube/(1.+7.*dot(rail,rail));
    return floorLight*(1.-smoothstep(.06,.12,p.y));
  }
  vec3 shade=vec3(station,p.y-2.34), strip=vec3(rail,p.y-2.94);
  vec3 ceiling=5.*bulb/(1.+24.*dot(shade,shade))+7.*tube/(1.+52.*dot(strip,strip));
  return ceiling*smoothstep(2.,2.25,p.y);
}

vec3 dynamicLight(vec3 c,float surface,vec2 uv) {
  vec3 ray=orientation*(inverseLens*vec4(uv*2.-1.,0.,1.)).xyz;
  if (surface<.5) return glass(c,ray);
  float d=texture2D(distanceBuffer,gl_FragCoord.xy*depthStep).r;
  vec3 p=cameraPosition+ray*(.96/(24.-23.96*d));
  vec3 lit=c*c;
  lit+=(lit+.035)*liveBounce(p);
  if (musicLight.y>0. && (p.y<.12 || p.y>2.)) {
    lit+=musicLight.y*aisleLight(p)*(.32+lit)*max(1.-lit,0.);
  }
  if (p.z>1.4 || abs(p.x)>3.) return sqrt(lit);
  // The passing lamp, the pendant regulators and the brass bell illuminate
  // different parts of the room. The falloff is in metres, not screen space.
  vec3 lamp=p-vec3(.79*sweep.x,1.38+.79*sweep.y,-1.59);
  float light=1./(.095+dot(lamp,lamp));
  vec3 cabinet=p-vec3(sign(p.x)*1.8,1.45,-1.6);
  float rack=1./(.14+dot(cabinet,cabinet));
  float stripe=clamp(1.-4.6*abs(cabinet.y-.71*sweep.y*sign(p.x)),0.,1.);
  float energy=.3+.75*lamps.w;
  lit+=(.028+lit)*lamps.rgb*energy*(.51*light+(.063+.28*stripe)*rack);
  vec3 pendant=p-vec3(sign(p.x)*.87,1.82,-.45);
  float glow=1./(.13+dot(pendant,pendant));
  lit*=1.+vec3(.067,.049,.032)*glow*(sweep.w-motor.w);
  // Thin shafts under the fittings end at the first opaque surface.
  float z=clamp((cameraPosition.z+.45)/max(.01,-ray.z),0.,.96/(24.-23.96*d));
  vec3 beam=cameraPosition+ray*z;
  float span=clamp(1.85-beam.y,.0,.97);
  float cone=abs(abs(beam.x)-.87)/(.1+span*.23);
  float shaft=clamp(1.-cone*cone,0.,1.)*clamp(1.-abs(beam.z+.45)*4.,0.,1.);
  lit+=vec3(.086,.043,.016)*shaft*shaft*span*(1.-span)*(1.+.54*sweep.w);
  if (musicLight.y>0.) {
    // The warmer, faster response stays close to the filaments. Roll it
    // off in the highlights instead of clipping the glass or the brass.
    float amber=.084*glow+.064*rack+1.4*shaft*shaft*span*(1.-span);
    vec3 spill=vec3(1.,.49,.16)*musicLight.x*amber;
    // The inner brass ring remains visible even when the phone crops both pendants.
    vec2 port=p.xy-vec2(0.,1.38);
    vec2 rim=vec2(dot(port,port)-.68,p.z+1.91);
    spill+=lamps.rgb*musicLight.y*(.083*light+.91/(1.+32.*dot(rim,rim)));
    if (p.z>.32 && p.y>.85 && p.y<.96) {
      vec3 led=(p-vec3(${meter.x},${meter.y},${meter.z}))*vec3(9.,22.,18.);
      float reach=1.-smoothstep(.039,.05,abs(p.y-${meter.y}));
      spill+=vec3(.016,.61,.57)*musicLight.x*reach/(1.+dot(led,led));
      // Follow the reflected view ray from the varnish to the rear window.
      vec2 image=(p.xz+ray.xz*(.52/max(.08,-ray.y))+vec2(0.,1.91))*vec2(1.6,.78);
      float varnish=1.-smoothstep(.003,.01,abs(p.y-.86));
      spill+=lamps.rgb*musicLight.y*.39*varnish/(1.+dot(image,image));
    }
    // Fade before the fast exit at the edge of the bar, including on pans
    // across the floorboards and the foot rail.
    float edge=max(p.z-1.4,abs(p.x)-3.);
    lit+=spill*(.095+lit)*max(1.-lit,0.)*(1.-smoothstep(-.36,0.,edge));
  }
  vec3 bell=p-vec3(.27,.96,.78);
  lit+=(lit+.11)*vec3(1.,.45,.083)*sweep.z*.069/(.029+dot(bell,bell));
  // The suspended equipment casts light on the wood and the bottle rack.
  vec3 pulse=p-vec3(sign(p.x)*.49,1.18,-.74);
  lit+=(lit+.11)*flair.rgb*flair.a*.41/(.24+dot(pulse,pulse));
  return sqrt(max(lit,vec3(0.)));
}
`;

const still = atmosphere + /* glsl */ `
uniform sampler2D background;
varying vec2 uvScreen;
void main() {
  vec4 c=texture2D(background,uvScreen);
  gl_FragColor=vec4(dynamicLight(c.rgb,c.a,uvScreen),1.);
}
`;

const finish = sampleLight + exposure + atmosphere + /* glsl */ `
uniform sampler2D glare;
uniform int hazeSteps;
uniform bool cache;
vec3 antialias(vec3 centre) {
  // Filter across high-contrast stair steps. Leave small texture detail alone.
  vec2 d = pixel*.58;
  vec3 nw=readLight(uvScreen-d).rgb, se=readLight(uvScreen+d).rgb;
  vec3 sw=readLight(uvScreen+vec2(-d.x,d.y)).rgb, ne=readLight(uvScreen+vec2(d.x,-d.y)).rgb;
  vec3 luma=vec3(.26,.64,.1);
  float a=abs(dot(nw-se,luma)), b=abs(dot(ne-sw,luma));
  float edge=smoothstep(.044,.27,max(a,b));
  vec3 average = mix(nw+se,ne+sw,smoothstep(-.14,.14,a-b))*.5;
  return mix(centre,average,.55*edge);
}
void main() {
  vec4 sample0=readLight(uvScreen);
  vec3 c=sample0.rgb;
  if (hazeSteps>3) c=antialias(c);
  vec3 halo = textureLod(glare,uvScreen,.84).rgb*.46
            + textureLod(glare,uvScreen,2.35).rgb*.34
            + textureLod(glare,uvScreen,3.78).rgb*.31;
  vec2 p=uvScreen*2.-1.;
  c = (c+halo)*(1.-.26*smoothstep(.43,2.05,dot(p,p)));
  c=expose(c);
  if (!cache) c=dynamicLight(c,sample0.a,uvScreen);
  gl_FragColor=vec4(c,cache ? sample0.a : 1.);
}
`;

// Cache the room's HDR color and depth only while the camera and physical
// props are stationary. The ink, relief lighting, breathing and rain still
// run every frame. The DOM never passes through the post-processing buffer.
export function optics(renderer,camera,scene,actor,uniforms,defines) {
  const shadows=gameShadows(renderer,scene,uniforms);
  const depthTexture = new T.DepthTexture(1,1,T.UnsignedIntType);
  const light = new T.WebGLRenderTarget(1,1,{
    type:defines.FLOAT_LIGHT ? T.HalfFloatType : T.UnsignedByteType,
    depthTexture,
  });
  const counter=counterReflection(renderer,camera,scene,uniforms,light.texture.type);
  const blur = new T.WebGLRenderTarget(1,1,{
    depthBuffer:false,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter,
  });
  const image = new T.WebGLRenderTarget(1,1,{depthBuffer:false});
  // Sample the depth only inside the small host mesh. There is no need
  // to rewrite a full-screen depth buffer on every breath.
  uniforms.distanceBuffer={value:depthTexture};
  uniforms.depthStep={value:new T.Vector2()};
  const moving=new T.Scene();
  const machines=machinery(moving,uniforms);
  const aerosols=air(moving,uniforms,machines);
  const values = {
    lightBuffer:{ value:light.texture },background:{ value:image.texture },glare:{ value:blur.texture },cache:{ value:false },
    pixel:{ value:new T.Vector2() },extent:{ value:new T.Vector2() },inverseLens:{ value:camera.projectionMatrixInverse },
    orientation:{ value:new T.Matrix3() },time:uniforms.time,hazeSteps:uniforms.hazeSteps,
    lamps:uniforms.lamps,sweep:uniforms.sweep,motor:uniforms.motor,flair:uniforms.flair,musicLight:uniforms.musicLight,
    distanceBuffer:uniforms.distanceBuffer,depthStep:uniforms.depthStep,reflectedField:uniforms.reflectedField,
  };
  const pass = fragmentShader => new T.ShaderMaterial({defines,uniforms:values,vertexShader,fragmentShader,depthTest:false,depthWrite:false});
  const prefilter=pass(downsample), compose=pass(finish), cached=pass(still);
  const g = new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0, 3,-1,0, -1,3,0],3));
  const screen = new T.Mesh(g,prefilter);
  screen.frustumCulled = false;
  const previous = new T.Matrix4(), projection = new T.Matrix4();
  let dirty=true, scale=0;
  light.scissorTest=true;
  renderer.autoClear=false;
  return {
    moving,
    prepare() {
      // Include the off-camera reels and board with the same render target
      // as their first visible frame. Keep polling out of the render loop.
      const pending=[renderer.compileAsync(moving,camera),renderer.compileAsync(actor,camera)];
      renderer.setRenderTarget(light);
      try {
        pending.push(renderer.compileAsync(scene,camera));
      } finally {
        renderer.setRenderTarget(null);
      }
      return Promise.all(pending);
    },
    invalidate() { dirty=true; },
    resize(w,h) {
      light.setSize(w,h);
      counter.resize(w,h);
      image.setSize(w,h);
      blur.setSize(Math.max(1,Math.ceil(w/4)),Math.max(1,Math.ceil(h/4)));
      dirty=true;
    },
    render(changing,resolution,game,lite,shift) {
      camera.updateMatrixWorld();
      projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
      if (dirty || changing || resolution!==scale || !projection.equals(previous)) {
        // On a slow device only shade a subrectangle in motion. Reuse the
        // same allocation, then refresh the entire buffer once at rest.
        scale=resolution;
        const w=Math.max(1,Math.floor(light.width*scale)), h=Math.max(1,Math.floor(light.height*scale));
        light.viewport.set(0,0,w,h);
        light.scissor.copy(light.viewport);
        values.pixel.value.set(1/w,1/h);
        values.extent.value.set(w/light.width,h/light.height);
        uniforms.depthStep.value.set(w/(light.width*light.width),h/(light.height*light.height));
        previous.copy(projection);
        values.orientation.value.setFromMatrix4(camera.matrixWorld);
        // Motion can lower shading resolution several times per hand.
        // Keep the depth allocation stable across those changes.
        shadows.render(game,lite);
        counter.render(projection,w,h);
        renderer.setRenderTarget(light);
        renderer.clear();
        renderer.render(scene,camera);
        renderer.setRenderTarget(blur);
        screen.material=prefilter;
        renderer.render(screen,camera);
        values.cache.value=!changing;
        if (!changing) {
          renderer.setRenderTarget(image);
          screen.material=compose;
          renderer.render(screen,camera);
        }
        renderer.setRenderTarget(null);
      }
      dirty=changing;
      screen.material=changing ? compose : cached;
      renderer.clear();
      renderer.render(screen,camera);
      machines.move(uniforms.time.value,shift);
      aerosols.update(light.height);
      renderer.render(moving,camera);
      renderer.render(actor,camera);
    },
    dispose() {
      aerosols.dispose();
      machines.dispose();
      shadows.dispose();
      counter.dispose();
      for (const resource of [light,blur,image,g,prefilter,compose,cached]) resource.dispose();
    },
  };
}
