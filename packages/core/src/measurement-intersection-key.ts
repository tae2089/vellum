import type { MeasurementSegment } from "./measurement-snap.js";

const significandBits = 52n;
const floatBits = new DataView(new ArrayBuffer(8));

function decompose(value: number): { significand: bigint; exponent: number } {
  if (Number.isSafeInteger(value)) return { significand: BigInt(value), exponent: 0 };
  floatBits.setFloat64(0, value);
  const bits = floatBits.getBigUint64(0);
  const rawExponent = Number((bits >> significandBits) & 0x7ffn);
  const implicitBit = 1n << significandBits;
  const fraction = bits & (implicitBit - 1n);
  const significand = rawExponent === 0 ? fraction : implicitBit | fraction;
  const exponent = rawExponent === 0 ? -1074 : rawExponent - 1075;
  return { significand: bits >> 63n ? -significand : significand, exponent };
}

function cross(ax: bigint, ay: bigint, bx: bigint, by: bigint): bigint {
  return ax * by - ay * bx;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const remainder = x % y;
    x = y;
    y = remainder;
  }
  return x;
}

/** Identifies an exact crossing of finite binary64 inputs before interpolation rounds it. */
export function exactIntersectionKey(
  first: MeasurementSegment,
  second: MeasurementSegment,
): string | null {
  const coordinates = [
    first.a.x,
    first.a.y,
    first.b.x,
    first.b.y,
    second.a.x,
    second.a.y,
    second.b.x,
    second.b.y,
  ];
  if (!coordinates.every(Number.isFinite)) return null;
  const components = coordinates.map(decompose);
  const exponent = Math.min(...components.map((item) => item.exponent));
  const [ax, ay, bx, by, cx, cy, dx, dy] = components.map(
    ({ significand, exponent: shift }) => significand << BigInt(shift - exponent),
  );

  const ux = bx - ax;
  const uy = by - ay;
  const vx = dx - cx;
  const vy = dy - cy;
  let denominator = cross(ux, uy, vx, vy);
  if (denominator === 0n) return null;
  const parameter = cross(cx - ax, cy - ay, vx, vy);
  let x = ax * denominator + parameter * ux;
  let y = ay * denominator + parameter * uy;
  if (exponent < 0) denominator <<= BigInt(-exponent);
  else {
    x <<= BigInt(exponent);
    y <<= BigInt(exponent);
  }

  // Reduce (x, y, denominator) together so every pair at the same point has
  // the same identity, irrespective of line direction or coordinate scale.
  const common = gcd(gcd(x, y), denominator);
  const divisor = denominator < 0n ? -common : common;
  return `${x / divisor}:${y / divisor}:${denominator / divisor}`;
}
