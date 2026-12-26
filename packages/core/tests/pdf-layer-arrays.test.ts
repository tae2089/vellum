import { describe, expect, it, vi } from "vitest";
import { applyPdfLayerVisibility, extractPdfLayers } from "../src/pdf-layers.js";
import { readPdfToolsMetadata } from "../src/pdf-tools-metadata.js";

const groups = "[9 1 R 10 2 R 11 3 R]";
const enabled = "[9 1 R 10 2 R]";
const disabled = "[10 2 R]";

// Every array and layer has a nonzero generation. The classic xref records
// actual byte offsets so repeated saves exercise real incremental revisions.
function layerPdf({
  properties = "4 2 R",
  defaults = "5 3 R",
  groupValue = "6 4 R",
  onValue = "7 5 R",
  offValue = "8 6 R",
  groupArray = groups,
  onArray = enabled,
  offArray = disabled,
  base = "OFF",
  count = 3,
  config = `<< /BaseState /${base} /ON ${onValue} /OFF ${offValue} /Order [9 1 R 10 2 R] >>`,
} = {}): Uint8Array {
  const oc = `<< /OCGs ${groupValue} /D ${defaults === "inline" ? config : defaults} >>`;
  const catalog = properties === "inline" ? oc : properties;
  let text = "%PDF-1.7\n";
  const rows = ["0000000000 65535 f \n"];
  function add(generation: number, body: string) {
    const offset = String(text.length).padStart(10, "0");
    rows.push(`${offset} ${String(generation).padStart(5, "0")} n \n`);
    text += `${rows.length - 1} ${generation} obj\n${body}\nendobj\n`;
  }
  add(0, `<< /Type /Catalog /Pages 2 0 R /OCProperties ${catalog} >>`);
  add(0, "<< /Type /Pages /Count 1 /Kids [3 0 R] >>");
  add(
    0,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents ${9 + count} 0 R >>`,
  );
  add(2, oc);
  add(3, config);
  add(4, groupArray);
  add(5, onArray);
  add(6, offArray);
  for (let i = 0; i < count; i++) add(i + 1, `<< /Type /OCG /Name (Layer ${i + 1}) >>`);
  add(0, "<< /Length 3 >>\nstream\nq Q\nendstream");
  const xref = text.length;
  text += `xref\n0 ${rows.length}\n${rows.join("")}trailer\n<< /Size ${rows.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(text);
}

function visibility(bytes: Uint8Array) {
  return extractPdfLayers(bytes).map((layer) => layer.visible);
}

describe("direct and indirect PDF layer arrays (#1440)", () => {
  it.each(["inline", "5 3 R"])("resolves every array combination with /D %s", (defaults) => {
    const expected = [
      { id: "ocg-9", objNum: 9, name: "Layer 1", visible: true },
      { id: "ocg-10", objNum: 10, name: "Layer 2", visible: false },
      { id: "ocg-11", objNum: 11, name: "Layer 3", visible: false },
    ];
    for (const groupValue of [groups, "6 4 R"]) {
      for (const onValue of [enabled, "7 5 R"]) {
        for (const offValue of [disabled, "8 6 R"]) {
          const input = layerPdf({ defaults, groupValue, onValue, offValue });
          expect(extractPdfLayers(input)).toEqual(expected);
        }
      }
    }
  });

  it("distinguishes the base state value from the following array keys", async () => {
    const input = layerPdf({ properties: "inline", defaults: "inline", base: "ON" });
    expect(visibility(input)).toEqual([true, false, true]);
    expect((await readPdfToolsMetadata(input)).pdfLayers).toEqual(extractPdfLayers(input));
    expect(visibility(layerPdf({ onArray: "[]", offArray: "[]" }))).toEqual([false, false, false]);
    expect(visibility(layerPdf({ onArray: groups, offArray: "[]" }))).toEqual([true, true, true]);
  });

  it("handles a single override with an implicit or explicit base state", () => {
    const hidden = layerPdf({ config: "<< /OFF 8 6 R >>" });
    expect(visibility(hidden)).toEqual([true, false, true]);
    const shown = layerPdf({ config: "<< /BaseState /OFF /ON 7 5 R >>" });
    expect(visibility(shown)).toEqual([true, true, false]);
    expect(visibility(applyPdfLayerVisibility(shown, [9]))).toEqual([false, true, true]);
    expect(visibility(applyPdfLayerVisibility(hidden, []))).toEqual([true, true, true]);
  });

  it("ignores missing, non-array and stale references without borrowing another array", () => {
    for (const ref of ["90 0 R", "3 0 R", "6 3 R"]) {
      expect(extractPdfLayers(layerPdf({ groupValue: ref }))).toEqual([]);
    }
    for (const ref of ["90 0 R", "3 0 R", "7 4 R"]) {
      expect(visibility(layerPdf({ onValue: ref }))).toEqual([false, false, false]);
    }
    for (const ref of ["90 0 R", "3 0 R", "8 5 R"]) {
      expect(visibility(layerPdf({ offValue: ref }))).toEqual([true, true, false]);
    }
    expect(visibility(layerPdf({ defaults: "5 2 R" }))).toEqual([true, true, true]);
    expect(extractPdfLayers(layerPdf({ properties: "4 1 R" }))).toEqual([]);
  });

  it("keeps the first valid generation in registration order and ignores commented entries", () => {
    const bytes = layerPdf({
      groupArray: "[9 0 R 10 2 R % 9 1 R\n11 3 R 9 1 R 10 2 R]",
      onArray: "[9 0 R 10 2 R 11 3 R]",
      offArray: "[10 1 R % 10 2 R\n11 3 R]",
    });
    expect(extractPdfLayers(bytes).map(({ objNum, visible }) => [objNum, visible])).toEqual([
      [10, true],
      [11, false],
      [9, false],
    ]);
  });

  it.each([
    ["4 2 R", "5 3 R", "5 3 obj"],
    ["4 2 R", "inline", "4 2 obj"],
    ["inline", "inline", "1 0 obj"],
  ])("reopens consecutive updates to /OCProperties %s /D %s", (properties, defaults, target) => {
    let bytes = layerPdf({ properties, defaults, onArray: "[9 1 R 10 2 R 10 2 R]" });
    function save(hidden: number[], visible: boolean[]) {
      const saved = applyPdfLayerVisibility(bytes, hidden);
      expect(saved.subarray(0, bytes.length).every((value, i) => value === bytes[i])).toBe(true);
      const update = new TextDecoder().decode(saved.subarray(bytes.length));
      expect(update.startsWith(target)).toBe(true);
      expect(update).toContain("/Order [9 1 R 10 2 R]");
      // Exclude the /BaseState value, but count both direct and indirect
      // entries so stale array references cannot coexist with the new values.
      const dictionary = update.replace(/\/BaseState\s*\/(ON|OFF|Unchanged)\b/, "");
      expect(dictionary.match(/\/OFF\b/g)).toHaveLength(1);
      expect(dictionary.match(/\/ON\b/g) ?? []).toHaveLength(1);
      expect(visibility(saved)).toEqual(visible);
      bytes = saved;
      return dictionary;
    }
    const first = save([9, 11, 9], [false, true, false]);
    expect(first).toContain("/OFF [9 1 R 11 3 R]");
    expect(first).toContain("/ON [10 2 R]");
    const second = save([10, 10], [true, false, true]);
    expect(second).toContain("/OFF [10 2 R]");
    expect(second).toContain("/ON []");
    expect(save([], [true, true, true])).toContain("/OFF []");
  });

  it("replaces both legacy /OFF entries with a single empty array when showing all", () => {
    const input = layerPdf({ config: "<< /OFF 8 6 R /OFF [10 2 R] >>" });
    const saved = applyPdfLayerVisibility(input, []);
    const update = new TextDecoder().decode(saved.subarray(input.length));
    expect(update.match(/\/OFF\b/g)).toHaveLength(1);
    expect(update).toContain("/OFF []");
    expect(visibility(saved)).toEqual([true, true, true]);
  });

  it("replaces an invalid /D without overwriting a page or its contents stream", () => {
    for (const defaults of ["3 0 R", "12 0 R"]) {
      const input = layerPdf({ defaults });
      const saved = applyPdfLayerVisibility(input, [10]);
      const update = new TextDecoder().decode(saved.subarray(input.length));
      expect(saved.subarray(0, input.length)).toEqual(input);
      expect(update.match(/^\d+ \d+ obj$/gm)).toEqual(["4 2 obj"]);
      expect(update).toMatch(/\/D\s*<<[^>]*\/OFF\s*\[10 2 R\]/);
      expect(visibility(saved)).toEqual([true, false, true]);
    }
  });

  it("applies the distinct-layer limit after resolving the indirect array", async () => {
    const makeInput = (count: number) => {
      const refs = Array.from({ length: count }, (_, i) => `${i + 9} ${i + 1} R`).join(" ");
      return layerPdf({ count, groupArray: `[${refs} ${refs}]` });
    };
    const onWarning = vi.fn();
    expect(extractPdfLayers(makeInput(256), { onWarning })).toHaveLength(256);
    expect(onWarning).not.toHaveBeenCalled();
    const exceeded = makeInput(257);
    expect(extractPdfLayers(exceeded, { onWarning })).toEqual([]);
    expect(onWarning).toHaveBeenCalledExactlyOnceWith({
      code: "PDF_LAYER_LIMIT_EXCEEDED",
      limit: 256,
    });
    await expect(readPdfToolsMetadata(exceeded)).resolves.toMatchObject({
      pdfLayers: [],
      pdfLayerLimitExceeded: true,
    });
  });
});
