// Export the actual indexed scene. With no argument the mesh is only checked.
import fs from 'node:fs';
import path from 'node:path';
import * as T from '../web/vendor/three/three.module.min.js';
import { buildHall } from '../web/js/ultimate/hall.js';
import { furniture } from '../web/js/ultimate/furniture.js';
import { lightCoordinates, lightSize } from '../web/js/ultimate/light-uv.js';

const {hall} = buildHall();
const {room,slot} = furniture();
const meshes = [room,...hall.children];
const faces = lightCoordinates(meshes);
const records = [];
let triangles=0,vertices=0;
const vec = new T.Vector3();
for (const mesh of [...meshes,slot]) {
  mesh.updateWorldMatrix(true,false);
  const { attributes:{position,finish}, index } = mesh.geometry;
  vertices += position.count;
  for (let i=0;i<index.count;i+=3) {
    const kind = finish.getZ(index.array[i]);
    if (kind>0 || kind===-18) continue;
    for (let j=0;j<3;j++) {
      vec.fromBufferAttribute(position,index.array[i+j]).applyMatrix4(mesh.matrixWorld);
      records.push(vec.x,vec.y,vec.z);
    }
    triangles++;
  }
}
for (const {x,y,w,h,origin,right,down} of faces) records.push(x,y,w,h,...origin.toArray(),...right.toArray(),...down.toArray());
const pixels = faces.reduce((sum,f)=>sum+f.w*f.h,0);
console.log({lightSize,vertices,triangles,faces:faces.length,pixels,rows:faces.at(-1).y+faces.at(-1).h});
if (process.argv[2]) {
  const file=path.resolve(process.argv[2]);
  fs.writeFileSync(file,Buffer.concat([
    Buffer.from(new Uint32Array([lightSize,triangles,faces.length]).buffer),
    Buffer.from(new Float32Array(records).buffer),
  ]));
}
