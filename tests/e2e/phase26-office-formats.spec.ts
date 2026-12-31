import path from "node:path";
import { expect, test } from "@playwright/test";
import { parseDxfEntities } from "../../packages/core/src/adapters/dxf-parser.js";
import {
  formatOmmlToPlainText,
  parseOmmlMath,
  parseOoxmlChartXml,
} from "../../packages/core/src/adapters/office-charts-omml.js";
import { parseTiffIfds } from "../../packages/core/src/adapters/tiff-adapter.js";
import { loadDemoComponents } from "./load-demo-components";

function buildOnePageTiff(): Uint8Array {
  const buf = new ArrayBuffer(128);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  bytes[0] = 0x49;
  bytes[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  const entry = (off: number, tag: number, type: number, count: number, val: number) => {
    view.setUint16(off, tag, true);
    view.setUint16(off + 2, type, true);
    view.setUint32(off + 4, count, true);
    if (type === 3 && count === 1) view.setUint16(off + 8, val, true);
    else view.setUint32(off + 8, val, true);
  };
  view.setUint16(8, 8, true);
  entry(10, 256, 3, 1, 2);
  entry(22, 257, 3, 1, 1);
  // BitsPerSample defaults to 1, so an 8-bit RGB image has to declare it.
  entry(34, 258, 3, 3, 118);
  entry(46, 259, 3, 1, 1);
  entry(58, 262, 3, 1, 2);
  entry(70, 273, 4, 1, 110);
  entry(82, 277, 3, 1, 3);
  entry(94, 279, 4, 1, 6);
  view.setUint32(106, 0, true);
  bytes.set([37, 99, 235, 16, 185, 129], 110);
  for (const offset of [118, 120, 122]) view.setUint16(offset, 8, true);
  return bytes;
}

test("renders Phase 26 DOCX inline editor, OOXML chart/OMML, TIFF, EML, and CAD/DICOM summary", async ({
  page,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const chart = parseOoxmlChartXml(
    "<c:barChart><c:ser><c:tx><c:v>Sales</c:v></c:tx><c:val><c:v>12</c:v><c:v>34</c:v></c:val></c:ser></c:barChart>",
  );
  const mathText = formatOmmlToPlainText(
    parseOmmlMath(
      "<m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath>",
    ),
  );
  const tiffPages = parseTiffIfds(buildOnePageTiff());
  // The Office search path resolves module entries with import.meta.url.
  // Load the browser SDK as ESM rather than compiling it in the test runner.
  await page.goto("/");
  const core = path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/");
  const eml = await page.evaluate(async (url) => {
    const { parseEmailBytes }: typeof import("../../packages/core/src/index.js") = await import(
      url
    );
    const { subject, format } = parseEmailBytes(
      new TextEncoder().encode(
        "Subject: Vellum Phase 26\r\nFrom: dev@vellum.test\r\n\r\nHello email!",
      ),
      "phase26.eml",
    );
    return { subject, format };
  }, `/@fs/${core}`);
  const dxf = parseDxfEntities(
    "0\nLINE\n10\n0\n20\n0\n11\n100\n21\n50\n0\nCIRCLE\n10\n50\n20\n25\n40\n10",
  );

  expect(chart.type).toBe("bar");
  expect(mathText).toBe("(a/b)");
  expect(tiffPages).toHaveLength(1);
  expect(eml.subject).toBe("Vellum Phase 26");
  expect(dxf).toHaveLength(2);

  await loadDemoComponents(page, "vellum-docx-editor-overlay");

  await page.evaluate(
    ({ summary }) => {
      const panel = document.createElement("div");
      panel.id = "phase26-panel";
      panel.style.position = "fixed";
      panel.style.right = "16px";
      panel.style.bottom = "16px";
      panel.style.zIndex = "9999";
      panel.style.width = "400px";
      panel.style.padding = "12px";
      panel.style.borderRadius = "10px";
      panel.style.background = "#ffffff";
      panel.style.border = "1px solid #cbd5e1";
      panel.style.boxShadow = "0 10px 28px rgba(15, 23, 42, 0.16)";
      panel.style.fontFamily = "system-ui, -apple-system, sans-serif";
      panel.style.fontSize = "12px";
      panel.style.display = "grid";
      panel.style.gap = "8px";

      const badges = document.createElement("div");
      badges.style.display = "flex";
      badges.style.flexWrap = "wrap";
      badges.style.gap = "5px";
      badges.innerHTML = summary
        .map(
          (item: string) =>
            `<span style="padding:3px 7px;border-radius:999px;background:#eff6ff;color:#1e40af;font-weight:600;">${item}</span>`,
        )
        .join("");

      const editor = document.createElement("vellum-docx-editor-overlay") as HTMLElement & {
        locale: string;
        paragraphs: unknown[];
      };
      editor.id = "docx-ed";
      editor.locale = "en";
      editor.paragraphs = [
        { index: 0, text: "Q4 Architecture Report", bold: true },
        { index: 1, text: "OOXML charts, OMML math, TIFF, EML, DXF & DICOM ready." },
      ];
      (window as unknown as Record<string, unknown>).__phase26Saved = null;
      editor.addEventListener("vellum-docx-save", (e) => {
        (window as unknown as Record<string, unknown>).__phase26Saved = (
          e as CustomEvent<unknown[]>
        ).detail;
      });

      panel.append(badges, editor);
      document.body.append(panel);
    },
    {
      summary: [
        `Chart: ${chart.type}`,
        `OMML: ${mathText}`,
        `TIFF: ${tiffPages.length}p`,
        `EML: ${eml.format}`,
        `DXF: ${dxf.length} entities`,
      ],
    },
  );

  const editor = page.locator("#docx-ed");
  await editor.locator("textarea").first().fill("Updated Q4 Report");
  await editor.locator('button[data-action="docx-save"]').click();

  const saved = await page.evaluate(
    () => (window as unknown as Record<string, Array<{ text: string }>>).__phase26Saved,
  );
  expect(saved?.[0]?.text).toBe("Updated Q4 Report");

  if (process.env.SAVE_SCREENSHOT === "1" && testInfo.project.name === "chromium") {
    await page.screenshot({ path: "/tmp/phase26-office-formats.png", fullPage: false });
  }
  expect(pageErrors).toEqual([]);
});
