import {
  attachmentReference,
  attachmentValue,
  findPdfEntry,
  type PdfObjectMap,
  pdfDictionaryEntries,
} from "./pdf-attachment-values.js";
import type { PdfColorWork } from "./pdf-color-work.js";
import { skipPdfValue } from "./pdf-dict-strip.js";
import { numericOperands } from "./pdf-drawing-operators.js";
import { drawingResourceDictionary } from "./pdf-drawing-resources.js";
import { cmykToGrayVal, rgbToGrayVal } from "./pdf-flatten-bg.js";
import { pdfNameBytes } from "./pdf-name-entries.js";

export interface GraySpace {
  channels: number;
  gray: (a: number, b: number, c: number, d: number) => number;
  initial?: number;
}

const clamp = (x: number) => Math.max(0, Math.min(1, x));
export const deviceGray: GraySpace = { channels: 1, gray: clamp };
export const deviceRgb: GraySpace = { channels: 3, gray: rgbToGrayVal };
export const deviceCmyk: GraySpace = { channels: 4, gray: cmykToGrayVal };

function device(name: string) {
  if (name === "/DeviceGray") return deviceGray;
  if (name === "/DeviceRGB") return deviceRgb;
  if (name === "/DeviceCMYK") return deviceCmyk;
}

function resolve(value: string | undefined, objects: PdfObjectMap, work: PdfColorWork) {
  const obj = attachmentReference(value, objects);
  if (obj) work.spend("resourceBytes", obj.bodyBytes.length);
  return attachmentValue(value, objects);
}

function entries(value: string, count: number) {
  if (!value.startsWith("[") || !value.endsWith("]")) return;
  const args: string[] = [];
  let pos = 1;
  while (pos < value.length - 1) {
    if (/\s/.test(value[pos])) {
      pos++;
      continue;
    }
    const end = skipPdfValue(value, pos);
    if (end <= pos || args.length >= count) return;
    args.push(value.slice(pos, end));
    pos = end;
  }
  if (args.length === count) return args;
}

function vector(value: string, count: number) {
  const parts = entries(value, count);
  return parts && numericOperands(parts, count);
}

// ISO 32000-1 §8.6.6.4 and §7.10.3. Evaluate the alternate space's
// exponential interpolation at each tint. Never execute
// custom functions or treat an arbitrary single-channel space as gray.
export function graySpace(
  value: string,
  objects: PdfObjectMap,
  work: PdfColorWork,
): GraySpace | undefined {
  const def = resolve(value, objects, work);
  if (def.startsWith("/")) return device(pdfNameBytes(def));
  const parts = entries(def, 4);
  if (parts?.[0] !== "/Separation" || !parts[1].startsWith("/")) return;
  const colorant = pdfNameBytes(parts[1]);
  if (colorant === "/None") return;
  if (colorant === "/All") return { channels: 1, gray: (x) => 1 - clamp(x), initial: 0 };
  const base = device(resolve(parts[2], objects, work));
  if (!base) return;
  const func = resolve(parts[3], objects, work);
  const field = (key: string) => resolve(findPdfEntry(func, key)?.value, objects, work);
  if (field("FunctionType") !== "2") return;
  const domain = vector(field("Domain"), 2);
  const exponent = Number(field("N"));
  const n = base.channels;
  const c0 = vector(field("C0") || "[0]", n);
  const c1 = vector(field("C1") || "[1]", n);
  const range = field("Range");
  const limits = range ? vector(range, n * 2) : undefined;
  if (
    !c0 ||
    !c1 ||
    !domain ||
    domain[0] !== 0 ||
    domain[1] !== 1 ||
    !Number.isFinite(exponent) ||
    exponent <= 0 ||
    (range && !limits)
  )
    return;
  const gray = (t: number) => {
    const f = clamp(t) ** exponent;
    const channel = (i: number) => {
      if (i >= n) return 0;
      const v = c0[i] * (1 - f) + c1[i] * f;
      return clamp(limits ? Math.max(limits[2 * i], Math.min(limits[2 * i + 1], v)) : v);
    };
    return base.gray(channel(0), channel(1), channel(2), channel(3));
  };
  return { channels: 1, gray, initial: gray(1) };
}

export function grayResources(owner: string, objects: PdfObjectMap, work: PdfColorWork) {
  let names: Map<string, string> | undefined;
  const cache = new Map<string, GraySpace | undefined>();
  return (name: string) => {
    const key = pdfNameBytes(name);
    const direct = device(key);
    if (direct) return direct;
    if (!names) {
      const resources = drawingResourceDictionary(owner, objects, work, "ColorSpace");
      names = new Map();
      for (const { name, value } of pdfDictionaryEntries(resources)) {
        work.spend("steps");
        names.set(`/${pdfNameBytes(name)}`, value);
      }
    }
    const value = names.get(key);
    if (!value) return;
    if (!cache.has(key)) cache.set(key, graySpace(value, objects, work));
    return cache.get(key);
  };
}
