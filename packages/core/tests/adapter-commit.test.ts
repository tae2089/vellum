import { afterEach, describe, expect, it, vi } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { LazyDocumentAdapter } from "../src/adapters/lazy-adapter.js";
import { VellumEngine } from "../src/engine.js";
import { WebFontLoader, type WebFontLoadResult } from "../src/fonts/font-loader.js";

const options = { customFontUrl: "/fonts" };
const noFonts: WebFontLoadResult = { familyMap: new Map(), loadedAssets: [] };
const broken = { bytes: new Uint8Array([80, 75, 3, 4]), fileName: "broken.docx", mimeType: "" };

function documentSource(marker: string) {
  const xml = `<w:document><w:body><w:p><w:r><w:t>${marker}</w:t></w:r></w:p></w:body></w:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  return { bytes, fileName: `${marker}.docx`, mimeType: "" };
}

function setup() {
  const fonts = new WebFontLoader();
  const loadFonts = vi.spyOn(fonts, "loadFontsForDocument").mockResolvedValue(noFonts);
  const docx = new DocxDocumentAdapter(fonts);
  function holdNextFontLoad() {
    let reached!: () => void;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const pending = new Promise<WebFontLoadResult>((resolve) => {
      release = () => resolve(noFonts);
    });
    // Return the promise directly so release() queues the DOCX continuation first.
    loadFonts.mockImplementationOnce(() => {
      reached();
      return pending;
    });
    return { ready, release };
  }
  return { docx, holdNextFontLoad };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("DOCX replacement commit order (#1287)", () => {
  it.each([true, false])(
    "invalidates the inner load on lazy adapter reuse (same task=%s)",
    async (immediate) => {
      const { docx, holdNextFontLoad } = setup();
      const lazy = new LazyDocumentAdapter({
        id: "docx",
        match: () => true,
        loadAdapter: async () => docx,
      });
      await lazy.load(documentSource("Active"), options);
      const gate = holdNextFontLoad();
      const older = lazy.load(documentSource("Older"), options);
      await Promise.race([gate.ready, older]);
      gate.release();
      const newest = immediate
        ? lazy.load(broken, options)
        : Promise.resolve().then(() => lazy.load(broken, options));
      const [a, b] = await Promise.allSettled([older, newest]);
      expect(a).toMatchObject({ status: "rejected", reason: { code: "DOCUMENT_OPEN_FAILED" } });
      expect(b.status).toBe("rejected");
      expect((await lazy.getPageText(0)).fullText).toContain("Active");
      expect((await lazy.search("Older")).matches).toHaveLength(0);
      lazy.dispose();
    },
  );

  it("keeps the active body and metadata together if the newest request fails before engine commit", async () => {
    const { docx, holdNextFontLoad } = setup();
    const engine = new VellumEngine({ ...options, adapters: [docx] });
    const active = await engine.load(documentSource("Active").bytes);
    const gate = holdNextFontLoad();
    const older = engine.load(documentSource("Older").bytes);
    await Promise.race([gate.ready, older]);
    gate.release();
    // Queue the replacement after the DOCX continuation but before engine.load resumes.
    const newest = Promise.resolve().then(() => engine.load(broken.bytes));
    const [, b] = await Promise.allSettled([older, newest]);
    expect(b.status).toBe("rejected");
    expect(engine.getState().document).toBe(active);
    expect((await engine.getPageText(0)).fullText).toContain("Active");
    expect((await engine.search("Older")).matches).toHaveLength(0);
    engine.dispose();
  });
});
