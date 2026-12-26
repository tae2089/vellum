import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";

const ASCII_DEC = new TextDecoder("ascii");

export interface DwgInspectionResult {
  valid: boolean;
  versionCode: string;
  versionLabel: string;
  fileSize: number;
  hasEmbeddedPreview: boolean;
  guidance: string;
}

const DWG_VERSIONS = new Map<string, string>([
  ["AC1012", "AutoCAD R13"],
  ["AC1014", "AutoCAD R14"],
  ["AC1015", "AutoCAD 2000/2002"],
  ["AC1018", "AutoCAD 2004/2006"],
  ["AC1021", "AutoCAD 2007/2009"],
  ["AC1024", "AutoCAD 2010/2012"],
  ["AC1027", "AutoCAD 2013/2017"],
  ["AC1032", "AutoCAD 2018/2024"],
]);

const DWG_PREVIEW_SENTINEL = [
  0x1f, 0x25, 0x6d, 0x07, 0xd4, 0x36, 0x28, 0x28, 0x9d, 0x57, 0xca, 0x3f, 0x9d, 0x44, 0x10, 0x2b,
];

function hasPreviewSentinel(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 4096) - DWG_PREVIEW_SENTINEL.length;
  for (let i = 0; i <= limit; i++) {
    if (DWG_PREVIEW_SENTINEL.every((b, j) => bytes[i + j] === b)) return true;
  }
  return false;
}

/** Inspects AutoCAD `.dwg` binary header magic (`AC1012`–`AC1032`) and preview sentinel (#768). */
export function inspectDwgFile(bytes: Uint8Array): DwgInspectionResult {
  if (bytes.byteLength < 6) {
    return {
      valid: false,
      versionCode: "",
      versionLabel: "Invalid",
      fileSize: bytes.byteLength,
      hasEmbeddedPreview: false,
      guidance: "File is too small to be a valid AutoCAD DWG drawing.",
    };
  }
  const code = ASCII_DEC.decode(bytes.subarray(0, 6));
  const label = DWG_VERSIONS.get(code);
  const valid = label !== undefined;
  return {
    valid,
    versionCode: code,
    versionLabel: label ?? "Unknown DWG Version",
    fileSize: bytes.byteLength,
    hasEmbeddedPreview: valid && hasPreviewSentinel(bytes),
    guidance: valid
      ? "Detected proprietary binary DWG. Convert to DXF or PDF/A for full vector CAD editing."
      : `Unrecognized DWG header magic "${code}".`,
  };
}

const VIEW_W = 640;
const VIEW_H = 440;

/** Compatibility adapter rendering DWG header metadata and conversion guidance (#768). */
export class DwgPreviewDocumentAdapter implements DocumentAdapter {
  readonly id = "dwg-preview";
  private inspection: DwgInspectionResult | null = null;

  canHandle(mimeType: string, fileName: string): boolean {
    const f = fileName.toLowerCase();
    const m = mimeType.toLowerCase();
    return f.endsWith(".dwg") || m === "application/acad" || m === "image/vnd.dwg";
  }

  getInspection(): DwgInspectionResult | null {
    return this.inspection;
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.inspection = inspectDwgFile(source.bytes);
    return {
      title: source.fileName || "DWG Drawing",
      mimeType: source.mimeType || "image/vnd.dwg",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: VIEW_W, height: VIEW_H, rotation: 0 }],
      outline: [],
    };
  }

  async renderPage(
    _pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    const info = this.inspection;
    if (!info) return;
    const dpr = options.devicePixelRatio ?? 1;
    const rotation = (((options.rotation ?? 0) % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    const cssW = Math.max(1, Math.round((swap ? VIEW_H : VIEW_W) * options.scale));
    const cssH = Math.max(1, Math.round((swap ? VIEW_W : VIEW_H) * options.scale));
    if (canvas.style) {
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
    }
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(options.scale * dpr, options.scale * dpr);
    ctx.translate(-VIEW_W / 2, -VIEW_H / 2);
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
    ctx.fillStyle = info.valid ? "#38bdf8" : "#f87171";
    ctx.font = "bold 20px system-ui, sans-serif";
    ctx.fillText(`DWG Compatibility Sheet (${info.versionCode || "N/A"})`, 40, 80);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "14px system-ui, sans-serif";
    ctx.fillText(`Version: ${info.versionLabel}`, 40, 120);
    ctx.fillText(`Size: ${info.fileSize} bytes`, 40, 148);
    ctx.fillText(`Embedded Preview: ${info.hasEmbeddedPreview ? "Detected" : "None"}`, 40, 176);
    ctx.fillStyle = "#fbbf24";
    ctx.font = "12px system-ui, sans-serif";
    ctx.fillText(info.guidance, 40, 224);
    ctx.restore();
  }

  dispose(): void {
    this.inspection = null;
  }
}
