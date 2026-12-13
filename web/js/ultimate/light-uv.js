// Secondary UVs for static, mostly planar surfaces. Both the C++ export
// and the browser call this code. No chart metadata travels over the wire.
import * as T from '../../vendor/three/three.module.min.js';

export const lightSize = 1536;
const density = 51;
const resolution = length => Math.ceil(Math.round(length*1e4)*density/1e4)+1;

export function lightCoordinates(meshes) {
  const faces = [];
  for (const mesh of meshes) {
    const g = mesh.geometry;
    const { position } = g.attributes;
    mesh.updateWorldMatrix(true,false);
    const point = i => new T.Vector3().fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
    const uv = new T.BufferAttribute(new Uint16Array(position.count*2),2,true);
    g.setAttribute('lightUV',uv);
    for (const [start,cols,count] of g.userData.faces) {
      let origin, right, down;
      if (cols) {
        origin = point(start);
        right = point(start+cols-1).sub(origin);
        down = point(start+count-cols).sub(origin);
        // The middle of a rounded face sits in front of its corner vertices.
        if (cols>2) {
          const normal = new T.Vector3().crossVectors(down,right).normalize();
          origin.addScaledVector(normal,point(start+cols+1).sub(origin).dot(normal));
        }
      } else {
        // Walls with holes are planar but their triangulation is irregular.
        const local = new T.Box3();
        for (let i=start;i<start+count;i++) local.expandByPoint(new T.Vector3().fromBufferAttribute(position,i));
        origin = new T.Vector3(local.min.x,local.max.y,local.min.z).applyMatrix4(mesh.matrixWorld);
        right = local.max.clone().applyMatrix4(mesh.matrixWorld).sub(origin);
        down = local.min.clone().applyMatrix4(mesh.matrixWorld).sub(origin);
      }
      // Discard the back of each wall, the underside of the floor, etc.
      // Use a generous box around the entire accessible camera path.
      const facing = new T.Vector3().crossVectors(down,right).normalize();
      const extent = new T.Vector3(facing.x>0?2.2:-3.1,facing.y>0?1.75:.68,facing.z>0?3.8:1.61);
      if (Math.round(facing.dot(extent.sub(origin))*1000)<-25) continue;
      const w = resolution(right.length()), h = resolution(down.length());
      if (Math.min(w,h)<3 || w*h<28) continue;
      faces.push({start,count,origin,right,down,w,h,uv,point});
    }
  }
  // Shelf packing. Sort by integral height only. Stable order avoids any
  // layout difference due to floating-point rounding between JS engines.
  faces.sort((a,b)=>b.h-a.h);
  let x=0,y=0,row=0;
  for (const f of faces) {
    if (x+f.w+2>lightSize) { x=0; y+=row; row=0; }
    if (y+f.h+2>lightSize) throw new Error('Tavern light atlas full');
    f.x=x+1;
    f.y=y+1;
    const u=f.right.clone().divideScalar(f.right.lengthSq()), v=f.down.clone().divideScalar(f.down.lengthSq());
    for (let i=f.start;i<f.start+f.count;i++) {
      const d=f.point(i).sub(f.origin);
      f.uv.setXY(i,(f.x+.5+(f.w-1)*d.dot(u))/lightSize,1-(f.y+.5+(f.h-1)*d.dot(v))/lightSize);
    }
    x+=f.w+2;
    row=Math.max(row,f.h+2);
  }
  return faces;
}
