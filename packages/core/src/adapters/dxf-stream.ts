import type { RandomAccessSource } from "../random-access-source.js";
import { createDxfTextDecoder } from "./dxf-encoding.js";
import { type ParsedDxfDocument, parseDxfDocument } from "./dxf-parser.js";
import { streamTextLines } from "./text-line-stream.js";

const MAX_RETAINED_ENTITIES = 100_000;
const MAX_RETAINED_CHARS = 24 * 1024 * 1024;
const SKIP_SECTIONS = new Set(["THUMBNAILIMAGE", "OBJECTS", "CLASSES", "ACDSDATA"]);

/**
 * Streams a 1 GB+ ASCII DXF drawing in `4 MiB` chunks, keeping `HEADER` / `TABLES` and capping
 * `ENTITIES` at safe LOD budgets while skipping non-geometry blobs (#3974, #3993).
 */
interface DxfStreamState {
  out: string[];
  charCount: number;
  pendingCode: string | null;
  section: string;
  expectSectionName: boolean;
  entityCount: number;
  truncated: boolean;
}

function pushDxfPair(s: DxfStreamState, code: string, val: string): void {
  const lineLen = code.length + val.length + 2;
  if (s.charCount + lineLen > MAX_RETAINED_CHARS) {
    s.truncated = true;
    return;
  }
  s.out.push(code, val);
  s.charCount += lineLen;
}

function processDxfEntityPair(s: DxfStreamState, code: string, val: string): void {
  if (code === "0") {
    if (s.entityCount >= MAX_RETAINED_ENTITIES) {
      s.truncated = true;
      return;
    }
    s.entityCount++;
  }
  if (s.entityCount <= MAX_RETAINED_ENTITIES && !s.truncated) pushDxfPair(s, code, val);
}

function processDxfPair(s: DxfStreamState, code: string, val: string): void {
  if (code === "0" && val === "SECTION") {
    s.expectSectionName = true;
    s.section = "";
    pushDxfPair(s, code, val);
    return;
  }
  if (s.expectSectionName && code === "2") {
    s.expectSectionName = false;
    s.section = val.toUpperCase();
    if (!SKIP_SECTIONS.has(s.section)) pushDxfPair(s, code, val);
    return;
  }
  if (code === "0" && val === "ENDSEC") {
    if (!SKIP_SECTIONS.has(s.section)) pushDxfPair(s, code, val);
    s.section = "";
    return;
  }
  if (SKIP_SECTIONS.has(s.section)) return;
  if (s.section === "ENTITIES") {
    processDxfEntityPair(s, code, val);
    return;
  }
  pushDxfPair(s, code, val);
}

/**
 * Streams a 1 GB+ ASCII DXF drawing in `4 MiB` chunks, keeping `HEADER` / `TABLES` and capping
 * `ENTITIES` at safe LOD budgets while skipping non-geometry blobs (#3974, #3993).
 */
export async function streamDxfDocument(source: RandomAccessSource): Promise<ParsedDxfDocument> {
  const s: DxfStreamState = {
    out: [],
    charCount: 0,
    pendingCode: null,
    section: "",
    expectSectionName: false,
    entityCount: 0,
    truncated: false,
  };
  const warnings: string[] = [];
  await streamTextLines(
    source,
    (raw) => {
      if (s.pendingCode === null) {
        s.pendingCode = raw.trim();
        return undefined;
      }
      const code = Number.parseInt(s.pendingCode, 10);
      s.pendingCode = null;
      if (Number.isFinite(code)) processDxfPair(s, String(code), raw);
      return undefined;
    },
    {
      createDecoder(firstChunk) {
        const detected = createDxfTextDecoder(firstChunk, source.size);
        warnings.push(...detected.warnings);
        return detected.decoder;
      },
    },
  );
  if (s.section) s.out.push("0", "ENDSEC");
  s.out.push("0", "EOF");
  const doc = parseDxfDocument(s.out.join("\n"));
  doc.warnings = [...warnings, ...doc.warnings];
  if (s.truncated) doc.warnings.push("DXF entities truncated to fit streaming memory budget.");
  return doc;
}
