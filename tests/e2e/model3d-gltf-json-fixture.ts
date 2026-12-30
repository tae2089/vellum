import { Buffer } from "node:buffer";

export function makeTriangleGltf(paddingBytes = 0): string {
  const positions = [0, 0, 0, 3, 0, 0, 0, 2, 0];
  const buffer = Buffer.alloc(positions.length * Float32Array.BYTES_PER_ELEMENT);
  positions.forEach((position, index) => {
    buffer.writeFloatLE(position, index * Float32Array.BYTES_PER_ELEMENT);
  });
  const document = {
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    scene: 0,
    buffers: [
      {
        uri: `data:application/octet-stream;base64,${buffer.toString("base64")}`,
        byteLength: buffer.byteLength,
      },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: buffer.byteLength, target: 34962 }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [3, 2, 0],
      },
    ],
    meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
  };
  return JSON.stringify(document) + " ".repeat(paddingBytes);
}
