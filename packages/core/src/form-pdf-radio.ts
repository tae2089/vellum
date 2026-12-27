import { VellumError } from "./errors.js";
import type { FormFieldDraft } from "./form-builder.js";
import { normalizedRectToPdfRect, resolvePageGeometry } from "./form-pdf-geometry.js";
import { xrefReference } from "./pdf-classic-xref.js";
import { encodePdfUnicodeString } from "./pdf-dict-strip.js";

const UTF8_ENC = new TextEncoder();
const UTF8_DEC = new TextDecoder("utf-8", { fatal: false });

/** Encodes a raw value into a lossless PDF 1.7 §7.3.5 Name token using `#XX` UTF-8 hex escapes (#1519). */
export function encodePdfNameToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "Choice";
  const bytes = UTF8_ENC.encode(trimmed);
  let out = "";
  for (const b of bytes) {
    const isSafeAscii =
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      (b >= 0x30 && b <= 0x39) ||
      b === 0x5f ||
      b === 0x2e ||
      b === 0x2d;
    out += isSafeAscii
      ? String.fromCharCode(b)
      : `#${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out || "Choice";
}

const PDF_DOC_HIGH_TO_BYTE = new Map<number, number>([
  [0x2022, 0x80],
  [0x2020, 0x81],
  [0x2021, 0x82],
  [0x2026, 0x83],
  [0x2014, 0x84],
  [0x2013, 0x85],
  [0x0192, 0x86],
  [0x2044, 0x87],
  [0x2039, 0x88],
  [0x203a, 0x89],
  [0x2212, 0x8a],
  [0x2030, 0x8b],
  [0x201e, 0x8c],
  [0x201c, 0x8d],
  [0x201d, 0x8e],
  [0x2018, 0x8f],
  [0x2019, 0x90],
  [0x201a, 0x91],
  [0x2122, 0x92],
  [0xfb01, 0x93],
  [0xfb02, 0x94],
  [0x0141, 0x95],
  [0x0152, 0x96],
  [0x0160, 0x97],
  [0x0178, 0x98],
  [0x017d, 0x99],
  [0x0131, 0x9a],
  [0x0142, 0x9b],
  [0x0153, 0x9c],
  [0x0161, 0x9d],
  [0x017e, 0x9e],
  [0x20ac, 0xa0],
]);
const UTF8_STRICT_DEC = new TextDecoder("utf-8", { fatal: true });

/**
 * Recovers UTF-8 text from a PDF Name that PDFium returned via PDFDocEncoding (#1519).
 * Leaves ASCII and non-UTF-8 strings unchanged.
 */
export function decodePdfDocUtf8(raw: string): string {
  if (!raw) return raw;
  let hasHigh = false;
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) > 0x7f) {
      hasHigh = true;
      break;
    }
  }
  if (!hasHigh) return raw;
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0xff && (code < 0x80 || code > 0xa0)) {
      bytes[i] = code;
    } else {
      const mapped = PDF_DOC_HIGH_TO_BYTE.get(code);
      if (mapped === undefined) return raw;
      bytes[i] = mapped;
    }
  }
  try {
    return UTF8_STRICT_DEC.decode(bytes);
  } catch {
    return raw;
  }
}

/** Decodes `#XX` hex escapes in a PDF Name token back to UTF-8 (#1519). */
export function decodePdfNameToken(token: string): string {
  const raw = token.startsWith("/") ? token.slice(1) : token;
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "#" && i + 2 < raw.length) {
      const hex = raw.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    bytes.push(raw.charCodeAt(i) & 0xff);
  }
  return UTF8_DEC.decode(new Uint8Array(bytes));
}

function isRadioChecked(draft: FormFieldDraft, rawExport: string): boolean {
  if (draft.defaultValue === undefined || draft.defaultValue === "") return false;
  if (draft.defaultValue === rawExport) return true;
  const norm = draft.defaultValue.trim().toLowerCase();
  return norm === "yes" || norm === "true" || norm === "1" || norm === "on";
}

const RADIO_GROUP_BASE_FLAGS = 49152; // NoToggleToOff (16384) | Radio (32768)

/**
 * Computes parent `/Ff` flags for a radio group (#1628).
 * Policy for mismatched member flags: conservative OR-merge — if any member sets
 * `readOnly` (bit 1) or `required` (bit 2), the parent field preserves that constraint
 * so security/validation flags are never silently dropped.
 */
export function computeRadioGroupFlags(members: readonly FormFieldDraft[]): number {
  let flags = RADIO_GROUP_BASE_FLAGS;
  if (members.some((member) => Boolean(member.readOnly))) flags |= 1;
  if (members.some((member) => Boolean(member.required))) flags |= 2;
  return flags;
}

/** Appends a grouped radio button parent field and its distinct-export-value widget kids (#931, #1519, #1628, #1629). */
export function appendRadioGroup(
  groupName: string,
  members: readonly FormFieldDraft[],
  pageObjNums: readonly number[],
  pageSizes: readonly { width: number; height: number }[],
  objMap: ReadonlyMap<number, string>,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
  buildAp: (
    width: number,
    height: number,
    isRadio: boolean,
    alloc: () => number,
    push: (n: number, b: string) => void,
  ) => { onObj: number; offObj: number },
  annotsByPage: Map<number, string[]>,
  generations: ReadonlyMap<number, number>,
): string {
  const parentObjNum = allocObjNum();
  const kidRefs: string[] = [];
  const optValues: string[] = [];
  let hasNonAsciiOpt = false;
  let selectedExport = "Off";
  const groupFlags = computeRadioGroupFlags(members);
  members.forEach((draft, idx) => {
    const pageObjNum = pageObjNums[draft.pageIndex];
    if (pageObjNum === undefined || !objMap.has(pageObjNum)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot locate page ${draft.pageIndex + 1} to add radio button.`,
      );
    }
    const rawExport = draft.exportValue ?? draft.options?.[0] ?? `Option${idx + 1}`;
    const exportName = encodePdfNameToken(rawExport);
    if (/[^\x20-\x7e]/.test(rawExport)) hasNonAsciiOpt = true;
    optValues.push(encodePdfUnicodeString(rawExport));
    // Normalize multiple default-checked members so at most the first matches parent /V (#1629).
    const isSelected = isRadioChecked(draft, rawExport) && selectedExport === "Off";
    if (isSelected) selectedExport = exportName;
    const geom = resolvePageGeometry(
      pageObjNum,
      objMap,
      pageSizes[draft.pageIndex] ?? { width: 612, height: 792 },
    );
    const [x1, y1, x2, y2] = normalizedRectToPdfRect(draft.rect, geom);
    const { onObj, offObj } = buildAp(x2 - x1, y2 - y1, true, allocObjNum, pushObj);
    const state = isSelected ? `/${exportName}` : "/Off";
    const kidObjNum = allocObjNum();
    pushObj(
      kidObjNum,
      `<< /Type /Annot /Subtype /Widget /Parent ${parentObjNum} 0 R /Rect [${x1} ${y1} ${x2} ${y2}] /P ${xrefReference(pageObjNum, generations)} /F 4 /AS ${state} /AP << /N << /${exportName} ${onObj} 0 R /Off ${offObj} 0 R >> >> >>`,
    );
    const ref = `${kidObjNum} 0 R`;
    kidRefs.push(ref);
    const list = annotsByPage.get(pageObjNum) ?? [];
    list.push(ref);
    annotsByPage.set(pageObjNum, list);
  });
  const optEntry = hasNonAsciiOpt ? ` /Opt [${optValues.join(" ")}]` : "";
  pushObj(
    parentObjNum,
    `<< /FT /Btn /Ff ${groupFlags} /T ${encodePdfUnicodeString(groupName)} /V /${selectedExport}${optEntry} /Kids [${kidRefs.join(" ")}] >>`,
  );
  return `${parentObjNum} 0 R`;
}
