import { VellumError } from "./errors.js";
import { PdfDataBudget } from "./pdf-data-limits.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

const MAX_CID = 0xffff;
const MAX_RANGES = 65_536;
const MAX_ENTRIES = 1_048_576;
const MAX_CMAP_BYTES = 16 * 1024 * 1024;

function exceeded(kind: string, limit: number): never {
  throw new VellumError("PDF_FONT_MAPPING_LIMIT_EXCEEDED", "PDF font mapping limit exceeded.", {
    details: { kind, limit },
  });
}

/** Identity-H uses two-byte character codes (ISO 32000-1, Table 118). */
function cid(hex: string | undefined): number {
  if (!hex || hex.length > 4 || !/^[0-9a-fA-F]+$/.test(hex)) exceeded("cid", MAX_CID);
  return Number.parseInt(hex, 16);
}

// Only a single Unicode scalar can select one glyph in the fallback TrueType cmap.
function unicode(hex: string): number | undefined {
  if (hex.length <= 4) return Number.parseInt(hex, 16);
  if (hex.length !== 8) return;
  const high = Number.parseInt(hex.slice(0, 4), 16);
  const low = Number.parseInt(hex.slice(4), 16);
  if (high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) {
    return 0x10000 + (high - 0xd800) * 1024 + low - 0xdc00;
  }
}

function* tokens(text: string): Generator<string, undefined> {
  // Read the actual rows rather than trusting block counts. Ignore comments
  // and preserve array boundaries so destination strings never become CIDs.
  const pattern = /%[^\r\n]*|<[\da-fA-F\s]+>|\[|\]|\b(?:begin|end)bf(?:char|range)\b/g;
  for (const [token] of text.matchAll(pattern)) {
    if (token[0] === "%") continue;
    if (token[0] === "<") {
      const hex = token.slice(1, -1).replace(/\s/g, "");
      if (hex) yield hex.length % 2 ? `${hex}0` : hex;
    } else yield token;
  }
}

/** One budget per embedding operation, including all fallback fonts in PDF/A output. */
export class PdfFontMappings {
  private ranges = 0;
  private entries = 0;
  private readonly bytes = new PdfDataBudget("font-map-bytes", 64 * 1024 * 1024);

  constructor(
    private readonly dictionaries: ReadonlyMap<number, string>,
    private readonly streams: ReadonlyMap<number, Uint8Array>,
  ) {}

  read(font: string): Map<number, number> | null {
    const ref = /\/ToUnicode\s+(\d+)\s+\d+\s+R\b/.exec(stripPdfComments(font))?.[1];
    if (!ref) return null;
    const id = Number.parseInt(ref, 10);
    const raw = this.streams.get(id);
    if (!raw) return null;
    const dict = stripPdfComments(this.dictionaries.get(id) ?? "");
    const flate = /\/Filter\s*(?:\[\s*)?\/FlateDecode\b/.test(dict);
    let bytes: Uint8Array | null;
    try {
      bytes = this.bytes.decode(raw, flate, MAX_CMAP_BYTES);
    } catch (error) {
      if (error instanceof VellumError && error.code === "PDF_DATA_LIMIT_EXCEEDED") {
        exceeded("bytes", Number(error.details?.limit));
      }
      throw error;
    }
    if (!bytes) return null;
    const out = new Map<number, number>();
    const input = tokens(decodeRawLatin1(bytes));
    for (const keyword of input) {
      if (keyword === "beginbfchar") this.readBlock(input, out, false);
      if (keyword === "beginbfrange") this.readBlock(input, out, true);
    }
    return out.size ? out : null;
  }

  private readBlock(
    input: Generator<string, undefined>,
    out: Map<number, number>,
    range: boolean,
  ): void {
    while (true) {
      const source = input.next().value;
      if (!source || source.startsWith("end")) return;
      const first = cid(source);
      const last = range ? cid(input.next().value) : first;
      if (range && ++this.ranges > MAX_RANGES) exceeded("ranges", MAX_RANGES);
      this.reserve(Math.max(0, last - first + 1));
      const target = input.next().value;
      if (!target || target.startsWith("end")) return;
      if (target === "[") readArray(input, out, first, last);
      else assign(out, first, last, target);
    }
  }

  private reserve(count: number): void {
    // Charge entries before expansion, including repeated and overlapping ranges.
    this.entries += count;
    if (this.entries > MAX_ENTRIES) exceeded("entries", MAX_ENTRIES);
  }
}

function readArray(
  input: Generator<string, undefined>,
  out: Map<number, number>,
  first: number,
  last: number,
): void {
  let code = first;
  while (true) {
    const target = input.next().value;
    if (!target || target === "]") return;
    if (code <= last) assign(out, code, code, target);
    code++;
  }
}

function assign(out: Map<number, number>, first: number, last: number, target: string) {
  const start = unicode(target);
  if (start === undefined) return;
  for (let code = first; code <= last; code++) {
    const point = start + (code - first);
    if (point > 0x10ffff) break;
    if (point < 0xd800 || point > 0xdfff) out.set(code, point);
  }
}
