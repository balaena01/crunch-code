import { celWidth, characterWidth, printer, letter, bell, phonograph } from './motion.js';
import { customNeck, hostFrames } from './host.js';
import { hallMaterials } from './materials.js';
import { shadowCode } from './game-shadows.js';

const [idle,reach,give]=hostFrames;
const bounds=f=>`vec2(${f.left}.,${f.right}.)`;

export const exposure = /* glsl */ `
// Apply the shoulder only after summing direct, bounced and scattered light.
vec3 expose(vec3 x) {
  x = max(vec3(0.), x * 1.12);
  vec3 shoulder = max(vec3(0.), x - .56);
  return sqrt(min(x, vec3(.56)) + shoulder / (1. + shoulder / .44));
}
`;

// The room and the moving mechanisms share the same irradiance and BRDF.
export const surfaceLight = /* glsl */ `
uniform highp sampler3D volume;
const float PI = 3.14159265;
vec3 bounce(vec3 p) {
  vec3 q = texture(volume, (p + vec3(4.2, 0., 2.)) / vec3(8.4, 3.5, 8.4)).rgb;
  return q * q;
}
// GGX distribution, Schlick Fresnel and Smith masking. The illustrated surfaces
// share the scene's lights and exposure, with broader diffuse response in fabric.
vec3 brdf(vec3 dir, vec3 intensity, vec3 v, vec3 n, vec3 base, float rough, float metal, float wrap) {
  vec3 l = normalize(dir), h = normalize(l+v);
  float nv = max(dot(n,v),.001), nl = max(dot(n,l),0.);
  float nh = clamp(dot(n,h),0.,1.), vh = clamp(dot(v,h),0.,1.);
  float a = rough*rough, k = .125*(rough+1.)*(rough+1.);
  float d = nh*nh*(a*a-1.)+1.;
  float ggx = a*a / max(.00001, PI*d*d);
  float mask = 1. / (4.*(nv*(1.-k)+k)*(nl*(1.-k)+k));
  vec3 f0 = mix(vec3(.045),base,metal);
  vec3 F = f0+(1.-f0)*pow(1.-vh,5.);
  vec3 diffuse = (1.-F)*(1.-metal)*base/PI;
  float diffuseCos = max(0.,(dot(n,l)+wrap)/(1.+wrap));
  return (diffuse*diffuseCos + F*ggx*mask*nl)*intensity / (.28+dot(dir,dir));
}
`;

export const lighting = surfaceLight + /* glsl */ `
uniform sampler2D wall;
uniform sampler2D figures;
uniform bool customHost;
uniform float time;
uniform float frame;
uniform float hologram;
uniform float printing;
uniform int hazeSteps;
uniform vec3 seal;
#ifdef VINYL
uniform vec2 musicLight;
#endif
varying vec3 world;
varying vec2 tex;
const vec3 leftPendant = vec3(-.87,1.84,-.45);
const vec3 rightPendant = vec3(.87,1.84,-.45);
const vec3 warm = vec3(4.,1.7,.72);
const vec3 keyPos = vec3(.8,1.56,1.08);
const vec3 keyPower = vec3(1.82,.61,.24);
const vec3 fillPos = vec3(-.56,1.48,.96);
const vec3 fillPower = vec3(.33,1.28,1.79);
const vec3 printerPos = vec3(${printer.x},${printer.y},${printer.z});
const vec3 panelPower = vec3(.034,.55,.79);
vec3 panelPos() { return vec3(sign(hologram)*.56,1.17,.84); }
vec3 linearRGB(vec3 s) { return s * s; }
float hash(vec2 p) {
  vec3 h = fract(p.xyx * vec3(.1031, .103, .0973));
  h += dot(h, h.yzx + 33.33);
  return fract((h.x + h.y) * h.z);
}
vec2 wallUV(vec3 p) { return (p.xy - vec2(0., 1.23)) / vec2(5.95, 3.35) + .5; }
const vec2 celSize = vec2(${celWidth}.0,1024.);
vec2 atlasUV(vec2 uv) {
  float x = frame < .5 ? ${idle.center}. : frame < 1.5 ? ${reach.center}. : ${give.center}.;
  if (customHost) x = 256. + 512.*frame;
  return vec2((x + (uv.x - .5)*celSize.x)/1536.,uv.y);
}
vec4 character(vec2 uv) {
  // The atlas has uneven gutters. Anchor each frame at the centre of the coat.
  vec2 coord = atlasUV(uv);
  vec2 range = frame < .5 ? ${bounds(idle)} : frame < 1.5 ? ${bounds(reach)} : ${bounds(give)};
  if (customHost) range = vec2(1.,511.) + 512.*frame;
  if (coord.x*1536. < range.x || coord.x*1536. > range.y || uv.y < 0. || uv.y > 1.) return vec4(0.);
  return texture2D(figures,coord);
}
float noise(vec2 p) {
  vec2 a = floor(p), f = fract(p);
  f = f*f*(3.-2.*f);
  return mix(mix(hash(a),hash(a+vec2(1,0)),f.x),mix(hash(a+vec2(0,1)),hash(a+1.),f.x),f.y);
}
// Integrate density along the actual view ray, ending at the visible surface.
// A warm pendant on each side and blue haze near the porthole.
vec3 scatter(vec3 pos) {
  vec3 ray = pos - cameraPosition;
  float len = length(ray);
  vec3 sum = vec3(0.);
  float stepSize = 1. / float(hazeSteps);
  for (int i=0; i<hazeSteps; ++i) {
    vec3 p = cameraPosition + ray * ((float(i) + .5) * stepSize);
    vec2 cone = vec2(abs(p.x)-.87, p.z+.45);
    float width = .075 + .28 * max(0., 1.84-p.y);
    float fog = exp(-dot(cone,cone)/(width*width)) / (.38 + width*3.);
    sum += vec3(.135,.058,.018)*fog + vec3(.006,.044,.078)*exp(-1.5*dot(p.xz+vec2(0.,1.75),p.xz+vec2(0.,1.75)));
    vec2 station = vec2(abs(p.x)-2.49,p.z-2.2);
    float coneSize = .096+.32*max(0.,2.34-p.y);
    vec3 hue = p.x > 0. ? vec3(.118,.023,.009) : vec3(.112,.069,.031);
    float density = .25+.75*smoothstep(.48,1.66,p.y);
    sum += density*hue*exp(-dot(station,station)/(coneSize*coneSize))/(.5+coneSize*2.);
    vec2 mist = vec2(4.2-abs(p.x),abs(p.z-2.2)-3.12);
    sum += vec3(.006,.046,.075)*exp(-dot(mist,mist)*.92);
  }
  // The thin layer around each lamp is smaller than a ray step. Evaluate its
  // glow at closest approach, clamped to the first surface on the ray.
  vec3 dir = ray / len;
  // Test both actual positions. sign(0) would put a third lamp in the centre
  // pixel column, and a panning camera can look across the centre of the bar.
  vec3 left = vec3(-.87,1.785,-.45) - cameraPosition;
  vec3 right = vec3(.87,1.785,-.45) - cameraPosition;
  left -= dir * clamp(dot(left,dir),0.,len);
  right -= dir * clamp(dot(right,dir),0.,len);
  float r2 = min(dot(left,left),dot(right,right));
  float glow = .43*exp(-72.*r2) + .068*exp(-12.*r2);
  vec3 lamps = vec3(1.,.41,.094)*glow;
  vec3 east = vec3(2.49,2.34,2.2)-cameraPosition;
  vec3 west = vec3(-2.49,2.34,2.2)-cameraPosition;
  east -= dir*clamp(dot(east,dir),0.,len);
  west -= dir*clamp(dot(west,dir),0.,len);
  lamps += vec3(.52,.058,.015)*exp(-26.*dot(east,east)) + vec3(.49,.269,.064)*exp(-26.*dot(west,west));
  #ifdef VINYL
    // The platter is drawn after the cached counter. Catch the pendant in
    // the grooves along the half-vector, independent of the label rotation.
    if (musicLight.x>0.) {
      vec3 centre=vec3(${phonograph.x}-.036,${phonograph.y}+.083,${phonograph.z});
      vec2 groove=pos.xz-centre.xz;
      float radius=length(groove);
      vec2 halfDir=normalize(rightPendant-centre).xz+normalize(cameraPosition-centre).xz;
      float glint=abs(dot(halfDir,groove))/max(radius*length(halfDir),.0001);
      float band=smoothstep(.045,.051,radius)*(1.-smoothstep(.133,.14,radius));
      band*=1.-smoothstep(.003,.009,abs(pos.y-centre.y));
      lamps+=vec3(.106,.048,.013)*musicLight.x*band*pow(glint,38.);
    }
  #endif
  return sum * (len*stepSize) + lamps;
}
`;

export const surfaceVertex = /* glsl */ `
attribute vec3 albedo;
attribute vec3 finish;
attribute vec2 lightUV;
varying vec2 bakedUV;
varying vec3 world;
varying vec3 N;
varying vec2 tex;
varying vec3 pigment;
varying vec3 prop;
void main() {
  vec4 p = modelMatrix * vec4(position, 1.);
  world = p.xyz;
  bakedUV = lightUV;
  tex = uv;
  // The top of decal 5 is fixed at V=.495. Reveal the stock through the
  // rollers instead of shrinking all of the printed lines into the slit.
  if (finish.z==-4. && finish.y<0.) tex.y=mix(.495,uv.y,length(modelMatrix[1].xyz));
  N = mat3(modelMatrix) * normal;
  pigment = albedo;
  prop = finish;
  gl_Position = projectionMatrix * viewMatrix * p;
}
`;

export const surfaceFragment = lighting + shadowCode + /* glsl */ `
uniform sampler2D decals;
uniform sampler2D walnut;
uniform sampler2D fascia;
uniform sampler2D counterMap;
uniform vec2 counterPixel;
uniform float deckCentre;
uniform vec3 dealer;
uniform float sliding;
varying vec3 N;
varying vec3 pigment;
varying vec3 prop;
vec3 lamp(vec3 dir, vec3 intensity, vec3 v, vec3 n, vec3 base) {
  return brdf(dir,intensity,v,n,base,prop.x,max(prop.y,0.),0.);
}
float contact(vec2 centre, vec2 radius) {
  vec2 v = (world.xz - centre) / radius;
  return smoothstep(.38, 1.6, length(v));
}
${hallMaterials}
void main() {
  vec3 v = normalize(cameraPosition - world);
  vec3 n = normalize(N);
  vec3 c = pigment;
  float kind = prop.z;
  if (kind < -4.5) {
    c = finishSurface(floor(-kind+.5),v,n);
  } else if (kind < -3.5) {
    vec3 base = linearRGB(texture2D(decals,tex).rgb);
    c = base*(vec3(.54,.52,.53)+bounce(world)*1.3);
    c += lamp(keyPos-world,keyPower*.6,v,n,base);
    c += lamp(fillPos-world,fillPower*.75,v,n,base);
    c += lamp(leftPendant-world,warm*.56,v,n,base);
  } else if (kind < -2.5) {
    c = linearRGB(texture2D(fascia, tex).rgb);
    c *= .80 + .36*smoothstep(.5,1.,c.r) + .05*sin(time*2.);
    c += vec3(.02,.024,.04)*pow(1.-abs(dot(n,v)),2.);

  } else if (kind > .5) {
    c *= kind;
    if (kind > 6.) c *= .15 + .32*printing;
    if (prop.x < 0.) {
      float centre = pow(max(0.,dot(n,v)),2.);
      float age = .65+.35*smoothstep(.0,.143,min(tex.y,1.-tex.y));
      c = mix(c*.32,c+vec3(.39,.34,.265),centre)*age;
    }
    if (kind > 3.5 && kind < 4.) {
      float rib = .5+.5*cos(tex.x*PI*48.);
      c *= (.45 + .55*max(dot(n,v),0.))*(.83 + .17*rib);
    }
  } else if (kind < -.5) {
    vec4 ink = texture2D(decals, tex);
    c = linearRGB(ink.rgb) * (.77 + pigment);
  } else {
    bool wood = prop.y < -.5;
    float grain = .0;
    if (wood) {
      vec2 xz = world.xz + vec2(0., world.y);
      float warp = noise(xz * vec2(3.,14.));
      grain = noise(xz * vec2(9.,540.) + warp*3.);
      c = linearRGB(texture2D(walnut,xz * vec2(.88,1.55)).rgb) * (.66+.37*grain);
      n = normalize(n + vec3(.003,0.,.012)*(grain-.5));
    } else if (prop.y>.45) {
      // Patina breaks up the long specular streaks on the old brass pipes
      // and trim. Keep the larger patches in world scale across each joint.
      vec2 local=facingUV(n,5.);
      vec3 patina=materialMap(5.,local);
      c*=.56+.81*patina;
      n=normalize(n+(patina.r-.47)*vec3(.038,.022,.043));
    }
    vec3 r = reflect(-v,n);
    vec3 base = c;
    float metal = max(0.,prop.y);
    vec3 indirect = bounce(world+n*.15);
    vec3 lit = base * (vec3(.1,.145,.19)+indirect*2.);
    if (bakedUV.x>0.) {
      vec3 light = irradiance();
      lit = base*(light+indirect*2.2);
      // Preserve view-dependent reflections on the varnish and metal.
      lit += lamp(keyPos-world,keyPower,v,n,vec3(0.));
      lit += lamp(fillPos-world,fillPower,v,n,vec3(0.));
    } else if (world.z > 1.12 || abs(world.x)>2.45) {
      lit += roomLight(v,n,base);
    } else {
      if (hazeSteps > 3) {
        lit += lamp(leftPendant-world, warm*.79, v,n,base);
        lit += lamp(rightPendant-world, warm*.79, v,n,base);
      } else {
        lit += lamp((world.x < 0. ? leftPendant : rightPendant)-world, warm, v,n,base);
      }
      lit += lamp(fillPos-world,fillPower,v,n,base);
      lit += lamp(keyPos-world,keyPower,v,n,base);
    }
    if (abs(hologram) > .001) {
      vec3 source = panelPos();
      vec3 light = panelPower*abs(hologram);
      lit += lamp(source-world,light,v,n,base);
      // A broad, soft reflection of the panel's lower edge in the varnish.
      if (wood && n.y > .9) {
        vec2 delta = (world.xz-source.xz)*vec2(2.4,8.);
        lit += light*.14*exp(-dot(delta,delta));
      }
    }
    vec3 mirror = environment(r,prop.x);
    if (wood && n.y > .9) {
      vec3 reflected = world + r * ((world.z-dealer.z)/max(.01,-r.z)) - dealer;
      vec4 actor = character(vec2(reflected.x/${characterWidth}+.5,reflected.y/1.7));
      vec3 tint = mix(vec3(.55,.79,.96),vec3(1.,.72,.5),smoothstep(-.14,.14,reflected.x));
      mirror = mix(mirror,linearRGB(actor.rgb)*tint*.32,actor.a);
      // Project the host towards the viewer from the centre of the window.
      // The low mip level produces a soft shadow from the broad source.
      vec3 occluder = mix(world,vec3(0.,1.38,-2.),(world.z-dealer.z)/(world.z+2.))-dealer;
      vec2 uv = vec2(occluder.x/${characterWidth}+.5,occluder.y/1.7);
      if (abs(uv.x-.5) < .36) lit *= 1.-.30*textureLod(figures,atlasUV(uv),5.).a;
      float shadow = contact(printerPos.xz+vec2(0.,.015),vec2(.16,.115))*contact(vec2(.584,.47),vec2(.24,.156))*contact(vec2(deckCentre,.54),vec2(.15,.15));
      shadow *= contact(vec2(${bell.x},${bell.z}),vec2(.139,.153)*${bell.scale});
      shadow *= contact(vec2(${phonograph.x},${phonograph.z}),vec2(.222,.191));
      float side=world.x<0.?-1.:1.;
      shadow*=contact(vec2(side*1.316,.51),vec2(.063));
      shadow*=contact(vec2(side*1.41,.43),vec2(.052));
      if (sliding > 0.) {
        vec2 paper = world.xz - seal.xz;
        vec2 edge = abs(mat2(.996,.09,-.09,.996)*paper) - vec2(${letter.width},${letter.height})*.5;
        float falloff = max(.009,seal.y-world.y);
        shadow *= 1.-sliding*(1.-smoothstep(0.,falloff*1.8,max(edge.x,edge.y)));
      }
      lit *= .18+.82*shadow;
      mirror *= .9*shadow;
      if (counterPixel.x>0.) {
        vec2 st=gl_FragCoord.xy*counterPixel;
        st.y=1.-st.y+(grain-.5)*.017;
        vec4 object=texture2D(counterMap,st);
        #ifndef FLOAT_LIGHT
          object.rgb*=4.*object.rgb/max(.07,object.a);
        #endif
        mirror=mirror*(1.-object.a)+object.rgb*(.60+.16*grain)*(.62+.38*shadow);
      }
      lit += vec3(.005,.12,.16)*exp(-13.*abs(world.z-.32));
    }
    float fresnel = pow(1.-max(0.,dot(n,v)), 4.);
    lit += mirror * mix(vec3(.065+fresnel*.76),base*1.45,metal) * (1.-prop.x*.6);
    c = lit;
  }
  if (kind==0. && playRadius>0.) c *= 1.-.64*occlusion(world,n);
  vec3 hot = printerPos-world;
  hot.x *= .55;
  c += vec3(.03,.64,.8)*(.044+.34*printing)*exp(-790.*dot(hot,hot));
  vec3 light = max(c+scatter(world),vec3(0.));
  #ifndef FLOAT_LIGHT
    light = sqrt(light)*.5;
  #endif
  // Keep the aperture mask for moving rain on a stationary camera.
  gl_FragColor = vec4(light,float(abs(kind+18.)>.1));
}
`;

export const actorVertex = /* glsl */ `
uniform bool customHost;
uniform mat4 customHead;
uniform float breath;
uniform float time;
uniform vec3 head;
uniform vec4 face;
uniform float frame;
uniform vec3 grip;
uniform vec3 elbow;
uniform vec3 seal;
uniform float tension;
uniform bool sleeves;
varying vec2 tex;
varying vec3 world;
varying mat3 basis;
varying float advance;
const float pixel = 1.7/1024.;
mat2 rotate2(float a) {
  float s=sin(a),c=cos(a);
  return mat2(c,s,-s,c);
}
vec3 joint(vec3 target, vec2 origin) {
  return target-(modelMatrix*vec4(origin*pixel,0.,1.)).xyz;
}
// Project only the sleeve's cross section onto the view plane. Its length,
// foreshortening and lighting follow the two bones in the room.
vec3 sleeveBone(vec2 p, vec2 a, vec2 b, vec3 begin, vec3 end) {
  vec2 axis = normalize(b-a);
  float s = dot(p-a,axis)/length(b-a);
  float radius = dot(p-a,vec2(-axis.y,axis.x));
  vec3 u = begin-cameraPosition, v = end-cameraPosition;
  vec2 dir = normalize(u.xy/u.z-v.xy/v.z);
  vec3 centre = mix(begin,end,s);
  return centre + vec3(-dir.y,dir.x,0.)*radius*(1.-centre.z*.42);
}
void main() {
  tex = uv;
  basis = mat3(modelMatrix);
  vec3 p = position;
  // Raise the shoulders with the head. The feet stay planted.
  vec4 q = modelMatrix * vec4(p,1.);
  advance = 0.;
  // Workshop poses have no separate hair or sleeve layers. Blend only
  // below the jaw, including the lift from breathing in the rigid motion.
  if (customHost) {
    float row = (1.-uv.y)*1024.;
    float w = 1.-smoothstep(${customNeck.rigid}.,${customNeck.end}.,row);
    vec3 body = p+vec3(.88*p.x,1.,.48)*breath*smoothstep(.36,.79,uv.y);
    vec3 skull = (customHead*vec4(p,1.)).xyz;
    basis *= mat3(1.)+w*(mat3(customHead)-mat3(1.));
    world = (modelMatrix*vec4(mix(body,skull,w),1.)).xyz;
    gl_Position = projectionMatrix*viewMatrix*vec4(world,1.);
    return;
  }
  // Skin the painted arm to the solved elbow and grip. The diagonal feather
  // lies in the transparent gap under the sleeve, clear of the pocket.
  if (frame > .5 && frame < 1.5) {
    vec2 pt = vec2(790.,512.) + p.xy*vec2(1.,-1.)/pixel;
    float sleeve = smoothstep(278.,339.,pt.y)*(1.-smoothstep(1103.,1129.,pt.x+pt.y));
    advance = sleeve*(1.-smoothstep(650.,736.,pt.x));
    const vec2 palm = vec2(-273.,74.)*pixel;
    const vec2 crook = vec2(-147.,122.)*pixel;
    const vec2 shoulder = vec2(-81.,205.)*pixel;
    vec3 pivot = (modelMatrix*vec4(shoulder,0.,1.)).xyz;
    vec3 upper = sleeveBone(p.xy,crook,shoulder,elbow,pivot);
    vec3 lower = sleeveBone(p.xy,palm,crook,grip,elbow);
    vec3 hand = grip+vec3((p.xy-palm)*.88,.004);
    // The lower edge is still in the slit as the grip closes. Let the paper
    // curve under its own weight once the machine releases it.
    hand.xy += tension*smoothstep(438.,512.,pt.y)*vec2(.036,-.005);
    vec3 arm = mix(lower,upper,smoothstep(613.,680.,pt.x));
    arm = mix(hand,arm,smoothstep(535.,603.,pt.x));
    q.xyz = mix(q.xyz,arm,advance);
  } else if (sleeves) {
    // The coat stays behind the arms. Both thumbs travel with the seal,
    // including the bottom of the envelope, until the 3D prop takes over.
    float row = 512.-p.y/pixel;
    advance = smoothstep(290.,401.,row);
    q.xyz += advance*joint(seal,vec2(6.,58.));
    q.z += .001;
  }
  // The skull pivots just inside the scarf. All the joints above it use
  // local coordinates so that neither the eyes nor the bangs slide on it.
  float neck = smoothstep(.348,.48,p.y);
  if (neck>0.) {
    vec3 local=p;
    float tip=smoothstep(.718,.776,p.y)*(1.-smoothstep(.083,.122,abs(p.x)));
    vec2 root=vec2(-.004,.73);
    local.xy=root+rotate2(head.z*tip)*(local.xy-root);
    float locks=smoothstep(.112,.197,abs(p.x))*smoothstep(.418,.5,p.y)*(1.-smoothstep(.58,.715,p.y));
    float lag=sin(time*2.83+sign(p.x)*.67);
    local.x+=sign(p.x)*locks*(.0059*lag+head.z*.048);
    local.y+=locks*(.0038*sin(time*3.36+p.x*8.)-.22*breath);
    local.z+=.018*locks*lag;
    vec3 jointPoint=vec3(0.,.465,0.);
    local-=jointPoint;
    float roll=head.x*neck;
    local.xy=rotate2(roll)*local.xy;
    float yaw=head.y*3.2*neck;
    local.xz=rotate2(-yaw)*local.xz;
    local+=jointPoint;
    local.xy+=vec2(head.y,-face.w)*neck;
    local.z+=.008*neck+.014*neck*face.y;
    q.xyz+=basis*(local-p);
    basis[0].xy=rotate2(roll)*basis[0].xy;
    basis[1].xy=rotate2(roll)*basis[1].xy;
    basis[0].xz=rotate2(-yaw)*basis[0].xz;
    basis[2].xz=rotate2(-yaw)*basis[2].xz;
  }
  float lungs=smoothstep(.36,.79,uv.y)*(1.-advance);
  q.y+=breath*lungs;
  q.z+=breath*.48*lungs*(1.-neck);
  q.x+=p.x*breath*.88*lungs*(1.-neck);
  world = q.xyz;
  gl_Position = projectionMatrix * viewMatrix * q;
}
`;

// Apply moving diffuse light after caching the room, and directly to the
// foreground host. The baked irradiance volume stays immutable.
export const indirect = /* glsl */ `
uniform highp sampler3D reflectedField;
vec3 liveBounce(vec3 p) {
  vec3 q = texture(reflectedField, (p + vec3(4.2,0.,2.)) / vec3(8.4,3.5,8.4)).rgb;
  return q*q;
}
`;

export const actorFragment = lighting + exposure + indirect + /* glsl */ `
uniform vec3 dealer;
uniform vec4 face;
uniform vec4 lamps;
uniform vec4 sweep;
uniform vec4 flair;
uniform sampler2D relief;
uniform highp sampler2D eyeMap;
uniform highp sampler2D distanceBuffer;
uniform vec2 depthStep;
uniform float printSheet;
uniform bool sleeves;
varying mat3 basis;
varying float advance;

// Use a stepped, spatially continuous stroke at 8 drawings/s. Slide the
// silhouette in its normal direction. Preserve the shape of small details.
float outline(float alpha) {
  vec2 px = 1./celSize;
  vec2 dx = vec2(5.*px.x,0.), dy = vec2(0.,5.*px.y);
  vec2 grad = vec2(character(tex+dx).a-character(tex-dx).a,
                   character(tex+dy).a-character(tex-dy).a);
  if (dot(grad,grad) < .02) return alpha;
  vec2 pos = tex*celSize/28. + mod(floor(time*8.),97.)*vec2(7.9,5.8);
  float offset = 1.65 + (noise(pos)-.5)*6.7+(noise(pos*2.6)-.5)*1.7;
  // Explicit LOD avoids a dotted seam where the UV offset meets solid ink.
  return textureLod(figures,atlasUV(tex+normalize(grad)*px*offset),0.).a;
}

// Workshop eyes stay in atlas space, before any head or neck motion.
// Slide the original lash over the iris and expose the local cheek colour.
vec3 workshopEyes(vec3 rgb,vec2 at) {
  vec2 p=vec2(at.x*1536.,(1.-at.y)*1024.);
  if (p.y>344. || all(equal(face.xyz,vec3(0.))) || any(notEqual(textureSize(eyeMap,0),ivec2(1536,4)))) return rgb;
  int x=int(p.x);
  vec4 span=texelFetch(eyeMap,ivec2(x,0),0);
  if (p.y<span.x || p.y>=span.w) return rgb;
  vec4 skin=texelFetch(eyeMap,ivec2(x,1),0);
  vec4 travel=texelFetch(eyeMap,ivec2(x,2),0);
  vec4 clip=texelFetch(eyeMap,ivec2(x,3),0);
  if (p.y<clip.x) return rgb;
  float blink=clamp(face.z,0.,1.);
  if (clip.y>0.) return mix(rgb,skin.rgb,smoothstep(0.,.8,blink));
  if (clip.z>0.) {
    // Thick straight lashes can touch both the pupil and the fringe.
    // Use clean ink from the lash centre for the closing arc.
    float u=(p.x-travel.x)/(travel.y+1.-travel.x);
    float arch=4.*u*(1.-u);
    float thickness=span.y-span.x-2.;
    float lid=span.y+blink*(travel.w*(2.5+3.*arch));
    if (blink>0.) {
      vec3 ink=textureLod(figures,vec2(clip.z/1536.,1.-clip.w/1024.),0.).rgb;
      float band=thickness*mix(1.,.44+.3*arch,blink);
      float fade=smoothstep(0.,.45,blink);
      vec3 base=mix(rgb,skin.rgb,fade);
      if (p.y<lid-band) return base;
      if (p.y<lid+1.) {
        float alpha=smoothstep(lid-band,lid-band+1.,p.y)*(1.-smoothstep(lid-1.,lid+1.,p.y));
        return mix(p.y<lid ? base : mix(rgb,skin.rgb,smoothstep(.55,1.,blink)),ink,alpha);
      }
      if (p.y>=span.z) return mix(rgb,skin.rgb,smoothstep(.55,.9,blink));
    }
    // The pupil meets a sloping lash. Carry its horizontal motion into
    // the ink and ease vertical motion in below it. Clamping to a single
    // source row here cuts a horizontal step through the pupil.
    float below=p.y-span.y;
    float overlap=thickness*.4;
    if (below<=-overlap || p.y>=span.z) return rgb;
    vec2 delta=clamp(face.xy,-1.,1.)*travel.zw*vec2(.72,.52)*skin.a;
    float sx=p.x-delta.x*smoothstep(-overlap,0.,below);
    vec4 limits=texelFetch(eyeMap,ivec2(int(sx),0),0);
    float sy=min(p.y+delta.y*smoothstep(0.,thickness*.6,below),limits.z-.5);
    float fade=smoothstep(0.,2.,min(span.z-p.y,limits.z-p.y));
    vec3 gaze=textureLod(figures,vec2(sx/1536.,1.-sy/1024.),0.).rgb;
    if (abs(sx-clip.z)>.23*(travel.y-travel.x)) fade*=smoothstep(.38,.75,max(max(gaze.r,gaze.g),gaze.b));
    return mix(mix(rgb,gaze,fade),skin.rgb,smoothstep(.65,1.,blink));
  }
  float fold=mix(span.y,span.z,.78);
  float lid=mix(span.y,fold,blink);
  float bottom=mix(span.z,fold,blink*blink);
  float slide=lid-span.y;
  vec3 color=rgb;
  if (blink==0. && (p.y<span.y || p.y>=span.z)) return rgb;
  if (p.y<lid) {
    float source=clamp(p.y-slide,span.x+2.,max(span.x+2.,span.y-2.));
    color=mix(skin.rgb,textureLod(figures,vec2(at.x,1.-source/1024.),0.).rgb,
              smoothstep(span.x+.5,span.x+1.5,p.y-slide));
  } else if (p.y>=bottom) {
    color=mix(rgb,skin.rgb,smoothstep(.0,.8,blink));
  } else {
    // Pin the outline. Move highlights, pupils and iris together within
    // the aperture, using the source column's own upper and lower limits.
    vec2 delta=clamp(face.xy,-1.,1.)*travel.zw;
    float sx=clamp(p.x-delta.x*skin.a,travel.x+.5,travel.y+.5);
    vec4 limits=texelFetch(eyeMap,ivec2(int(sx),0),0);
    float cut=texelFetch(eyeMap,ivec2(int(sx),3),0).x;
    if (p.y<cut) return rgb;
    if (limits.z>limits.y) {
      float taper=smoothstep(0.,5.,min(p.y-span.y,span.z-p.y));
      float sy=clamp(p.y+delta.y*taper,limits.y+.5,limits.z-.5);
      color=textureLod(figures,vec2(sx/1536.,1.-sy/1024.),0.).rgb;
    }
  }
  return color;
}

// Cel coordinates are in source pixels, positive y up. Use the original
// sclera as a stencil for the moving spiral, and draw the lashes over it.
vec3 eyes(vec3 rgb,vec2 eye,float side) {
  if (abs(eye.x)>19. || abs(eye.y)>16.) return rgb;
  // The bangs cross the inner corner of each eye. Bound the white stencil
  // with the orbital rim so a closed lid can never paint over a lock of hair.
  vec2 socket=(eye-vec2(1.85*side,0.))/vec2(16.35,14.52);
  float rim=dot(socket,socket);
  if (rim>1.27) return rgb;
  float blink=face.z;
  float sclera=smoothstep(.45,.63,max(rgb.g,rgb.b));
  vec2 gaze=eye-face.xy*vec2(4.55,3.08);
  float radius=length(gaze);
  float phase=atan(gaze.y,gaze.x+.0001)+radius*.981+.28*sin(time*2.08);
  float spiral=smoothstep(.15,.74,cos(phase))*(1.-smoothstep(10.4,11.8,radius));
  vec3 iris=mix(vec3(.002,.868,.938),vec3(.83,.99,1.),spiral);
  float catchlight=1.-smoothstep(1.38,2.18,length(gaze-vec2(-4.,5.)));
  iris+=vec3(.74,.17,.12)*catchlight;
  vec3 ball=mix(iris,vec3(.967,.969,1.),smoothstep(11.65,12.83,radius));
  float fold=-5.4+.013*eye.x*eye.x;
  float lid=mix(17.4,fold,blink);
  float lower=mix(-16.,fold,blink*blink*blink);
  float closed=max(smoothstep(lid-.77,lid+.15,eye.y),1.-smoothstep(lower-.15,lower+.77,eye.y));
  vec3 skin=vec3(.657,.414,.342)*(.969-.067*clamp(eye.y*.071,-1.,1.));
  rgb=mix(rgb,mix(ball,skin,closed),mix(sclera,smoothstep(.32,.5,max(rgb.g,rgb.b)),closed));
  float width=2.1*(1.-smoothstep(13.,18.,abs(eye.x)));
  float lash=(1.-smoothstep(width,width+.93,abs(eye.y-lid)))*smoothstep(.03,.3,blink);
  return mix(rgb,vec3(.018,.024,.066),lash*(1.-smoothstep(1.15,1.27,rim)));
}

vec3 relight(vec4 shape, vec3 paint, float border) {
  vec2 xy = (shape.rg*2.-1.)*.94;
  vec3 n = normalize(basis*vec3(xy,sqrt(max(.01,1.-dot(xy,xy)))));
  // The skinned wrist already has world depth. Only add the local relief.
  float depth = shape.b*255.*1.7/1024.;
  vec3 p = world + basis[2]*mix(depth,min(.024,depth),advance);
  vec3 v = normalize(cameraPosition-p);
  float hair = smoothstep(1.32,1.4,p.y-dealer.y)*smoothstep(.3,.75,paint.b);
  float rough = mix(.78,.5,hair);
  // Diffuse bounce and occlusion under bangs, the scarf, and between the
  // sleeves and torso. Both key lights and pendants also shade the furniture.
  vec3 ambient = vec3(.235,.235,.302)+2.15*bounce(p+n*.09);
  ambient += 1.45*liveBounce(p+n*.09);
  ambient *= (.8+.2*n.y)*shape.a;
  vec3 lit = paint*ambient;
  lit += brdf(keyPos-p,keyPower,v,n,paint,rough,0.,.18);
  lit += brdf(fillPos-p,fillPower,v,n,paint,rough,0.,.18);
  vec3 side = p.x < 0. ? leftPendant : rightPendant;
  lit += brdf(side-p,warm*.96,v,n,paint,rough,0.,.24);
  // Backlighting through white hair and the edge of the coat.
  float rim = pow(1.-clamp(dot(n,v),0.,1.),2.);
  float windowLight = max(0.,dot(n,normalize(vec3(0.,1.38,-2.)-p))+.51);
  vec3 pane=mix(vec3(.04,.52,.91),lamps.rgb,clamp(lamps.w*.96,0.,1.));
  lit += (paint+.05)*pane*(windowLight+.45*rim+.53*border)*(.46+hair);
  // Backlight on the hair, and a narrow moving reflection from the lamp
  // travelling around the porthole. A strike lights the coat from below.
  vec3 runner=vec3(vec2(0.,1.38)+.79*sweep.xy,-.48)-p;
  float beam=max(0.,dot(n,normalize(runner))+.58)/(.24+dot(runner,runner));
  lit+=pane*(paint+.032)*beam*(.31+lamps.w*1.37);
  lit+=flair.rgb*flair.a*(paint+.049)*(.12+.34*rim+.29*border)*(.56+.5*abs(n.x));
  lit+=vec3(1.,.48,.1)*sweep.z*(paint+.02)*(.045+.63*max(0.,dot(n,normalize(vec3(.27,.91,.78)-p))));
  lit += paint*vec3(1.,.46,.15)*(rim+.75*border)*max(0.,dot(n,normalize(side-p))+.43);
  if (abs(hologram) > .001)
    lit += brdf(panelPos()-p,panelPower*abs(hologram),v,n,paint,rough,0.,.24);
  // The ticket slit illuminates the palm and cuff from below. Its impact
  // falls off across the coat and drops to zero after the paper is taken.
  vec3 slit = printerPos-p;
  float under = (printing+.025)*(.22+max(0.,dot(n,normalize(slit))));
  lit += vec3(.012,.148,.19)*under*(paint+.026)/(.035+dot(slit,slit));
  vec3 rail = vec3(1.05,1.6,-1.58)-p;
  lit += vec3(.015,.14,.19)*paint*max(0.,dot(n,normalize(rail)))/(.16+dot(rail,rail));
  return lit * mix(.68,1.,smoothstep(.84,1.13,p.y-dealer.y)) * (.4+.6*shape.a);
}

void main() {
  // Retain occlusion at the counter, including during a printed handoff.
  if (gl_FragCoord.z > texture2D(distanceBuffer,gl_FragCoord.xy*depthStep).r+.0000004) discard;
  vec4 a = character(tex);
  vec2 at = atlasUV(tex);
  if (!customHost && frame > 1.5) {
    // Trace the inside seam, the cuffs and the envelope in the third cel.
    // Positive y runs down from the top of the drawing.
    vec2 p = vec2((tex.x-.5)*celSize.x,(1.-tex.y)*celSize.y);
    float seam = mix(74.,54.,clamp((p.y-300.)/27.,0.,1.))
                 -.11*clamp(p.y-327.,0.,20.)-.34*max(0.,p.y-347.);
    if (sleeves) {
      if (p.y<288. || (p.y<407. && abs(p.x-3.)<seam-1.5)) discard;
      float cuff = 484.-.012*pow(max(0.,abs(p.x)-99.),2.);
      if (p.y>504.8-.013*p.x || (p.y>cuff && abs(p.x-6.)>89.)) discard;
    } else if (p.y>338. && p.y<506.) {
      // Fill the small area revealed below the moving hands from the idle
      // coat. Align its fasteners with the ones on the delivery drawing.
      float edge = 66.+.25*(p.y-338.)+.25*max(0.,p.y-452.);
      if (p.y<484. && abs(p.x-2.)>edge) discard;
      bool behind = p.y<484. || abs(p.x-6.)<90.;
      if (behind && (p.y>405. || abs(p.x-3.)>seam-1.)) {
        at.x = (${idle.center}.+p.x+6.)/1536.;
        a = textureLod(figures,at,0.);
      }
    }
  }
  // The printer owns the slip until its top edge meets the fingers.
  if (!customHost && frame > .5 && frame < 1.5 && printSheet > .5) {
    vec2 pt = vec2(at.x*1536.,(1.-at.y)*1024.);
    if (pt.x < 533. && pt.y > 439.+.19*(pt.x-512.)) discard;
  }
  if (a.a < .03 && textureLod(figures,at,3.).a < .012) discard;
  float alpha = smoothstep(.09,.92,outline(a.a));
  if (alpha < .02) discard;
  vec4 shape = texture2D(relief,at);
  vec2 eye = (tex-.5)*celSize;
  if (customHost) {
    eye=vec2(1024.);
    a.rgb=workshopEyes(a.rgb,at);
  }
  else if (frame>.5 && frame<1.5) eye -= eye.x < -42. ? vec2(-66.,302.) : vec2(-20.,318.);
  else {
    float side=sign(eye.x);
    eye-=vec2(side*(frame<.5?30.05:29.95)+(frame<.5?1.25:.54),335.28+.82*side);
    a.rgb=eyes(a.rgb,eye,side);
  }
  vec3 paint = linearRGB(a.rgb);
  float value = max(max(a.r,a.b),a.g);
  float ink = smoothstep(.09,.31,value)*smoothstep(.12,.84,a.a);
  float border = 1.-smoothstep(.29,.97,textureLod(figures,at,4.6).a);
  vec3 col = relight(shape,paint,border);
  // Keep deep navy ink even under bright sources. The spirals emit light
  // independently of the skin so they remain legible under the fringe.
  float teal = smoothstep(.32,.71,a.g-a.r)*smoothstep(.5,.93,a.b);
  if (!customHost) col += vec3(.002,.55,.75)*teal*(.39+smoothstep(1.32,1.43,world.y-dealer.y));
  // Reflected light around the luminous eyes follows the change of pose.
  col += vec3(.002,.082,.113)*exp(-dot(eye,eye)/426.)*(1.-face.z);
  vec3 line = vec3(.001,.003,.013) + border*mix(vec3(.002,.015,.022),vec3(.025,.011,.003),smoothstep(.38,.62,tex.x));
  col = mix(line,col,ink);
  gl_FragColor = vec4(expose(col),alpha);
}
`;
