import { layoutFreeText } from "../annotation-text-layout.js";
import type { Annotation } from "../annotation-types.js";
import { zlibDeflateSync } from "../pdf-flate.js";
import { detectPdfEncryptionState, hasPdfByteToken } from "../pdf-object-parser.js";
import { parseAllPdfObjects } from "../pdf-objstm.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { resolveLatestPdfTrailer } from "../pdf-trailer-resolve.js";
import type { PageInfo } from "../types.js";
import { isNonAsciiText } from "./pdfium-annot-appearance.js";
import { displayFrame } from "./pdfium-display-frame.js";
import { rasterizeFreeText } from "./pdfium-flatten-text.js";
import { CJK_FONT_SPECS, detectCharScript, readAcroFormDrFonts } from "./pdfium-form-ap.js";
import type { PdfiumModule } from "./pdfium-types.js";

type FreeText = Annotation & { kind: Extract<Annotation["kind"], { type: "freeText" }> };
type Frame = ReturnType<typeof displayFrame>;

interface Turned {
  mark: FreeText;
  frame: Frame;
  pageWidth: number;
}

/** Objects written after the file, numbered from `next` on. */
class Update {
  readonly objects = new Map<number, Uint8Array>();
  constructor(public next: number) {}
  add(dict: string, stream?: Uint8Array): number {
    const number = this.next++;
    this.set(number, dict, stream);
    return number;
  }
  set(number: number, dict: string, stream?: Uint8Array): void {
    const head = encodeRawLatin1(
      stream ? `${dict.replace(/>>\s*$/, `/Length ${stream.length} >>`)}\nstream\n` : dict,
    );
    const tail = encodeRawLatin1(stream ? "\nendstream" : "");
    const body = new Uint8Array(head.length + (stream?.length ?? 0) + tail.length);
    body.set(head);
    if (stream) body.set(stream, head.length);
    body.set(tail, head.length + (stream?.length ?? 0));
    this.objects.set(number, body);
  }
}

/** The marks on pages shown turned, where a viewer's own appearance would lie on its side. */
function turnedMarks(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: readonly PageInfo[],
  annotations: readonly Annotation[],
): Turned[] {
  const found: Turned[] = [];
  for (const mark of annotations) {
    const info = pages.find((page) => page.pageIndex === mark.pageIndex);
    if (mark.kind.type !== "freeText" || !mark.kind.text.trim() || mark.inReplyTo || !info)
      continue;
    const page = pdfium._FPDF_LoadPage(docHandle, mark.pageIndex);
    if (!page) continue;
    try {
      const frame = displayFrame(pdfium, page, info, mark.rect);
      if (frame.cos > 0.999) continue;
      found.push({ mark: mark as FreeText, frame, pageWidth: info.width });
    } finally {
      pdfium._FPDF_ClosePage(page);
    }
  }
  return found;
}

const escaped = (text: string) => text.replace(/[\\()]/g, "\\$&");
const n = (value: number) => value.toFixed(3);
const turn = ({ cos, sin, cx, cy }: Frame) =>
  `${n(cos)} ${n(sin)} ${n(-sin)} ${n(cos)} ${n(cx)} ${n(cy)} cm`;
/** The box's 1pt outline, as a flattened text box has it, drawn inside the rectangle. */
const outline = (frame: Frame, rgb: string) =>
  `q ${turn(frame)} ${rgb} RG 1 w ${n(0.5 - frame.width / 2)} ${n(0.5 - frame.height / 2)} ${n(frame.width - 1)} ${n(frame.height - 1)} re S Q`;

/** Encodes text as a UTF-16BE hex string for Type0 CID/CMap fonts. */
function encodeUtf16BeHex(text: string): string {
  let hex = "";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return hex;
}

function detectUniformCjkScript(lines: readonly string[]): keyof typeof CJK_FONT_SPECS | null {
  let chosen: keyof typeof CJK_FONT_SPECS | null = null;
  for (const line of lines) {
    for (const ch of line) {
      const script = detectCharScript(ch);
      if (script === "latin") continue;
      if (chosen === null) chosen = script;
      else if (chosen !== script) return null;
    }
  }
  return chosen;
}

/** Resolves a matching `/AcroForm /DR /Font` CID font object for a line's non-ASCII script. */
function resolveDrCjkFont(
  lines: readonly string[],
  objMap: ReadonlyMap<number, string>,
  drFonts: ReadonlyMap<string, number>,
): { resourceName: string; objNum: number; script: keyof typeof CJK_FONT_SPECS } | null {
  const chosenScript = detectUniformCjkScript(lines);
  if (!chosenScript) return null;
  const spec = CJK_FONT_SPECS[chosenScript];
  const byName = drFonts.get(spec.resourceName);
  if (byName !== undefined && objMap.get(byName)?.includes(spec.encoding)) {
    return { resourceName: spec.resourceName, objNum: byName, script: chosenScript };
  }
  for (const objNum of drFonts.values()) {
    const body = objMap.get(objNum);
    if (body && /\/Subtype\s*\/Type0\b/.test(body) && body.includes(spec.encoding)) {
      return { resourceName: spec.resourceName, objNum, script: chosenScript };
    }
  }
  return null;
}

/** The lines as PDF text (vector Latin or `/AcroForm /DR /Font` CJK), or raster fallback. */
function content(
  update: Update,
  font: () => number,
  objMap: ReadonlyMap<number, string>,
  drFonts: ReadonlyMap<string, number>,
  { mark, frame, pageWidth }: Turned,
) {
  const { kind, color } = mark;
  const layout = layoutFreeText(kind.text, mark.rect.width * pageWidth, kind.fontSize);
  const { width, height, cx, cy, cos, sin } = frame;
  const rgb = [color.r, color.g, color.b].map((v) => n(v / 255)).join(" ");
  if (layout.lines.some(isNonAsciiText)) {
    const drCjk = resolveDrCjkFont(layout.lines, objMap, drFonts);
    if (drCjk) {
      const lines = layout.lines.flatMap((line, i) => {
        if (!line.trim()) return [];
        const parts: string[] = [];
        let run = "";
        let runAscii = true;
        const flush = () => {
          if (!run) return;
          parts.push(
            runAscii
              ? `/Helv ${layout.size} Tf (${escaped(run)}) Tj`
              : `${drCjk.resourceName} ${layout.size} Tf <${encodeUtf16BeHex(run)}> Tj`,
          );
          run = "";
        };
        for (const ch of line) {
          const ascii = (ch.codePointAt(0) ?? 0) <= 0x7f;
          if (run && ascii !== runAscii) flush();
          runAscii = ascii;
          run += ch;
        }
        flush();
        return [
          `1 0 0 1 ${n(layout.insetX - width / 2)} ${n(height / 2 - layout.baselines[i])} Tm ${parts.join(" ")}`,
        ];
      });
      const helvRef = drFonts.get("/Helv") ?? font();
      const ops = `q ${turn(frame)} BT ${rgb} rg ${lines.join(" ")} ET Q ${outline(frame, rgb)}`;
      return {
        ops,
        resources: `/Font << /Helv ${helvRef} 0 R ${drCjk.resourceName} ${drCjk.objNum} 0 R >>`,
      };
    }
    const image = rasterizeFreeText(layout, width, height, color);
    const pixels = image.width * image.height;
    const rgbBytes = new Uint8Array(pixels * 3);
    const alpha = new Uint8Array(pixels);
    for (let i = 0; i < pixels; i++) {
      rgbBytes.set(image.rgba.subarray(i * 4, i * 4 + 3), i * 3);
      alpha[i] = image.rgba[i * 4 + 3] ?? 0;
    }
    const size = `/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /BitsPerComponent 8 /Filter /FlateDecode`;
    const mask = update.add(`<< ${size} /ColorSpace /DeviceGray >>`, zlibDeflateSync(alpha));
    const id = update.add(
      `<< ${size} /ColorSpace /DeviceRGB /SMask ${mask} 0 R >>`,
      zlibDeflateSync(rgbBytes),
    );
    const at = [
      cos * width,
      sin * width,
      -sin * height,
      cos * height,
      cx - (cos * width) / 2 + (sin * height) / 2,
      cy - (sin * width) / 2 - (cos * height) / 2,
    ];
    return {
      ops: `q ${at.map(n).join(" ")} cm /Im0 Do Q`,
      resources: `/XObject << /Im0 ${id} 0 R >>`,
    };
  }
  const lines = layout.lines.flatMap((line, i) =>
    line.trim()
      ? [
          `1 0 0 1 ${n(layout.insetX - width / 2)} ${n(height / 2 - layout.baselines[i])} Tm (${escaped(line)}) Tj`,
        ]
      : [],
  );
  const ops = `q ${turn(frame)} BT /Helv ${layout.size} Tf ${rgb} rg ${lines.join(" ")} ET Q ${outline(frame, rgb)}`;
  return { ops, resources: `/Font << /Helv ${font()} 0 R >>` };
}

/** The dictionary of the mark written with this `/NM`, and its object number. */
function findMark(
  objects: ReadonlyArray<{ objectNumber: number; bodyBytes: Uint8Array }>,
  id: string,
) {
  const name = new RegExp(`/NM\\s*\\(${id.replace(/[^\w-]/g, "\\$&")}\\)`);
  // A later revision of an object replaces the earlier one.
  for (let i = objects.length - 1; i >= 0; i--) {
    const object = objects[i];
    if (!object || !hasPdfByteToken(object.bodyBytes, "/FreeText")) continue;
    const dict = decodeRawLatin1(object.bodyBytes).trim();
    if (name.test(dict)) return { number: object.objectNumber, dict };
  }
  return null;
}

/** Appends the objects, their cross-reference table and a trailer to the file. */
function append(bytes: Uint8Array, update: Update): Uint8Array | null {
  const trailer = resolveLatestPdfTrailer(bytes);
  if (trailer?.startXref === undefined || !trailer.rootRef) return null;
  const keep = [
    trailer.infoRef ? `/Info ${trailer.infoRef}` : null,
    trailer.idRaw ? `/ID ${trailer.idRaw}` : null,
  ].filter(Boolean);
  const previous = String(trailer.startXref);
  const root = `/Root ${trailer.rootRef}`;
  const parts: Uint8Array[] = [bytes, encodeRawLatin1("\n")];
  let length = bytes.length + 1;
  const rows: string[] = [];
  for (const [number, body] of [...update.objects].sort(([a], [b]) => a - b)) {
    const chunk = [encodeRawLatin1(`${number} 0 obj\n`), body, encodeRawLatin1("\nendobj\n")];
    rows.push(`${number} 1\n${String(length).padStart(10, "0")} 00000 n \n`);
    for (const piece of chunk) {
      parts.push(piece);
      length += piece.length;
    }
  }
  const dict = `<< /Size ${update.next} ${root} ${keep.join(" ")} /Prev ${previous} >>`;
  parts.push(
    encodeRawLatin1(`xref\n${rows.join("")}trailer\n${dict}\nstartxref\n${length}\n%%EOF\n`),
  );
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * PDFium gives a free text mark no appearance, so readers lay its text out in the page's own
 * axes: on a turned page it lies on its side (#3555). Such marks get an `/AP` here, written as an
 * incremental update so that nothing else in the file changes.
 */
export function withFreeTextAppearances(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: readonly PageInfo[],
  annotations: readonly Annotation[],
  saved: ArrayBuffer,
): ArrayBuffer {
  try {
    const turned = turnedMarks(pdfium, docHandle, pages, annotations);
    const bytes = new Uint8Array(saved);
    // An encrypted file would need its new objects encrypted too.
    if (!turned.length || detectPdfEncryptionState(bytes) !== "unencrypted") return saved;
    const objects = parseAllPdfObjects(bytes);
    const objMap = new Map(objects.map((o) => [o.objectNumber, decodeRawLatin1(o.bodyBytes)]));
    const rootNum = Number.parseInt(
      /^(\d+)\s+\d+\s+R\b/.exec(resolveLatestPdfTrailer(bytes)?.rootRef ?? "")?.[1] ?? "0",
      10,
    );
    const drFonts = rootNum > 0 ? readAcroFormDrFonts(rootNum, objMap) : new Map<string, number>();
    const update = new Update(1 + objects.reduce((max, o) => Math.max(max, o.objectNumber), 0));
    let helvetica = 0;
    const font = () => {
      helvetica ||=
        drFonts.get("/Helv") ??
        update.add(
          "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        );
      return helvetica;
    };
    for (const item of turned) {
      const found = findMark(objects, item.mark.id);
      const rect = found && /\/Rect\s*\[([^\]]*)\]/.exec(found.dict)?.[1];
      if (!found || !rect || /\/AP\b/.test(found.dict)) continue;
      const { ops, resources } = content(update, font, objMap, drFonts, item);
      const form = update.add(
        `<< /Type /XObject /Subtype /Form /BBox [${rect.trim()}] /Resources << ${resources} >> >>`,
        encodeRawLatin1(ops),
      );
      update.set(found.number, found.dict.replace(/>>\s*$/, `/AP << /N ${form} 0 R >> >>`));
    }
    const out = update.objects.size ? append(bytes, update) : null;
    return out ? (out.buffer as ArrayBuffer) : saved;
  } catch {
    // The file is saved as PDFium wrote it.
    return saved;
  }
}
