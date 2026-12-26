import path from "node:path";
import type { Locator } from "@playwright/test";

export async function installFormatAdapters(viewer: Locator) {
  const modulePath = path.resolve("packages/core/dist/index.js");
  await viewer.evaluate(async (el, url) => {
    const { IfcBimDocumentAdapter, Model3dDocumentAdapter, DicomDocumentAdapter } = await import(
      url
    );
    type Viewer = HTMLElement & { getEngine(): { registerAdapter(adapter: unknown): void } };
    const engine = (el as Viewer).getEngine();
    for (const Adapter of [IfcBimDocumentAdapter, Model3dDocumentAdapter, DicomDocumentAdapter]) {
      engine.registerAdapter(new Adapter());
    }
    el.setAttribute("locale", "ko");
  }, `/@fs/${modulePath}`);
}

function partialTiff() {
  // The first page is complete. A second directory is referenced past EOF.
  const width = 448;
  const height = 256;
  const start = 8 + width * height;
  const tags = [
    [256, 4, width],
    [257, 4, height],
    [258, 3, 8],
    [259, 3, 1],
    [262, 3, 1],
    [273, 4, 8],
    [278, 4, height],
    [279, 4, width * height],
  ] as const;
  const bytes = Buffer.alloc(start + 6 + tags.length * 12);
  bytes.set([73, 73, 42, 0]);
  bytes.writeUInt32LE(start, 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const shade = Math.floor(x / 64) * 30 + 30;
      bytes[8 + y * width + x] = y < 48 || y > height - 48 || x % 64 < 5 ? 240 : shade;
    }
  }
  bytes.writeUInt16LE(tags.length, start);
  tags.forEach(([id, type, value], i) => {
    const offset = start + 2 + 12 * i;
    bytes.writeUInt16LE(id, offset);
    bytes.writeUInt16LE(type, offset + 2);
    bytes.writeUInt32LE(1, offset + 4);
    bytes.writeUInt32LE(value, offset + 8);
  });
  bytes.writeUInt32LE(bytes.length, bytes.length - 4);
  return bytes;
}

function triangle(missing = false) {
  const data = new Float32Array([0, 0, 0, 1, 0, 0, 0.5, 1, 0]);
  const uri = missing
    ? "parts/triangle.bin"
    : `data:application/octet-stream;base64,${Buffer.from(data.buffer).toString("base64")}`;
  return Buffer.from(
    JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ uri, byteLength: 36 }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: missing ? 3 : 6, type: "VEC3" }],
      meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
    }),
  );
}

export function partialDocuments(dicom: Uint8Array) {
  return {
    emailIncomplete: {
      name: "bulletin.eml",
      mimeType: "message/rfc822",
      buffer: Buffer.from(
        [
          "Subject: Project bulletin",
          "Content-Type: multipart/mixed; boundary=part",
          "",
          "--part",
          "Content-Type: text/plain",
          "",
          "Schedule update",
          "The first section is available.",
          "",
        ].join("\r\n"),
      ),
    },
    ifcEntity: {
      name: "floor.ifc",
      mimeType: "model/ifc",
      buffer: Buffer.from(
        "ISO-10303-21;\nDATA;\n#1=IFCWALL('a',$,'Wall');\n#2=IFCSLAB('b',$,'Slab'",
      ),
    },
    tiffPages: { name: "scale.tif", mimeType: "image/tiff", buffer: partialTiff() },
    gltfGeometry: { name: "shape.gltf", mimeType: "model/gltf+json", buffer: triangle() },
    dicomMetadata: { name: "gray.dcm", mimeType: "application/dicom", buffer: Buffer.from(dicom) },
  };
}

export function failedDocuments(dicom: Uint8Array) {
  return {
    external: { name: "mesh.gltf", mimeType: "model/gltf+json", buffer: triangle(true) },
    pixels: { name: "incomplete.dcm", mimeType: "application/dicom", buffer: Buffer.from(dicom) },
  };
}
