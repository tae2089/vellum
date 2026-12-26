import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { HwpWasmDocumentAdapter } from "../src/adapters/hwp-adapter.js";
import {
  convertHwpPagesToPdfBytes,
  paginateHwpPdfPages,
  wrapHwpPdfLines,
} from "../src/worker/hwp-pdf-export.js";
import { alignSpansToFullText, HwpRuntime } from "../src/worker/hwp-runtime.js";

const require = createRequire(import.meta.url);
const SAMPLE_HWP = path.resolve(process.cwd(), "tests/fixtures/korean-sample.hwp");

interface RealRhwpModule {
  initSync(arg: { module: Uint8Array }): void;
  default?: (arg?: unknown) => Promise<unknown>;
  // biome-ignore lint/style/useNamingConvention: @rhwp/core WASM class export
  HwpDocument: {
    createEmpty(): {
      createBlankDocument(): void;
      insertParagraph(sec: number, para: number): string;
      insertText(sec: number, para: number, offset: number, text: string): string;
      applyCharFormat(sec: number, para: number, start: number, end: number, json: string): string;
      applyParaFormat(sec: number, para: number, json: string): string;
      exportHwpx(): Uint8Array;
      free(): void;
    };
    new (bytes: Uint8Array): unknown;
  };
}

let rhwp: RealRhwpModule;

beforeAll(async () => {
  const pkgDir = path.dirname(require.resolve("@rhwp/core/package.json"));
  const mod = (await import(path.join(pkgDir, "rhwp.js"))) as RealRhwpModule;
  mod.initSync({ module: fs.readFileSync(path.join(pkgDir, "rhwp_bg.wasm")) });
  rhwp = { ...mod, default: async () => undefined };
});

async function makeRuntimeAdapter(bytes: Uint8Array, fileName = "test.hwpx") {
  const rt = new HwpRuntime(async () => rhwp as never);
  const adapter = new HwpWasmDocumentAdapter({
    init: (u) => rt.init(u),
    open: async (b, n, pw) => rt.open(b, n, pw),
    renderPageSvg: async (i) => rt.renderPageSvg(i),
    getPageText: async (i) => rt.getPageText(i),
    search: async (q, o) => rt.search(q, o),
    applyEdit: async (c) => rt.applyEdit(c),
    exportDocument: async (o) => rt.exportDocument(o),
    dispose: () => rt.close(),
  });
  const info = await adapter.load(
    { bytes, fileName, mimeType: "application/vnd.hancom.hwpx" },
    { assetsPath: "/wasm" },
  );
  return { rt, adapter, info };
}

function buildHwpx(build: (doc: ReturnType<RealRhwpModule["HwpDocument"]["createEmpty"]>) => void) {
  const doc = rhwp.HwpDocument.createEmpty();
  doc.createBlankDocument();
  build(doc);
  const bytes = new Uint8Array(doc.exportHwpx());
  doc.free();
  return bytes;
}

describe("Phase 51-3 — HWP page sync, PDF wrapping/pagination/Korean, offsets & soft-wrap search", () => {
  it("#1121 syncs adapter pages when edits grow and shrink page count", async () => {
    const hwpx = buildHwpx((d) => {
      d.insertText(0, 0, 0, "FINAL");
    });
    const { adapter } = await makeRuntimeAdapter(hwpx);
    try {
      let count = 1;
      for (let i = 0; i < 120 && count < 2; i++) {
        const res = await adapter.applyEdit({
          op: "insertParagraph",
          sectionIndex: 0,
          paraIndex: 0,
          text: "",
        });
        count = res.pageCount;
      }
      expect(count).toBe(2);
      const pdf2 = new TextDecoder("latin1").decode(await adapter.exportToPdfBytes());
      expect(pdf2).toContain("/Count 2");
      expect(pdf2).toContain("FINAL");

      // Shrink back to 1 page and export again without INVALID_PAGE_INDEX.
      while (count > 1) {
        const res = await adapter.applyEdit({
          op: "deleteParagraph",
          sectionIndex: 0,
          paraIndex: 0,
        });
        count = res.pageCount;
      }
      expect(count).toBe(1);
      const pdf1 = new TextDecoder("latin1").decode(await adapter.exportToPdfBytes());
      expect(pdf1).toContain("/Count 1");
      expect(pdf1).toContain("FINAL");
    } finally {
      adapter.dispose();
    }
  });

  it("#1122 preserves all 65/70 lines by paginating beyond the old 60-line cap", () => {
    for (const total of [60, 65, 70]) {
      const text = Array.from({ length: total }, (_, i) => `LINE${i + 1}`).join("\n");
      const pages = paginateHwpPdfPages([{ width: 595, height: 842, text }]);
      const flattened = pages.flatMap((p) => p.lines);
      expect(flattened).toContain(`LINE${total}`);
      expect(pages.length).toBeGreaterThanOrEqual(total > 52 ? 2 : 1);
      const pdf = new TextDecoder("latin1").decode(
        convertHwpPagesToPdfBytes([{ width: 595, height: 842, text }]),
      );
      expect(pdf).toContain(`LINE${total}`);
    }
  });

  it("#1123 emits /UniKS-UTF16-H CID font and UTF-16BE hex for Korean HWP PDF export", () => {
    const pdf = new TextDecoder("latin1").decode(
      convertHwpPagesToPdfBytes([{ width: 595, height: 842, text: "Vellum 한글 HWP 5.0 테스트" }]),
    );
    expect(pdf).toContain("/UniKS-UTF16-H");
    expect(pdf).toContain("(Adobe)");
    expect(pdf).toContain("(Korea1)");
    // "한글" UTF-16BE hex = D55C AE00
    expect(pdf).toContain("D55CAE00");
    expect(pdf).toContain("Vellum");
  });

  it("#1124 wraps long unbroken words within page width without losing trailing text", () => {
    const longWord = `${"W".repeat(230)}LAST`;
    const lines = wrapHwpPdfLines(longWord, 595 - 96, 11);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.join("")).toBe(longWord);
    expect(lines.at(-1)).toContain("LAST");
    const pdf = new TextDecoder("latin1").decode(
      convertHwpPagesToPdfBytes([{ width: 595, height: 842, text: longWord }]),
    );
    expect(pdf).toContain("LAST");
  });

  it("#1125 aligns span charStart/charEnd directly to fullText including mixed runs and leading newlines", async () => {
    const hwpx = buildHwpx((d) => {
      d.insertText(0, 0, 0, "ABCDEF");
      d.applyCharFormat(0, 0, 0, 3, JSON.stringify({ bold: true }));
    });
    const { adapter } = await makeRuntimeAdapter(hwpx);
    try {
      const page = await adapter.getPageText(0);
      for (const s of page.spans) {
        expect(page.fullText.slice(s.charStart, s.charEnd)).toBe(s.text);
      }
    } finally {
      adapter.dispose();
    }

    const sampleBytes = fs.readFileSync(SAMPLE_HWP);
    const sample = await makeRuntimeAdapter(sampleBytes, "korean-sample.hwp");
    try {
      const page = await sample.adapter.getPageText(0);
      for (const s of page.spans) {
        expect(page.fullText.slice(s.charStart, s.charEnd)).toBe(s.text);
      }
    } finally {
      sample.adapter.dispose();
    }

    const aligned = alignSpansToFullText(
      [
        {
          text: "ABC",
          rect: { left: 0, top: 0, width: 0.1, height: 0.02 },
          fontSize: 12,
          charStart: 0,
          charEnd: 3,
        },
        {
          text: "DEF",
          rect: { left: 0.1, top: 0, width: 0.1, height: 0.02 },
          fontSize: 12,
          charStart: 4,
          charEnd: 7,
        },
      ],
      "\r\nABCDEF",
    );
    expect("\r\nABCDEF".slice(aligned[0]?.charStart, aligned[0]?.charEnd)).toBe("ABC");
    expect("\r\nABCDEF".slice(aligned[1]?.charStart, aligned[1]?.charEnd)).toBe("DEF");
  });

  it("#1126 finds soft-wrapped words across line boundaries while preserving explicit paragraph breaks", async () => {
    for (const n of [44, 45, 46, 47]) {
      const hwpx = buildHwpx((d) => {
        d.insertText(0, 0, 0, `${"W".repeat(n)}ABCDEF`);
      });
      const { adapter } = await makeRuntimeAdapter(hwpx);
      try {
        const res = await adapter.search("ABCDEF");
        expect(res.matches, `n=${n}`).toHaveLength(1);
        expect(res.matches[0]?.rects.length).toBeGreaterThanOrEqual(1);
      } finally {
        adapter.dispose();
      }
    }

    // Explicit paragraph break must NOT join across paragraphs.
    const split = buildHwpx((d) => {
      d.insertText(0, 0, 0, "ABC");
      d.insertParagraph(0, 1);
      d.insertText(0, 1, 0, "DEF");
    });
    const { adapter } = await makeRuntimeAdapter(split);
    try {
      const res = await adapter.search("ABCDEF");
      expect(res.matches).toHaveLength(0);
    } finally {
      adapter.dispose();
    }
  });
});
