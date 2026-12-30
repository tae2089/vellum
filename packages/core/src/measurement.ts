import { VellumError } from "./errors.js";
import { normalizeMeasurementIds } from "./measurement-identity.js";
import { escapeXmlAttribute } from "./xml-entities.js";

export type MeasurementUnit = "mm" | "cm" | "m" | "in" | "ft" | "px";
export type MeasurementSummaryUnit = MeasurementUnit | `${MeasurementUnit}²`;
export type MeasurementKind = "distance" | "perimeter" | "area";

export interface MeasurementPoint {
  x: number;
  y: number;
}

export interface MeasurementScale {
  pixelsPerUnit: number;
  unit: MeasurementUnit;
}

export interface MeasurementItem {
  id: string;
  pageIndex: number;
  kind: MeasurementKind;
  points: MeasurementPoint[];
  scale: MeasurementScale;
  label?: string;
  color?: string;
}

const DEFAULT_SCALE: MeasurementScale = { pixelsPerUnit: 1, unit: "px" };

function safePpu(scale: MeasurementScale): number {
  return scale.pixelsPerUnit > 0 && Number.isFinite(scale.pixelsPerUnit) ? scale.pixelsPerUnit : 1;
}

export function measureDistance(
  a: MeasurementPoint,
  b: MeasurementPoint,
  scale: MeasurementScale = DEFAULT_SCALE,
): number {
  const px = Math.hypot(b.x - a.x, b.y - a.y);
  return px / safePpu(scale);
}

export function measurePerimeter(
  points: MeasurementPoint[],
  scale: MeasurementScale = DEFAULT_SCALE,
  closed = false,
): number {
  if (points.length < 2) return 0;
  let totalPx = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    if (prev && curr) totalPx += Math.hypot(curr.x - prev.x, curr.y - prev.y);
  }
  if (closed && points.length >= 3) {
    const first = points[0];
    const last = points[points.length - 1];
    if (first && last) totalPx += Math.hypot(first.x - last.x, first.y - last.y);
  }
  return totalPx / safePpu(scale);
}

export function measurePolygonArea(
  points: MeasurementPoint[],
  scale: MeasurementScale = DEFAULT_SCALE,
): number {
  if (points.length < 3) return 0;
  const origin = points[0];
  if (!origin) return 0;
  const ppu = safePpu(scale);
  const scaledOffset = (coordinate: number, base: number): number => {
    const offset = coordinate - base;
    return Number.isFinite(offset) ? offset / ppu : coordinate / ppu - base / ppu;
  };
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const curr = points[i];
    const next = points[(i + 1) % points.length];
    if (curr && next) {
      // Translate to preserve local detail, then form cross products in physical units.
      const x = scaledOffset(curr.x, origin.x);
      const y = scaledOffset(curr.y, origin.y);
      const nextX = scaledOffset(next.x, origin.x);
      const nextY = scaledOffset(next.y, origin.y);
      sum += (x * nextY - nextX * y) / 2;
    }
  }
  if (!Number.isFinite(sum)) {
    throw new VellumError(
      "ANNOTATION_FAILED",
      "Measurement area exceeds the finite numeric range.",
    );
  }
  return Math.abs(sum);
}

/**
 * Computes pixels per unit from a reference segment and its known real length.
 * @throws {VellumError} INVALID_MEASUREMENT_CALIBRATION if the length or scale is
 * not finite and positive, or if the endpoints are invalid or coincident.
 */
export function calibrateScaleFromReference(
  a: MeasurementPoint,
  b: MeasurementPoint,
  knownRealLength: number,
  unit: MeasurementUnit,
): MeasurementScale {
  if (!Number.isFinite(knownRealLength) || knownRealLength <= 0) {
    throw new VellumError(
      "INVALID_MEASUREMENT_CALIBRATION",
      "Known reference length must be a finite positive number.",
    );
  }
  if (!isValidPoint(a) || !isValidPoint(b)) {
    throw new VellumError(
      "INVALID_MEASUREMENT_CALIBRATION",
      "Reference points must have finite coordinates.",
    );
  }
  const pixels = Math.hypot(b.x - a.x, b.y - a.y);
  const pixelsPerUnit = pixels / knownRealLength;
  if (!Number.isFinite(pixelsPerUnit) || pixelsPerUnit <= 0) {
    throw new VellumError(
      "INVALID_MEASUREMENT_CALIBRATION",
      "The reference segment and length must produce a finite positive scale.",
    );
  }
  return { pixelsPerUnit, unit };
}

export function computeMeasurementValue(item: MeasurementItem): number {
  if (item.kind === "distance") {
    const [a, b] = item.points;
    return a && b ? measureDistance(a, b, item.scale) : 0;
  }
  if (item.kind === "perimeter") {
    return measurePerimeter(item.points, item.scale, false);
  }
  return measurePolygonArea(item.points, item.scale);
}

/** Returns the display unit suffix, distinguishing area with a square unit (e.g. `mm²`). */
export function getMeasurementDisplayUnit(
  kind: MeasurementKind,
  unit: MeasurementUnit,
): MeasurementSummaryUnit {
  return kind === "area" ? `${unit}²` : unit;
}

/** Uses two significant digits when default decimal rounding would hide a positive value. */
export function formatMeasurement(item: MeasurementItem, decimals?: number): string {
  const value = computeMeasurementValue(item);
  const unitSuffix = getMeasurementDisplayUnit(item.kind, item.scale.unit);
  const fixed = value.toFixed(decimals ?? 2);
  const text =
    decimals === undefined && value > 0 && Number(fixed) === 0
      ? Number(value.toPrecision(2)).toString()
      : fixed;
  return `${text} ${unitSuffix}`;
}

export function exportMeasurementsJson(items: MeasurementItem[]): string {
  return JSON.stringify({ version: 1, measurements: items }, null, 2);
}

const VALID_MEASUREMENT_KINDS = new Set<MeasurementKind>(["distance", "perimeter", "area"]);
const VALID_MEASUREMENT_UNITS = new Set<MeasurementUnit>(["px", "mm", "cm", "in", "m", "ft"]);

function isValidPoint(value: unknown): value is MeasurementPoint {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as MeasurementPoint).x === "number" &&
    Number.isFinite((value as MeasurementPoint).x) &&
    typeof (value as MeasurementPoint).y === "number" &&
    Number.isFinite((value as MeasurementPoint).y)
  );
}

function isValidScale(value: unknown): value is MeasurementScale {
  if (typeof value !== "object" || value === null) return false;
  const s = value as MeasurementScale;
  return (
    typeof s.pixelsPerUnit === "number" &&
    Number.isFinite(s.pixelsPerUnit) &&
    s.pixelsPerUnit > 0 &&
    VALID_MEASUREMENT_UNITS.has(s.unit)
  );
}

function hasValidPointCount(kind: MeasurementKind, length: number): boolean {
  if (kind === "distance") return length === 2;
  if (kind === "perimeter") return length >= 2;
  return length >= 3;
}

function isValidMeasurementItem(item: unknown): item is MeasurementItem {
  if (typeof item !== "object" || item === null) return false;
  const m = item as MeasurementItem;
  return (
    typeof m.id === "string" &&
    m.id.length > 0 &&
    typeof m.pageIndex === "number" &&
    Number.isInteger(m.pageIndex) &&
    m.pageIndex >= 0 &&
    VALID_MEASUREMENT_KINDS.has(m.kind) &&
    Array.isArray(m.points) &&
    hasValidPointCount(m.kind, m.points.length) &&
    m.points.every(isValidPoint) &&
    isValidScale(m.scale) &&
    (m.label === undefined || typeof m.label === "string") &&
    (m.color === undefined || typeof m.color === "string")
  );
}

export function importMeasurementsJson(json: string): MeasurementItem[] {
  const parsed = JSON.parse(json) as { measurements?: unknown };
  if (!parsed || !Array.isArray(parsed.measurements)) return [];
  return normalizeMeasurementIds(parsed.measurements.filter(isValidMeasurementItem));
}

/** Writes round-trip JavaScript number digits as a plain decimal without display rounding. */
function formatXfdfNumber(value: number, minDecimals = 0): string {
  if (!Number.isFinite(value)) {
    throw new VellumError("ANNOTATION_FAILED", "Measurement XFDF requires finite numbers.");
  }
  const [significand = "0", exponent = "0"] = Math.abs(value).toString().split("e");
  const [whole = "0", fraction = ""] = significand.split(".");
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  const integer = point <= 0 ? "0" : digits.slice(0, point).padEnd(point, "0");
  const decimals = (point <= 0 ? "0".repeat(-point) + digits : digits.slice(point)).padEnd(
    minDecimals,
    "0",
  );
  return `${value < 0 ? "-" : ""}${integer}${decimals ? `.${decimals}` : ""}`;
}

/**
 * Exports measurements with bottom-up PDF coordinates. A numeric height applies to every page.
 * A map supplies heights by zero-based page index and must cover every item being exported.
 */
export function exportMeasurementsXfdf(
  items: MeasurementItem[],
  pageHeights: number | ReadonlyMap<number, number> = 792,
): string {
  const body = items
    .map((item) => {
      const pageHeight =
        typeof pageHeights === "number" ? pageHeights : pageHeights.get(item.pageIndex);
      if (pageHeight === undefined || !Number.isFinite(pageHeight) || pageHeight <= 0) {
        throw new VellumError(
          "ANNOTATION_FAILED",
          `A positive, finite page height is required to export measurements for page index ${item.pageIndex}.`,
          { details: { pageIndex: item.pageIndex } },
        );
      }
      const pts = item.points
        .map((p) => `${formatXfdfNumber(p.x, 2)},${formatXfdfNumber(pageHeight - p.y, 2)}`)
        .join(";");
      const formatted = escapeXmlAttribute(item.label ?? formatMeasurement(item));
      const tag =
        item.kind === "area" ? "polygon" : item.kind === "perimeter" ? "polyline" : "line";
      return [
        `    <${tag} name="${escapeXmlAttribute(item.id)}" page="${item.pageIndex}" subject="measurement:${item.kind}" title="${formatted}">`,
        `      <measure scale="${formatXfdfNumber(item.scale.pixelsPerUnit)}" unit="${item.scale.unit}" value="${formatXfdfNumber(computeMeasurementValue(item), 4)}"/>`,
        `      <vertices>${pts}</vertices>`,
        `    </${tag}>`,
      ].join("\n");
    })
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">',
    "  <annots>",
    body,
    "  </annots>",
    "</xfdf>",
  ].join("\n");
}
