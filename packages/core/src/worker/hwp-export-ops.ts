import { VellumError } from "../errors.js";

export type HwpExportFormat = "hwp" | "hwpx" | "hml";

export interface HwpExportOptions {
  format: HwpExportFormat;
  password?: string;
  includeReport?: boolean;
}

export interface HwpContentLossReport {
  items: string[];
  raw?: unknown;
}

export interface HwpExportResult {
  format: HwpExportFormat;
  bytes: Uint8Array;
  contentLoss: HwpContentLossReport | null;
}

export interface RhwpDocumentExportHandle {
  takeBytes(): Uint8Array;
  contentLoss(): string;
  free(): void;
}

export interface RhwpExportableDocument {
  exportHwp?(): Uint8Array;
  exportHwpWithPassword?(password: string): Uint8Array;
  exportHwpWithReport?(): RhwpDocumentExportHandle;
  exportHwpx?(): Uint8Array;
  exportHwpxWithPassword?(password: string): Uint8Array;
  exportHwpxWithReport?(): RhwpDocumentExportHandle;
  exportHml?(): Uint8Array | string;
}

function parseContentLoss(rawJson: string): HwpContentLossReport {
  const trimmed = rawJson.trim();
  if (!trimmed) return { items: [] };
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) {
      return { items: parsed.map((v) => String(v)), raw: parsed };
    }
    if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      const list = Array.isArray(obj.warnings)
        ? obj.warnings
        : Array.isArray(obj.items)
          ? obj.items
          : [];
      return { items: list.map((v) => String(v)), raw: parsed };
    }
    return { items: [String(parsed)], raw: parsed };
  } catch {
    return { items: [trimmed] };
  }
}

function readExportHandle(handle: RhwpDocumentExportHandle): {
  bytes: Uint8Array;
  contentLoss: HwpContentLossReport;
} {
  try {
    const rawBytes = handle.takeBytes();
    const copy = new Uint8Array(rawBytes.byteLength);
    copy.set(rawBytes);
    const contentLoss = parseContentLoss(handle.contentLoss());
    return { bytes: copy, contentLoss };
  } finally {
    // Guarantee WASM memory release even if takeBytes()/contentLoss() throws (#1046).
    handle.free();
  }
}

function exportViaHandlers(
  format: "hwp" | "hwpx",
  options: HwpExportOptions,
  handlers: {
    plain?: (() => Uint8Array) | undefined;
    withPassword?: ((password: string) => Uint8Array) | undefined;
    withReport?: (() => RhwpDocumentExportHandle) | undefined;
  },
): HwpExportResult {
  if (options.password && typeof handlers.withPassword === "function") {
    return {
      format,
      bytes: new Uint8Array(handlers.withPassword(options.password)),
      contentLoss: null,
    };
  }
  if (options.includeReport && typeof handlers.withReport === "function") {
    const { bytes, contentLoss } = readExportHandle(handlers.withReport());
    return { format, bytes, contentLoss };
  }
  if (typeof handlers.plain === "function") {
    return { format, bytes: new Uint8Array(handlers.plain()), contentLoss: null };
  }
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    `@rhwp/core does not expose export${format === "hwp" ? "Hwp" : "Hwpx"}().`,
  );
}

function wrapHwpExportError(err: unknown, format: HwpExportFormat): VellumError {
  if (err instanceof VellumError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  // Translate unregistered style ID reference failures into actionable user feedback (#1549).
  if (/미등록 ID 참조|charPrIDRef|paraPrIDRef/i.test(msg)) {
    return new VellumError(
      "PAGE_OPERATION_FAILED",
      `원본 HWP 문서에 미등록 서식 ID 참조가 있어 ${format.toUpperCase()}로 변환할 수 없습니다 (${msg}). 유효한 HWP 5.0/HWPX 문서로 다시 저장한 뒤 시도하세요.`,
      { cause: err },
    );
  }
  return new VellumError(
    "PAGE_OPERATION_FAILED",
    `HWP ${format.toUpperCase()} export failed: ${msg}`,
    {
      cause: err,
    },
  );
}

/**
 * Exports an `@rhwp/core` document as HWP 5.0, HWPX, or HML with optional password
 * encryption and guaranteed `DocumentExport.free()` cleanup (#1048, #1549).
 */
export function exportHwpDocument(
  doc: RhwpExportableDocument,
  options: HwpExportOptions,
): HwpExportResult {
  try {
    if (options.format === "hml") {
      if (typeof doc.exportHml !== "function") {
        throw new VellumError("PAGE_OPERATION_FAILED", "@rhwp/core does not expose exportHml().");
      }
      const raw = doc.exportHml();
      const bytes = typeof raw === "string" ? new TextEncoder().encode(raw) : new Uint8Array(raw);
      return { format: "hml", bytes, contentLoss: null };
    }
    if (options.format === "hwp") {
      return exportViaHandlers("hwp", options, {
        plain: doc.exportHwp?.bind(doc),
        withPassword: doc.exportHwpWithPassword?.bind(doc),
        withReport: doc.exportHwpWithReport?.bind(doc),
      });
    }
    return exportViaHandlers("hwpx", options, {
      plain: doc.exportHwpx?.bind(doc),
      withPassword: doc.exportHwpxWithPassword?.bind(doc),
      withReport: doc.exportHwpxWithReport?.bind(doc),
    });
  } catch (err) {
    throw wrapHwpExportError(err, options.format);
  }
}

function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/**
 * Converts extracted HWP/HWPX page text and dimensions into a valid multi-page PDF 1.4
 * binary so documents can flow directly into Vellum's PDF redaction/signature pipeline (#1048).
 */
export function convertHwpPagesToPdfBytes(
  pages: readonly { width: number; height: number; text: string }[],
): Uint8Array {
  const safePages = pages.length > 0 ? pages : [{ width: 595, height: 842, text: "" }];
  const objects: string[] = [];
  const kidsRefs: string[] = [];
  // Obj 1: Catalog, Obj 2: Pages, Obj 3: Helvetica Font
  objects.push("");
  objects.push("");
  objects.push("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");

  for (const page of safePages) {
    const pageObjId = objects.length + 1;
    const contentObjId = pageObjId + 1;
    const lines = page.text.replace(/\r\n/g, "\n").split("\n").slice(0, 60);
    const body = lines
      .map(
        (line, i) =>
          `1 0 0 1 48 ${Math.max(40, Math.round(page.height - 60 - i * 14))} Tm (${escapePdfLiteral(line)}) Tj`,
      )
      .join("\n");
    const stream = `BT /F1 11 Tf\n${body}\nET`;
    const w = Math.max(100, Math.round(page.width));
    const h = Math.max(100, Math.round(page.height));
    kidsRefs.push(`${pageObjId} 0 R`);
    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${new TextEncoder().encode(stream).byteLength} >>\nstream\n${stream}\nendstream\nendobj\n`,
    );
  }

  objects[0] = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${kidsRefs.join(" ")}] /Count ${kidsRefs.length} >>\nendobj\n`;

  const encoder = new TextEncoder();
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(encoder.encode(pdf).byteLength);
    pdf += obj;
  }
  const xrefOff = encoder.encode(pdf).byteLength;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return encoder.encode(pdf);
}
