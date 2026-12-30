import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { applyHwpEditOperation, type RhwpEditableDocument } from "../src/worker/hwp-edit-ops.js";
import { exportHwpDocument, type RhwpExportableDocument } from "../src/worker/hwp-export-ops.js";

const require = createRequire(import.meta.url);
const SAMPLE_HWP = path.resolve(process.cwd(), "tests/fixtures/korean-sample.hwp");
const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

interface RealRhwpDoc extends RhwpEditableDocument {
  createBlankDocument(): void;
  getTextFileText(): string;
  getCharPropertiesAt(sec: number, para: number, offset: number): string;
  getParaPropertiesAt(sec: number, para: number): string;
  free(): void;
}

interface RealRhwpModule {
  initSync(arg: { module: Uint8Array }): void;
  // biome-ignore lint/style/useNamingConvention: @rhwp/core WASM class export
  HwpDocument: {
    createEmpty(): RealRhwpDoc;
    new (bytes: Uint8Array): RealRhwpDoc;
  };
}

let rhwp: RealRhwpModule;

beforeAll(async () => {
  const pkgDir = path.dirname(require.resolve("@rhwp/core/package.json"));
  const mod = (await import(path.join(pkgDir, "rhwp.js"))) as RealRhwpModule;
  mod.initSync({ module: fs.readFileSync(path.join(pkgDir, "rhwp_bg.wasm")) });
  rhwp = mod;
});

function createBaseDoc(): RealRhwpDoc {
  const doc = rhwp.HwpDocument.createEmpty();
  doc.createBlankDocument();
  doc.insertText?.(0, 0, 0, "ABCDEFGHIJ");
  return doc;
}

function roundtripHwpx(doc: RealRhwpDoc): RealRhwpDoc {
  const res = exportHwpDocument(doc as unknown as RhwpExportableDocument, { format: "hwpx" });
  return new rhwp.HwpDocument(res.bytes);
}

describe("Phase 51-2 — real @rhwp/core WASM picture, format, replace & roundtrip", () => {
  it("#1113 inserts a 1x1 PNG via insertPicture and records a picture control", () => {
    const doc = createBaseDoc();
    try {
      const bytes = Uint8Array.from(Buffer.from(PNG_1X1_B64, "base64"));
      const res = applyHwpEditOperation(doc, {
        op: "insertPicture",
        sectionIndex: 0,
        paraIndex: 0,
        bytes,
        mimeType: "image/png",
      });
      expect(res.applied).toBe(true);
      const controls = JSON.parse(doc.getControls?.() ?? "[]") as Array<{ ctrlId: string }>;
      expect(controls.some((c) => c.ctrlId === "gso")).toBe(true);
      const svg = doc.renderPageSvg(0);
      const imgMatch = svg.match(/<image[^>]*x="([^"]+)"[^>]*y="([^"]+)"/);
      expect(imgMatch).toBeTruthy();
      expect(Number(imgMatch?.[1])).toBeGreaterThan(0);
      expect(Number(imgMatch?.[2])).toBeGreaterThan(0);
    } finally {
      doc.free();
    }
  });

  it("#1114 maps fontSizePt/color/align to @rhwp/core units & keys across HWPX roundtrip", () => {
    const doc = createBaseDoc();
    try {
      applyHwpEditOperation(doc, {
        op: "applyCharFormat",
        sectionIndex: 0,
        paraIndex: 0,
        start: 0,
        end: 5,
        format: { fontSizePt: 24, color: "#ff0000", bold: true, italic: true, underline: true },
      });
      applyHwpEditOperation(doc, {
        op: "applyParaFormat",
        sectionIndex: 0,
        paraIndex: 0,
        format: { align: "center" },
      });
      const re = roundtripHwpx(doc);
      try {
        const ch = JSON.parse(re.getCharPropertiesAt(0, 0, 1)) as {
          fontSize: number;
          textColor: string;
          bold: boolean;
          italic: boolean;
          underline: boolean;
        };
        const pa = JSON.parse(re.getParaPropertiesAt(0, 0)) as { alignment: string };
        expect(ch.fontSize).toBe(2400);
        expect(ch.textColor.toLowerCase()).toBe("#ff0000");
        expect(ch.bold).toBe(true);
        expect(ch.italic).toBe(true);
        expect(ch.underline).toBe(true);
        expect(pa.alignment).toBe("center");
      } finally {
        re.free();
      }
    } finally {
      doc.free();
    }
  });

  it("#1158 replaces existing paragraph text cleanly via replaceParagraphText", () => {
    const doc = createBaseDoc();
    try {
      applyHwpEditOperation(doc, {
        op: "replaceParagraphText",
        sectionIndex: 0,
        paraIndex: 0,
        text: "고친 글",
      });
      const re = roundtripHwpx(doc);
      try {
        expect(JSON.parse(re.getTextFileText())).toBe("고친 글");
      } finally {
        re.free();
      }
    } finally {
      doc.free();
    }
  });

  it("#1549 exports korean-sample.hwp to HWPX without editing and translates unregistered ID errors", () => {
    const sampleBytes = fs.readFileSync(SAMPLE_HWP);
    const doc = new rhwp.HwpDocument(sampleBytes);
    try {
      const hwpx = exportHwpDocument(doc as unknown as RhwpExportableDocument, {
        format: "hwpx",
        includeReport: true,
      });
      expect(hwpx.bytes.byteLength).toBeGreaterThan(100);
      const re = new rhwp.HwpDocument(hwpx.bytes);
      try {
        expect(JSON.parse(re.getTextFileText())).toContain("Vellum 한글 HWP 5.0 문서 뷰어 테스트");
      } finally {
        re.free();
      }
    } finally {
      doc.free();
    }

    expect(() =>
      exportHwpDocument(
        {
          exportHwpx: () => {
            throw new Error(
              "렌더링 오류: XML 쓰기 실패: 미등록 ID 참조 발견: charPrIDRef: [0]; paraPrIDRef: [0]",
            );
          },
        },
        { format: "hwpx" },
      ),
    ).toThrow(/미등록 서식 ID 참조/);
  });
});
