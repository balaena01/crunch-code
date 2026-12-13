// A small second light map only while a game is active. The fixed room has
// its baked light. Layer 1 contains the moving pieces, rack and handle.
import * as T from '../../vendor/three/three.module.min.js';
import { table, machine, bell } from './motion.js';

export const shadowCode=/* glsl */ `
uniform highp sampler2DShadow playDepth;
uniform mat4 toPlayLight;
uniform vec3 playDirection;
uniform float playRadius;
float occlusion(vec3 p, vec3 n) {
  if (playRadius==0.) return 0.;
  float slope=1.-max(0.,dot(playDirection,n));
  vec4 clip=toPlayLight*vec4(p+.0014*n,1.);
  vec3 uv=clip.xyz*.5+.5;
  if (any(greaterThan(abs(uv-.5),vec3(.495)))) return 0.;
  uv.z-=.00018+.0019*slope;
  vec2 u=vec2(.42,1.07)*playRadius;
  vec2 v=vec2(u.y,-u.x);
  float a=texture(playDepth,uv+vec3(u,0.))+texture(playDepth,uv-vec3(u,0.));
  a+=texture(playDepth,uv+vec3(v,0.))+texture(playDepth,uv-vec3(v,0.));
  return 1.-.25*a;
}
`;

export function gameShadows(renderer,scene,uniforms) {
  const camera=new T.OrthographicCamera(-1,1,1,-1,.01,3.3);
  camera.layers.set(1);
  const material=new T.MeshDepthMaterial({side:T.DoubleSide,colorWrite:false});
  const depth=new T.DepthTexture(1,1,T.UnsignedIntType);
  depth.compareFunction=T.LessEqualCompare;
  depth.minFilter=depth.magFilter=T.LinearFilter;
  const target=new T.WebGLRenderTarget(1,1,{depthTexture:depth});
  const matrix=new T.Matrix4(),dir=new T.Vector3();
  uniforms.playDepth={value:depth};
  uniforms.toPlayLight={value:matrix};
  uniforms.playDirection={value:dir};
  uniforms.playRadius={value:0};
  renderer.initRenderTarget(target);
  let last=0;
  return {
    render(id,lite) {
      const size=id ? lite?512:896 : 1;
      if (target.width!==size) {
        target.setSize(size,size);
        renderer.initRenderTarget(target);
      }
      uniforms.playRadius.value=id ? 1/size : 0;
      if (!id) return;
      if (last!==id) {
        const card=id===1;
        const centre=id===3 ? new T.Vector3(bell.x,.93,bell.z) :
          card ? new T.Vector3(table.x,.91,.662) : new T.Vector3(machine.x-.43,1.095,machine.z);
        const extent=id===3 ? .249 : card ? .596 : 1.04;
        camera.left=camera.bottom=-extent;
        camera.right=camera.top=extent;
        camera.updateProjectionMatrix();
        if (id===3) camera.position.set(.87,1.83,-.45);
        else if (card) camera.position.set(-1.36,2.12,.161);
        else camera.position.set(1.86,2.04,1.74);
        dir.subVectors(camera.position,centre).normalize();
        camera.lookAt(centre);
        camera.updateMatrixWorld();
        matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
        last=id;
      }
      renderer.setRenderTarget(target);
      renderer.clear();
      scene.overrideMaterial=material;
      try { renderer.render(scene,camera); }
      finally { scene.overrideMaterial=null; }
    },
    dispose() { material.dispose();target.dispose(); },
  };
}
