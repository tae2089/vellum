import { expandPolylineBulges } from "./dxf-bulge.js";
import { buildEntityMeta, type DxfEntityMeta } from "./dxf-entity-build.js";
import type { DxfEntity, DxfPoint } from "./dxf-parser.js";
import { type DxfCursor, type EntityFields, nextDxfPair } from "./dxf-scanner.js";

const MAX_MESH_VERTICES = 65_536;
const MAX_POLYFACE_EDGES = 65_536;

interface RawVertexRecord {
  x: number;
  y: number;
  bulge: number;
  flags: number;
  face: [number, number, number, number];
}

function readVertexRecord(cursor: DxfCursor): RawVertexRecord {
  const v: RawVertexRecord = { x: 0, y: 0, bulge: 0, flags: 0, face: [0, 0, 0, 0] };
  while (nextDxfPair(cursor)) {
    if (cursor.code === 0) {
      cursor.hasPeek = true;
      break;
    }
    const num = Number.parseFloat(cursor.value);
    if (!Number.isFinite(num)) continue;
    switch (cursor.code) {
      case 10:
        v.x = num;
        break;
      case 20:
        v.y = num;
        break;
      case 42:
        v.bulge = num;
        break;
      case 70:
        v.flags = Math.trunc(num);
        break;
      case 71:
        v.face[0] = Math.trunc(num);
        break;
      case 72:
        v.face[1] = Math.trunc(num);
        break;
      case 73:
        v.face[2] = Math.trunc(num);
        break;
      case 74:
        v.face[3] = Math.trunc(num);
        break;
    }
  }
  return v;
}

function skipRecordFields(cursor: DxfCursor): void {
  while (nextDxfPair(cursor)) {
    if (cursor.code === 0) {
      cursor.hasPeek = true;
      break;
    }
  }
}

function buildPolygonMeshEntities(
  header: EntityFields,
  vertices: readonly RawVertexRecord[],
  meta: DxfEntityMeta,
  warningsOut?: string[],
): DxfEntity[] {
  const mCount = header.rows;
  const nCount = header.hAlign;
  const expected = mCount * nCount;
  if (mCount < 1 || nCount < 1 || expected > MAX_MESH_VERTICES || vertices.length < expected) {
    warningsOut?.push(
      `Unsupported DXF polygon mesh POLYLINE omitted (${mCount}x${nCount}, ${vertices.length} vertices).`,
    );
    return [];
  }
  const closedM = (header.flags & 1) !== 0;
  const closedN = (header.flags & 32) !== 0;
  const out: DxfEntity[] = [];
  for (let m = 0; m < mCount; m++) {
    const row: DxfPoint[] = [];
    for (let n = 0; n < nCount; n++) {
      const v = vertices[m * nCount + n];
      if (v) row.push({ x: v.x, y: v.y });
    }
    if (row.length >= 2) {
      out.push({ kind: "lwpolyline", points: row, closed: closedN, ...meta });
    }
  }
  for (let n = 0; n < nCount; n++) {
    const col: DxfPoint[] = [];
    for (let m = 0; m < mCount; m++) {
      const v = vertices[m * nCount + n];
      if (v) col.push({ x: v.x, y: v.y });
    }
    if (col.length >= 2) {
      out.push({ kind: "lwpolyline", points: col, closed: closedM, ...meta });
    }
  }
  return out;
}

function appendFaceEdges(
  face: readonly [number, number, number, number],
  coords: readonly DxfPoint[],
  seenEdges: Set<string>,
  meta: DxfEntityMeta,
  out: DxfEntity[],
): boolean {
  const indices: number[] = [];
  for (const raw of face) {
    if (raw !== 0) indices.push(raw);
  }
  if (indices.length < 2) return false;
  let emitted = false;
  for (let i = 0; i < indices.length; i++) {
    const startRaw = indices[i] ?? 0;
    if (startRaw < 0) continue; // Negative DXF face index marks an invisible edge.
    const endRaw = indices[(i + 1) % indices.length] ?? 0;
    const i1 = Math.abs(startRaw);
    const i2 = Math.abs(endRaw);
    const a = coords[i1 - 1];
    const b = coords[i2 - 1];
    if (!a || !b || i1 === i2) continue;
    const edgeKey = i1 < i2 ? `${i1}:${i2}` : `${i2}:${i1}`;
    if (seenEdges.has(edgeKey)) continue;
    if (out.length >= MAX_POLYFACE_EDGES) return emitted;
    seenEdges.add(edgeKey);
    out.push({ kind: "line", x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...meta });
    emitted = true;
  }
  return emitted;
}

function buildPolyfaceMeshEntities(
  vertices: readonly RawVertexRecord[],
  meta: DxfEntityMeta,
  warningsOut?: string[],
): DxfEntity[] {
  const coords: DxfPoint[] = [];
  const faces: [number, number, number, number][] = [];
  for (const v of vertices) {
    const isPolyfaceVertex = (v.flags & 128) !== 0;
    const isMeshCoord = (v.flags & 64) !== 0;
    if (isPolyfaceVertex && !isMeshCoord) {
      // Face record: codes 71..74 hold 1-based vertex indices; (x, y) is a placeholder (#1650).
      faces.push(v.face);
    } else if (coords.length < MAX_MESH_VERTICES) {
      coords.push({ x: v.x, y: v.y });
    }
  }
  const seenEdges = new Set<string>();
  const out: DxfEntity[] = [];
  for (const face of faces) {
    appendFaceEdges(face, coords, seenEdges, meta, out);
    if (out.length >= MAX_POLYFACE_EDGES) {
      warningsOut?.push(`DXF polyface mesh edges capped at ${MAX_POLYFACE_EDGES}.`);
      break;
    }
  }
  if (out.length === 0 && vertices.length > 0) {
    warningsOut?.push(
      `Unsupported DXF polyface mesh POLYLINE omitted (${coords.length} vertices, ${faces.length} faces).`,
    );
  }
  return out;
}

function readPolylineVertices(cursor: DxfCursor, isPolyface: boolean): RawVertexRecord[] {
  const vertices: RawVertexRecord[] = [];
  while (nextDxfPair(cursor)) {
    if (cursor.code !== 0) continue;
    const tag = cursor.value.trim().toUpperCase();
    if (tag === "SEQEND") {
      skipRecordFields(cursor);
      break;
    }
    if (tag === "ENDSEC" || tag === "EOF") {
      cursor.hasPeek = true;
      break;
    }
    if (tag !== "VERTEX") {
      skipRecordFields(cursor);
      continue;
    }
    const rec = readVertexRecord(cursor);
    // Skip spline-fit control frame vertices (flag 16) unless inside a mesh (#1650).
    if (!isPolyface && (rec.flags & 16) !== 0) continue;
    if (vertices.length < MAX_MESH_VERTICES * 2) vertices.push(rec);
  }
  return vertices;
}

/** Reads a legacy DXF `POLYLINE`..`SEQEND` sequence, handling spline-fit frames, polygon meshes, and polyface meshes (#1650). */
export function readPolylineSequence(
  cursor: DxfCursor,
  header: EntityFields,
  warningsOut?: string[],
): DxfEntity[] {
  const isPolyface = (header.flags & 64) !== 0;
  const isPolygonMesh = !isPolyface && (header.flags & 16) !== 0;
  const vertices = readPolylineVertices(cursor, isPolyface);
  const meta = buildEntityMeta(header);
  if (isPolyface) return buildPolyfaceMeshEntities(vertices, meta, warningsOut);
  if (isPolygonMesh) return buildPolygonMeshEntities(header, vertices, meta, warningsOut);
  if (vertices.length < 2) return [];
  const closed = (header.flags & 1) === 1;
  const pts = vertices.map((v) => ({ x: v.x, y: v.y }));
  const bulges = vertices.map((v) => v.bulge);
  return [
    { kind: "lwpolyline", points: expandPolylineBulges(pts, bulges, closed), closed, ...meta },
  ];
}
