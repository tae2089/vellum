import { VellumError } from "../errors.js";
import {
  DEFAULT_OOXML_WASM_THRESHOLD_BYTES,
  isOfficeWasmPathAllowed,
  parseDocxStreamWithWasm,
  runOoxmlWithWasmFallback,
  type WasmDocxStreamBlock,
} from "../worker/office-wasm-bridge.js";
import type {
  DocxAlign,
  DocxBlock,
  DocxImageBlock,
  DocxParagraph,
  DocxRelationship,
  DocxTable,
  DocxTableCell,
} from "./docx/docx-types.js";
import { DEFAULT_RUN_STYLE } from "./docx/docx-types.js";
import { hasUnsupportedDocxWasmFeatures } from "./office-wasm-parity.js";

export {
  hasRichDocxTableContent,
  hasUnsupportedDocxWasmFeatures,
} from "./office-wasm-parity.js";

function mapDocxAlign(raw: string): DocxAlign {
  if (raw === "center" || raw === "right" || raw === "justify") return raw;
  return "left";
}

function mapWasmDocxRun(
  r: Extract<WasmDocxStreamBlock, { kind: "paragraph" }>["runs"][number],
  rels?: ReadonlyMap<string, DocxRelationship>,
) {
  const href = r.hyperlinkId ? rels?.get(r.hyperlinkId)?.target : undefined;
  return {
    text: r.text,
    ...(href ? { hyperlink: href } : {}),
    style: {
      ...DEFAULT_RUN_STYLE,
      bold: r.style.bold,
      italic: r.style.italic,
      underline: r.style.underline,
      strike: r.style.strike,
      ...(r.style.fontSize !== undefined ? { fontSize: r.style.fontSize } : {}),
      ...(r.style.color ? { color: r.style.color } : {}),
    },
  };
}

function resolveWasmImageSize(size: [number, number] | undefined): [number, number] {
  const w = size && Number.isFinite(size[0]) && size[0] > 0 ? size[0] : 360;
  const h = size && Number.isFinite(size[1]) && size[1] > 0 ? size[1] : 220;
  return [w, h];
}

function mapWasmDocxParagraph(
  block: Extract<WasmDocxStreamBlock, { kind: "paragraph" }>,
  rels?: ReadonlyMap<string, DocxRelationship>,
): DocxBlock[] {
  const out: DocxBlock[] = [];
  if (block.runs.length > 0 || block.imageRefs.length === 0) {
    const para: DocxParagraph = {
      kind: "paragraph",
      runs: block.runs.map((r) => mapWasmDocxRun(r, rels)),
      headingLevel: block.headingLevel,
      align: mapDocxAlign(block.align),
      indentLeft: block.indentLeft ?? 0,
      ...(block.firstLineIndent ? { firstLineIndent: block.firstLineIndent } : {}),
      spaceBefore: block.spaceBefore ?? 0,
      spaceAfter: block.spaceAfter ?? 6,
      defaultFontSize: 11,
    };
    out.push(para);
  }
  for (let i = 0; i < block.imageRefs.length; i++) {
    const rid = block.imageRefs[i];
    const target = rid ? rels?.get(rid)?.target : undefined;
    if (!target) continue;
    const mediaPath = target.startsWith("word/") ? target : `word/${target.replace(/^\/+/, "")}`;
    const [widthPt, heightPt] = resolveWasmImageSize(block.imageSizes?.[i]);
    const img: DocxImageBlock = { kind: "image", mediaPath, widthPt, heightPt };
    out.push(img);
  }
  return out;
}

function mapWasmDocxBlock(
  block: WasmDocxStreamBlock,
  rels?: ReadonlyMap<string, DocxRelationship>,
): DocxBlock[] {
  if (block.kind === "pageBreak") return [{ kind: "pageBreak" }];
  if (block.kind === "paragraph") return mapWasmDocxParagraph(block, rels);
  const rows: DocxTableCell[][] = block.rows.map((row) =>
    row.map((text) => ({
      paragraphs: [
        {
          kind: "paragraph" as const,
          runs: [{ text, style: { ...DEFAULT_RUN_STYLE } }],
          headingLevel: null,
          align: "left" as const,
          indentLeft: 0,
          spaceBefore: 0,
          spaceAfter: 6,
          defaultFontSize: 11,
        },
      ],
      colSpan: 1,
    })),
  );
  const table: DocxTable = {
    kind: "table",
    colWidths: [],
    rows,
  };
  return [table];
}

/**
 * Routes large DOCX `word/document.xml` bodies (including hyperlinks, drawings, `m:oMath`,
 * `w:ins`/`w:del`, and page breaks) through `vellum_core.wasm` when loaded.
 * Returns `null` when legacy VML or footnote/endnote refs require the full TS parser.
 */
export function tryParseDocxStreamWithWasm(
  title: string,
  bodyXml: string,
  rels?: ReadonlyMap<string, DocxRelationship>,
  hasStyles = false,
): DocxBlock[] | null {
  if (!isOfficeWasmPathAllowed() || bodyXml.length < DEFAULT_OOXML_WASM_THRESHOLD_BYTES) {
    return null;
  }
  if (hasUnsupportedDocxWasmFeatures(bodyXml, hasStyles)) {
    return null;
  }
  const routed = runOoxmlWithWasmFallback(
    bodyXml,
    (mod) => parseDocxStreamWithWasm(title, bodyXml, mod),
    () => null,
  );
  if (routed.source !== "wasm" || !routed.data) return null;
  if (routed.data.truncated) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "DOCX blocks exceed 50000.");
  }
  return routed.data.blocks.flatMap((b) => mapWasmDocxBlock(b, rels));
}
