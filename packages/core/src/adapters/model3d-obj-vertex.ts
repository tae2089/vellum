import type { Vec3 } from "./model3d-adapter.js";

const DECIMAL_COORDINATE = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

function isObjWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 11 || code === 12 || code === 13;
}

export function skipObjWhitespace(line: string, pos: number): number {
  let i = pos;
  while (i < line.length && isObjWhitespace(line.charCodeAt(i))) i += 1;
  return i;
}

export function readObjTokenEnd(line: string, pos: number): number {
  let i = pos;
  while (i < line.length && !isObjWhitespace(line.charCodeAt(i))) i += 1;
  return i;
}

/** Reads the three required positions. Optional vertex attributes follow them. */
export function parseObjVertexCoordinates(line: string, afterCommand: number): Vec3 | undefined {
  const coordinates: [number, number, number] = [0, 0, 0];
  let start = skipObjWhitespace(line, afterCommand);
  for (let axis = 0; axis < coordinates.length; axis++) {
    const end = readObjTokenEnd(line, start);
    if (start === end) return undefined;
    const token = line.slice(start, end);
    if (DECIMAL_COORDINATE.exec(token)?.[0] !== token) return undefined;
    const value = Number(token);
    // Mesh position buffers and the Rust parser use Float32.
    if (!Number.isFinite(Math.fround(value))) return undefined;
    coordinates[axis] = value;
    start = skipObjWhitespace(line, end);
  }
  return coordinates;
}
