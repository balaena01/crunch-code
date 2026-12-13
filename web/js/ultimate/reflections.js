// Local reflections in the walnut. Only the counter and its props occupy
// layer 2. The wall, window and host use the rough reflections in shaders.js.
import * as T from '../../vendor/three/three.module.min.js';

const height=.86;
const top=new T.Box3(new T.Vector3(-2.755,height,.32),new T.Vector3(2.755,height+.002,1.03));
const clip=new T.Plane(new T.Vector3(0,1,0),-height-.0003);

export function counterReflection(renderer,camera,scene,uniforms,type) {
  const mirror=new T.PerspectiveCamera();
  mirror.layers.set(2);
  const frustum=new T.Frustum(), plane=new T.Plane();
  const target=new T.WebGLRenderTarget(1,1,{type});
  const pixel=new T.Vector2();
  uniforms.counterPixel={value:pixel};
  uniforms.counterMap={value:null};
  return {
    resize(w,h) {
      // The rough varnish never needs a full-resolution image.
      const scale=Math.min(.25,448/Math.max(w,h));
      target.setSize(Math.ceil(w*scale),Math.ceil(h*scale));
    },
    render(projection,w,h) {
      pixel.set(0,0);
      uniforms.counterMap.value=null;
      if (!frustum.setFromProjectionMatrix(projection).intersectsBox(top)) return;
      const {position,rotation}=camera;
      mirror.position.set(position.x,2*height-position.y,position.z);
      mirror.rotation.set(-rotation.x,rotation.y,0,'YXZ');
      mirror.updateMatrixWorld();
      mirror.projectionMatrix.copy(camera.projectionMatrix);
      const p=mirror.projectionMatrix.elements;
      p[9]=-p[9];
      // Put the oblique near plane on the wood. In clip coordinates z+w
      // now equals height above the counter. Its underside cannot obscure
      // a reflection or force a fragment discard in the main pass.
      plane.copy(clip).applyMatrix4(mirror.matrixWorldInverse);
      p[2]=plane.normal.x;
      p[6]=plane.normal.y;
      p[10]=plane.normal.z+1;
      p[14]=plane.constant;
      mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert();
      const alpha=renderer.getClearAlpha();
      renderer.setRenderTarget(target);
      renderer.setClearAlpha(0);
      renderer.clear();
      renderer.setClearAlpha(alpha);
      renderer.render(scene,mirror);
      uniforms.counterMap.value=target.texture;
      pixel.set(1/w,1/h);
    },
    dispose() { target.dispose(); },
  };
}
