import { VellumError } from "../errors.js";
import type { Mesh3d, TriFace, Vec3 } from "./model3d-adapter.js";
import { parseObjPositionIndex } from "./model3d-obj-index.js";
import {
  assert3dLimits,
  MAX_OBJ_FACE_VERTICES,
  type Model3dLimits,
  resolve3dLimits,
  triangulatePolygon3d,
} from "./model3d-transform.js";

export { MAX_OBJ_FACE_VERTICES };

const UTF8_DEC = new TextDecoder("utf-8");
const ASCII_STL_VERTEX_RE = /\bvertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/gi;

function finalizeMesh(vertices: Vec3[], faces: TriFace[]): Mesh3d {
  if (vertices.length === 0) return { vertices, faces, center: [0, 0, 0], radius: 1 };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  const positions = new Float32Array(vertices.length * 3);
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i];
    if (!v) continue;
    const [x, y, z] = v;
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const center: Vec3 = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  let radius = 1e-6;
  for (const [x, y, z] of vertices) {
    radius = Math.max(radius, Math.hypot(x - center[0], y - center[1], z - center[2]));
  }
  return { vertices, faces, center, radius, positions };
}

function estimateUtf8ByteLength(text: string, start = 0, end = text.length): number {
  let bytes = 0;
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 11 || code === 12 || code === 13;
}

function skipWhitespace(line: string, pos: number): number {
  let i = pos;
  while (i < line.length && isAsciiWhitespace(line.charCodeAt(i))) i += 1;
  return i;
}

function readTokenEnd(line: string, pos: number): number {
  let i = pos;
  while (i < line.length && !isAsciiWhitespace(line.charCodeAt(i))) i += 1;
  return i;
}

function parseObjFaceIndices(
  line: string,
  afterCommandPos: number,
  vertexCount: number,
  maxObjFaceVertices: number,
): number[] | undefined {
  const idx: number[] = [];
  let valid = true;
  let tokenCount = 0;
  let pos = skipWhitespace(line, afterCommandPos);
  while (pos < line.length) {
    const end = readTokenEnd(line, pos);
    tokenCount += 1;
    if (tokenCount > maxObjFaceVertices) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `OBJ face vertex count exceeds limit (${maxObjFaceVertices}).`,
      );
    }
    const raw = parseObjPositionIndex(line.slice(pos, end));
    const resolved = raw < 0 ? vertexCount + raw : raw - 1;
    if (resolved >= 0 && resolved < vertexCount) idx.push(resolved);
    else valid = false;
    pos = skipWhitespace(line, end);
  }
  return valid ? idx : undefined;
}

function appendObjFaceFromLine(
  line: string,
  afterCommandPos: number,
  vertices: readonly Vec3[],
  faces: TriFace[],
  limits: Model3dLimits,
): void {
  const idx = parseObjFaceIndices(
    line,
    afterCommandPos,
    vertices.length,
    limits.maxObjFaceVertices,
  );
  if (!idx || idx.length < 3) return;
  assert3dLimits(0, vertices.length, faces.length + (idx.length - 2), limits);
  const polyPts = idx.map((i) => vertices[i] ?? ([0, 0, 0] as Vec3));
  // Use ear-clipping triangulation so concave OBJ polygons preserve holes (#867).
  for (const [ti, tj, tk] of triangulatePolygon3d(polyPts)) {
    const a = idx[ti];
    const b = idx[tj];
    const c = idx[tk];
    if (a !== undefined && b !== undefined && c !== undefined) {
      assert3dLimits(0, vertices.length, faces.length + 1, limits);
      faces.push([a, b, c]);
    }
  }
}

function processObjLine(
  rawLine: string,
  vertices: Vec3[],
  faces: TriFace[],
  limits: Model3dLimits,
): void {
  const start = skipWhitespace(rawLine, 0);
  if (start >= rawLine.length || rawLine.charCodeAt(start) === 35 /* # */) return;
  const cmdEnd = readTokenEnd(rawLine, start);
  const cmdLen = cmdEnd - start;
  if (cmdLen !== 1) return;
  const ch = rawLine.charCodeAt(start);
  if (ch === 118 /* v */) {
    const parts = rawLine.slice(cmdEnd).trim().split(/\s+/);
    if (parts.length < 3) return;
    assert3dLimits(0, vertices.length + 1, faces.length, limits);
    vertices.push([
      Number.parseFloat(parts[0] ?? "0"),
      Number.parseFloat(parts[1] ?? "0"),
      Number.parseFloat(parts[2] ?? "0"),
    ]);
  } else if (ch === 102 /* f */) {
    appendObjFaceFromLine(rawLine, cmdEnd, vertices, faces, limits);
  }
}

function sliceStreamLine(
  text: string,
  pos: number,
): { raw: string; nextPos: number; byteDelta: number } {
  const nl = text.indexOf("\n", pos);
  const rawEnd = nl === -1 ? text.length : nl;
  const hasCr = rawEnd > pos && text.charCodeAt(rawEnd - 1) === 13;
  const lineEnd = hasCr ? rawEnd - 1 : rawEnd;
  const byteDelta = estimateUtf8ByteLength(text, pos, rawEnd) + (nl === -1 ? 0 : 1);
  return {
    raw: text.slice(pos, lineEnd),
    nextPos: nl === -1 ? text.length + 1 : nl + 1,
    byteDelta,
  };
}

function streamLines(
  text: string,
  limits: Model3dLimits,
  onLine: (line: string) => void,
  joinContinuations: boolean,
): void {
  assert3dLimits(text.length, 0, 0, limits);
  let byteTotal = 0;
  let pos = 0;
  let pending = "";
  while (pos <= text.length) {
    const { raw, nextPos, byteDelta } = sliceStreamLine(text, pos);
    // Account for newline byte(s) and multibyte UTF-8 characters incrementally (#1301).
    byteTotal += byteDelta;
    assert3dLimits(byteTotal, 0, 0, limits);
    pos = nextPos;
    if (!joinContinuations) {
      onLine(raw);
      continue;
    }
    const trimmedEnd = raw.trimEnd();
    if (trimmedEnd.endsWith("\\")) {
      pending += `${trimmedEnd.slice(0, -1)} `;
      assert3dLimits(pending.length, 0, 0, limits);
      continue;
    }
    const line = pending ? `${pending}${raw}` : raw;
    pending = "";
    onLine(line);
  }
  if (pending) onLine(pending);
}

/**
 * Parses Wavefront `.obj` vertices and triangulated faces in a streaming line-by-line
 * pass, enforcing byte, vertex, face, and per-face vertex caps during parsing (#744, #1301, #1503).
 */
export function parseObjMesh(text: string, customLimits?: Partial<Model3dLimits>): Mesh3d {
  const limits = resolve3dLimits(customLimits);
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  streamLines(text, limits, (line) => processObjLine(line, vertices, faces, limits), true);
  return finalizeMesh(vertices, faces);
}

/** Reads the ASCII STL vertex records shared by buffered and streaming inputs. */
export function visitAsciiStlVertices(
  line: string,
  visit: (vertex: Vec3) => boolean | undefined,
): boolean {
  ASCII_STL_VERTEX_RE.lastIndex = 0;
  let match = ASCII_STL_VERTEX_RE.exec(line);
  while (match !== null) {
    const vertex: Vec3 = [
      Number.parseFloat(match[1] ?? "0"),
      Number.parseFloat(match[2] ?? "0"),
      Number.parseFloat(match[3] ?? "0"),
    ];
    if (visit(vertex) === false) return false;
    match = ASCII_STL_VERTEX_RE.exec(line);
  }
  return true;
}

function appendAsciiStlLine(
  line: string,
  vertices: Vec3[],
  faces: TriFace[],
  limits: Model3dLimits,
): void {
  visitAsciiStlVertices(line, (vertex) => {
    assert3dLimits(0, vertices.length + 1, faces.length, limits);
    vertices.push(vertex);
    if (vertices.length % 3 === 0) {
      assert3dLimits(0, vertices.length, faces.length + 1, limits);
      const base = vertices.length - 3;
      faces.push([base, base + 1, base + 2]);
    }
    return undefined;
  });
}

function parseAsciiStl(text: string, limits: Model3dLimits): Mesh3d {
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  streamLines(text, limits, (line) => appendAsciiStlLine(line, vertices, faces, limits), false);
  return finalizeMesh(vertices, faces);
}

function parseBinaryStl(bytes: Uint8Array, limits: Model3dLimits): Mesh3d {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triCount = view.getUint32(80, true);
  assert3dLimits(bytes.byteLength, triCount * 3, triCount, limits);
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  for (let i = 0; i < triCount; i++) {
    const off = 84 + i * 50;
    if (off + 50 > bytes.byteLength) break;
    assert3dLimits(0, vertices.length + 3, faces.length + 1, limits);
    const base = vertices.length;
    for (let v = 0; v < 3; v++) {
      const p = off + 12 + v * 12;
      vertices.push([
        view.getFloat32(p, true),
        view.getFloat32(p + 4, true),
        view.getFloat32(p + 8, true),
      ]);
    }
    faces.push([base, base + 1, base + 2]);
  }
  return finalizeMesh(vertices, faces);
}

function looksLikeAsciiStl(bytes: Uint8Array): boolean {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(
    bytes.subarray(0, Math.min(bytes.byteLength, 512)),
  );
  if (!head.trimStart().toLowerCase().startsWith("solid")) return false;
  return /\b(facet|endsolid)\b/i.test(head);
}

/**
 * Parses ASCII or binary `.stl` triangle meshes while enforcing byte, vertex, and
 * face limits during parsing (#744, #1301, #1504).
 */
export function parseStlMesh(
  input: Uint8Array | string,
  customLimits?: Partial<Model3dLimits>,
): Mesh3d {
  const limits = resolve3dLimits(customLimits);
  if (typeof input === "string") return parseAsciiStl(input, limits);
  assert3dLimits(input.byteLength, 0, 0, limits);
  if (input.byteLength >= 84) {
    const isAscii = looksLikeAsciiStl(input);
    const triCount = new DataView(input.buffer, input.byteOffset, input.byteLength).getUint32(
      80,
      true,
    );
    const expected = 84 + triCount * 50;
    if (!isAscii) {
      // Reject spoofed huge triangle counts via limit error before claiming truncation (#1301).
      assert3dLimits(input.byteLength, triCount * 3, triCount, limits);
      if (input.byteLength < expected) {
        throw new VellumError(
          "DOCUMENT_OPEN_FAILED",
          `Corrupted or truncated binary STL file (expected ${expected} bytes, got ${input.byteLength}).`,
        );
      }
      return parseBinaryStl(input, limits);
    }
    if (expected === input.byteLength && triCount > 0) return parseBinaryStl(input, limits);
  }
  return parseAsciiStl(UTF8_DEC.decode(input), limits);
}
