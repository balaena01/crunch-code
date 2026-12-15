// The bottom right of metal.webp is pitted steel. The top left is brass.
// Project in the assembled part's coordinates so rust stays on moving metal.
// A single filtered sample supplies colour, roughness and surface relief.
export const machineFinish=/* glsl */ `
void wornMetal(vec3 part,vec3 p,inout vec3 n,inout vec3 body,inout float rough,float metal) {
  vec2 panel=(part.xy+part.z*vec2(.51,.82))*2.37+vec2(.39,.57);
  vec2 corner=metal>.72 && body.r>body.b*1.55 ? vec2(.015,.515) : vec2(.515,.015);
  vec3 oxide=texture2D(salvaged,corner+.47*abs(mod(panel+1.,2.)-1.)).rgb;
  float relief=dot(oxide,vec3(.35,.5,.15));
  float rust=smoothstep(.064,.28,oxide.r-oxide.b);
  float polished=smoothstep(.66,.9,metal);
  body*=mix(vec3(.32)+oxide*2.35,vec3(.68)+oxide*.98,polished);
  body=mix(body,vec3(.24,.069,.023),rust*(.6-.48*polished));
  rough=clamp(rough+(.34-relief)*.32+rust*.085,.18,.85);
  vec3 dx=dFdx(p), dy=dFdy(p);
  vec3 u=cross(dy,n), v=cross(n,dx);
  float det=dot(dx,u);
  vec3 grad=(u*dFdx(relief)+v*dFdy(relief))*sign(det);
  n=normalize(n-grad*(.00064-.00036*polished)/max(.00000007,abs(det)));
}
`;
