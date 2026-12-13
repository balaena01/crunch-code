// Finishes shared by the architecture and the objects in the room.
export const hallMaterials = /* glsl */ `
uniform sampler2D salvaged;
uniform sampler2D ruin;
uniform sampler2D detail;
uniform sampler2D city;
uniform sampler2D signs;
uniform sampler2D props;
uniform sampler2D lightmap;
varying vec2 bakedUV;

vec3 irradiance() {
  vec3 encoded = texture2D(lightmap,bakedUV).rgb;
  return encoded*encoded*4.;
}

vec2 mirrored(vec2 uv) { return abs(mod(uv+1.,2.)-1.); }
vec2 quadrant(float id,vec2 uv) {
  vec2 corner = vec2(mod(id,2.),1.-floor(mod(id,4.)*.5));
  return (corner+.016+.968*mirrored(uv))*.5;
}
vec3 materialMap(float id,vec2 uv) {
  vec2 st = quadrant(id-5.,uv);
  if (id<8.5) return texture2D(salvaged,st).rgb;
  if (id<12.5) return texture2D(ruin,st).rgb;
  if (id<16.5) return texture2D(detail,st).rgb;
  if (id>20.5) {
    if (id==23.) uv.x = (uv.x-.5)*1.88+.5;
    vec3 sampleColor = texture2D(props,quadrant(min(id-21.,3.),uv)).rgb;
    if (id==25.) return sampleColor*vec3(1.84,.83,.54);
    return sampleColor;
  }
  return texture2D(walnut,uv).rgb;
}

// Fixed world scale keeps the grain on a long narrow girder as small as
// on a crate. The atlas is mirrored to avoid seams on large wall sections.
vec2 facingUV(vec3 n,float id) {
  vec3 h = abs(n);
  vec2 q = h.y>max(h.x,h.z) ? world.xz : h.z>h.x ? world.xy : world.zy;
  float scale = id==10. ? .872 : id==9. ? .492 : id==12. ? 1.02 : id==20. ? 1.25 : 1.31;
  return q*scale+vec2(.39,.63);
}

// The exterior is a long way behind the glass. Drops and condensation use
// the intersection with the broken window, not the far city coordinates.
vec3 exterior(vec3 n) {
  vec3 ray = world-cameraPosition;
  float z = abs(n.z)>.5 ? 5.4 : 5.27;
  vec3 pane = world + ray * (z/min(-.05,dot(ray,n)));
  vec2 glass = vec2(dot(pane.xz,vec2(n.z,-n.x)),pane.y);
  vec2 uv = (tex-.5)*1.48+.5;
  float wet = noise(glass*vec2(88.,5.));
  vec3 c = texture2D(city,mirrored(uv+vec2((wet-.5)*.0018,.0))).rgb;
  c = linearRGB(c)*vec3(.91,1.06,1.18);
  c += vec3(.006,.026,.037)*wet;
  return c*(.78+.21*noise(glass*3.));
}

// Approximate the surroundings for rough reflections with a box-projected
// view. A reflection of the rear bulkhead must not show the bar's hatch.
vec3 environment(vec3 r, float rough) {
  vec3 direction=step(vec3(0.),r);
  vec3 inv = (2.*direction-1.)/max(abs(r),vec3(.0001));
  vec3 bound = mix(vec3(-4.2,0.,-2.),vec3(4.2,3.5,6.4),direction);
  vec3 dist = (bound-world)*inv;
  vec3 hit = world + r*max(0.,min(min(dist.x,dist.y),dist.z));
  if (hit.z < -1.94) {
    vec2 st = wallUV(hit);
    vec3 bar = linearRGB(textureLod(wall,mirrored(st),1.+rough*4.).rgb);
    if (length(hit.xy-vec2(0.,1.38))<.86) bar = linearRGB(textureLod(city,st,2.+rough*5.).rgb);
    return bar;
  }
  float bay = abs(abs(hit.z-2.2)-3.12);
  float sky = (1.-smoothstep(.5,.94,bay))*smoothstep(3.78,4.18,abs(hit.x));
  vec3 env = vec3(.038,.055,.064)+sky*vec3(.06,.42,.74);
  vec3 strip = vec3(.96,.32,.069);
  if (hit.x>3.95) strip=vec3(1.,.125,.035);
  if (hit.x<-3.95) strip=vec3(.045,.58,.84);
  env += strip*exp(-23.*abs(hit.y-2.17));
  env += vec3(.04,.58,.81)*exp(-15.*abs(abs(hit.x)-.8))*smoothstep(3.1,3.5,hit.y);
  return env;
}

vec3 roomLight(vec3 v,vec3 n,vec3 base) {
  vec3 c=vec3(0.);
  float s = world.x<0. ? -1. : 1.;
  if (world.z < 1.45) {
    c += lamp(vec3(s*.87,1.79,-.45)-world,warm*1.17,v,n,base);
    c += lamp(vec3(s*1.75,1.65,-1.32)-world,vec3(1.68,.65,.21),v,n,base);
    c += lamp(vec3(0.,1.42,-1.71)-world,vec3(.14,1.31,2.49),v,n,base);
  }
  if (world.z > -.52) {
    vec3 hue = s>0. ? vec3(5.68,.87,.32) : vec3(4.86,2.56,1.28);
    c += lamp(vec3(s*2.49,2.34,2.2)-world,hue,v,n,base);
    if (abs(world.x)>1.48) {
      vec3 bay=vec3(s*3.89,1.88,world.z<2.2?-.92:5.32);
      c += lamp(bay-world,vec3(.39,2.22,3.74),v,n,base);
      vec3 rail=vec3(s*3.77,1.72,2.2+(world.z<2.2?-1.91:1.91));
      c += lamp(rail-world,s<0.?vec3(.061,1.1,1.33):vec3(1.57,.12,.042),v,n,base);
    }
  }
  if (world.z>2.92) {
    c += lamp(vec3(s*1.39,2.25,4.76)-world,warm*1.47,v,n,base);
    c += lamp(vec3(.93,2.02,5.828)-world,vec3(.14,1.17,1.67),v,n,base);
  }
  return c;
}

vec3 finishSurface(float id,vec3 v,vec3 n) {
  if (id==17.) {
    vec2 st=vec2(tex.x,(3.-prop.x+.02+.96*tex.y)/4.);
    return linearRGB(texture2D(signs,st).rgb)*2.18;
  }
  if (id==18.) return exterior(n);
  if (id==19.) {
    vec2 st=vec2((world.x < 0. ? .013 : .77)+tex.x*.216,.289+tex.y*.484);
    vec3 b = linearRGB(texture2D(wall,st).rgb);
    return b*(.29+.18*noise(tex*vec2(4.,8.)));
  }
  bool weathered = id==5. || id==8. || id==9. || id==10. || id==12. || id==20.;
  vec3 albedo=materialMap(id,weathered?facingUV(n,id):tex);
  vec3 base=linearRGB(albedo);
  bool panel=id>=13. && id<=16.;
  float rough=prop.x;
  if (id==11.) {
    // Water sits in patches in the cracked concrete, preserving the dry grit.
    float water=smoothstep(.33,.69,noise(world.xz*1.84)+.23*noise(world.xz*15.));
    base*=1.-.43*water;
    rough=mix(.81,.235,water);
    n=normalize(n+vec3(.02,.0,.027)*(albedo.r-.42));
  }
  float groove=dot(albedo,vec3(.31,.56,.13));
  if (weathered || id==11.) {
    vec3 a=dFdx(world), b=dFdy(world);
    vec3 x=cross(b,n), y=cross(n,a);
    float strength = id==9. || id==10. ? .0075 : .0026;
    vec3 normalGrad = dFdx(groove)*x+dFdy(groove)*y;
    n=normalize(n-strength*normalGrad/max(.000002,abs(dot(a,x))));
  }
  vec3 indirect=bounce(world+.12*n);
  vec3 lit;
  if (bakedUV.x>0.) {
    vec3 lighting=irradiance();
    lit=base*(lighting+indirect*2.45);
    if (rough<.6) {
      vec3 lampPos = world.z>3.37 ? vec3(sign(world.x)*1.39,2.25,4.76)
                       : world.z>1.21 ? vec3(sign(world.x)*2.49,2.34,2.2)
                       : vec3(sign(world.x)*.87,1.78,-.45);
      lit+=brdf(lampPos-world,warm*.64,v,n,vec3(.018),rough,prop.y,0.)*min(vec3(1.),2.*lighting);
    }
  } else {
    lit=base*(vec3(.105,.146,.17)+2.4*indirect+max(n.y,0.)*.07);
    lit+=roomLight(v,n,base);
  }
  if (panel) lit+=base*(id==13. ? .18:.11);
  if (id>20.5 && world.z<1.2) {
    lit+=lamp(fillPos-world,fillPower*.5,v,n,base);
    lit+=lamp(keyPos-world,keyPower*.78,v,n,base);
    if (id>=24.) lit+=vec3(.018,.053,.056)*pow(1.-max(0.,dot(n,v)),2.);
  }
  if (id==14.) {
    // Illuminated gauge faces on the radio.
    lit+=vec3(.39,.14,.027)*smoothstep(.4,.79,albedo.r)*smoothstep(.09,.26,albedo.r-albedo.b);
  }
  if (world.y<.48) lit *= .57+.43*smoothstep(0.,.48,world.y);
  if (id==11.) {
    float edge=min(4.2-abs(world.x),4.2-abs(world.z-2.2));
    lit *= .45+.55*smoothstep(.05,.84,edge);
    lit *= .27+.73*contact(vec2(3.48,2.2),vec2(.53,.81));
    lit *= .29+.71*contact(vec2(-3.74,2.2),vec2(.84,1.56));
    lit *= .29+.71*contact(vec2(1.16,5.87),vec2(1.66,.92));
  }
  vec3 reflection=environment(reflect(-v,n),rough);
  float fresnel=pow(1.-max(0.,dot(v,n)),4.);
  lit+=reflection*mix(vec3(.04+.65*fresnel),.91*base,prop.y)*(1.-rough*.86)*(.43+.98*groove);
  if (id==8. || id==12. || id==5.) {
    vec2 edge = min(tex,1.-tex)/max(fwidth(tex),vec2(.00001));
    float wear = 1.-smoothstep(.16,1.52,min(edge.x,edge.y));
    lit+=vec3(.095,.065,.041)*wear*groove;
  }
  return lit;
}
`;
