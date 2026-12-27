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
  encrypted: boolean;
}

export interface RhwpDocumentExportHandle {
  takeBytes(): Uint8Array;
  contentLoss(): string;
  free(): void;
}

export interface RhwpExportableDocument {
  exportHwp?(): Uint8Array;
  exportHwpWithPassword?(password: string): Uint8Array;
  exportHwpWithPasswordAndReport?(password: string): RhwpDocumentExportHandle;
  exportHwpWithReport?(): RhwpDocumentExportHandle;
  exportHwpx?(): Uint8Array;
  exportHwpxWithPassword?(password: string): Uint8Array;
  exportHwpxWithPasswordAndReport?(password: string): RhwpDocumentExportHandle;
  exportHwpxWithReport?(): RhwpDocumentExportHandle;
  exportHml?(): Uint8Array | string;
}

/** Formats whose writer supports password encryption in `@rhwp/core`. */
export function isHwpEncryptionSupportedFormat(format: HwpExportFormat): boolean {
  return format === "hwp" || format === "hwpx";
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

interface FormatExportHandlers {
  plain?: (() => Uint8Array) | undefined;
  withPassword?: ((password: string) => Uint8Array) | undefined;
  withPasswordAndReport?: ((password: string) => RhwpDocumentExportHandle) | undefined;
  withReport?: (() => RhwpDocumentExportHandle) | undefined;
}

function exportWithPassword(
  format: "hwp" | "hwpx",
  password: string,
  includeReport: boolean,
  handlers: FormatExportHandlers,
): HwpExportResult {
  const label = format === "hwp" ? "Hwp" : "Hwpx";
  if (includeReport && typeof handlers.withPasswordAndReport === "function") {
    const { bytes, contentLoss } = readExportHandle(handlers.withPasswordAndReport(password));
    return { format, bytes, contentLoss, encrypted: true };
  }
  if (typeof handlers.withPassword === "function") {
    return {
      format,
      bytes: new Uint8Array(handlers.withPassword(password)),
      contentLoss: null,
      encrypted: true,
    };
  }
  if (typeof handlers.withPasswordAndReport === "function") {
    const { bytes } = readExportHandle(handlers.withPasswordAndReport(password));
    return { format, bytes, contentLoss: null, encrypted: true };
  }
  // Fail closed: never downgrade an encrypted export request to plaintext (#1183).
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    `Encrypted ${format.toUpperCase()} export is unavailable: @rhwp/core does not expose export${label}WithPassword() or export${label}WithPasswordAndReport().`,
  );
}

function exportViaHandlers(
  format: "hwp" | "hwpx",
  options: HwpExportOptions,
  handlers: FormatExportHandlers,
): HwpExportResult {
  const password = options.password;
  if (password !== undefined && password.length > 0) {
    return exportWithPassword(format, password, Boolean(options.includeReport), handlers);
  }
  if (options.includeReport && typeof handlers.withReport === "function") {
    const { bytes, contentLoss } = readExportHandle(handlers.withReport());
    return { format, bytes, contentLoss, encrypted: false };
  }
  if (typeof handlers.plain === "function") {
    return { format, bytes: new Uint8Array(handlers.plain()), contentLoss: null, encrypted: false };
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
 * Exports an `@rhwp/core` document as HWP 5.0, HWPX, or HML with fail-closed password
 * encryption, `encrypted` result metadata, and guaranteed `DocumentExport.free()` cleanup
 * (#1048, #1183, #1549).
 */
export function exportHwpDocument(
  doc: RhwpExportableDocument,
  options: HwpExportOptions,
): HwpExportResult {
  try {
    if (options.format === "hml") {
      if (options.password !== undefined && options.password.length > 0) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          "HML export does not support password encryption. Choose HWP or HWPX, or export without a password.",
        );
      }
      if (typeof doc.exportHml !== "function") {
        throw new VellumError("PAGE_OPERATION_FAILED", "@rhwp/core does not expose exportHml().");
      }
      const raw = doc.exportHml();
      const bytes = typeof raw === "string" ? new TextEncoder().encode(raw) : new Uint8Array(raw);
      return { format: "hml", bytes, contentLoss: null, encrypted: false };
    }
    if (options.format === "hwp") {
      return exportViaHandlers("hwp", options, {
        plain: doc.exportHwp?.bind(doc),
        withPassword: doc.exportHwpWithPassword?.bind(doc),
        withPasswordAndReport: doc.exportHwpWithPasswordAndReport?.bind(doc),
        withReport: doc.exportHwpWithReport?.bind(doc),
      });
    }
    return exportViaHandlers("hwpx", options, {
      plain: doc.exportHwpx?.bind(doc),
      withPassword: doc.exportHwpxWithPassword?.bind(doc),
      withPasswordAndReport: doc.exportHwpxWithPasswordAndReport?.bind(doc),
      withReport: doc.exportHwpxWithReport?.bind(doc),
    });
  } catch (err) {
    throw wrapHwpExportError(err, options.format);
  }
}

export {
  convertHwpPagesToPdfBytes,
  type PaginatedHwpPdfPage,
  paginateHwpPdfPages,
  wrapHwpPdfLines,
} from "./hwp-pdf-export.js";
