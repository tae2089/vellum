import { describe, expect, it, vi } from "vitest";
import { readPdfLayers } from "../src/pdf-layer-reader.js";
import { applyPdfLayerVisibility, extractPdfLayers } from "../src/pdf-layers.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import * as references from "../src/pdf-reference-scan.js";
import { PdfToolObjects } from "../src/pdf-tool-objects.js";
import { readPdfToolsMetadata } from "../src/pdf-tools-metadata.js";

function layerNumbers(count: number) {
  return Array.from({ length: count }, (_, index) => index + 4);
}

function layerPdf(ids: number[], defaults = "/BaseState /ON") {
  const refs = ids.map((id) => `${id} 0 R`).join(" ");
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [${refs}] /D << ${defaults} >> >> >>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> >>",
  ];
  const last = Math.max(...ids);
  for (let id = 4; id <= last; id++) objects.push(`<< /Type /OCG /Name (Ink ${id}) >>`);
  let text = "%PDF-1.7\n";
  const xref = ["0000000000 65535 f \n"];
  for (const [index, body] of objects.entries()) {
    xref.push(`${String(text.length).padStart(10, "0")} 00000 n \n`);
    text += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const start = text.length;
  text += `xref\n0 ${xref.length}\n${xref.join("")}`;
  text += `trailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return encodeRawLatin1(text);
}

// Use the real PDF index and scanner. Count each layer lookup and body access
// separately so resolving duplicates and discarding them later would fail.
function measure(count: number, copies: number) {
  const ids = layerNumbers(count);
  const input = new PdfToolObjects(layerPdf(Array.from({ length: copies }, () => ids).flat()));
  const objects = input.forToken("/OCGs");
  if (!objects) throw new Error("Missing layer index");
  const reads = new Map<number, number>();
  for (const [id, object] of objects) {
    if (id < 4) continue;
    const body = object.bodyBytes;
    Object.defineProperty(object, "bodyBytes", {
      get() {
        reads.set(id, (reads.get(id) ?? 0) + 1);
        return body;
      },
    });
  }
  const lookup = vi.spyOn(objects, "get");
  const scan = references.scanPdfReferences;
  let visited = 0;
  const scanner = vi.spyOn(references, "scanPdfReferences").mockImplementation(function* (text) {
    for (const ref of scan(text)) {
      visited++;
      yield ref;
    }
  });
  try {
    const layers = readPdfLayers(input);
    expect(layers.map((layer) => layer.objNum)).toEqual(ids);
    const lookups = lookup.mock.calls.map(([id]) => id).filter((id) => id >= 4);
    expect(lookups).toEqual(ids);
    expect([...reads.entries()]).toEqual(ids.map((id) => [id, 1]));
    expect(visited).toBe(count * copies);
    return {
      visited,
      lookups: lookups.length,
      bodies: [...reads.values()].reduce((a, b) => a + b, 0),
    };
  } finally {
    scanner.mockRestore();
    lookup.mockRestore();
  }
}

describe("PDF optional content group limits (#1487)", () => {
  it.each([
    ["ON", [false, true, true]],
    ["OFF", [false, true, false]],
  ] as const)("keeps first-reference order and default /%s overrides", (base, visible) => {
    const pdf = layerPdf([6, 4, 6, 5, 4], `/BaseState /${base} /ON [4 0 R] /OFF [6 0 R]`);
    const onWarning = vi.fn();
    const layers = extractPdfLayers(pdf, { onWarning });
    expect(layers).toEqual(
      [6, 4, 5].map((id, i) => ({
        id: `ocg-${id}`,
        objNum: id,
        name: `Ink ${id}`,
        visible: visible[i],
      })),
    );
    expect(onWarning).not.toHaveBeenCalled();
  });

  it("keeps OFF precedence when the visibility arrays repeat layer references", () => {
    const defaults = "/BaseState /OFF /ON [4 0 R 5 0 R 4 0 R] /OFF [5 0 R 5 0 R]";
    const bytes = layerPdf([5, 4, 5, 6], defaults);
    expect(extractPdfLayers(bytes).map(({ objNum, visible }) => [objNum, visible])).toEqual([
      [5, false],
      [4, true],
      [6, false],
    ]);
  });

  it("allows exactly 256 distinct layers even when every reference repeats", () => {
    const ids = layerNumbers(256);
    const bytes = layerPdf([...ids, ...ids]);
    const onWarning = vi.fn();
    const layers = extractPdfLayers(bytes, { onWarning });
    expect(layers.map((layer) => layer.objNum)).toEqual(ids);
    expect(onWarning).not.toHaveBeenCalled();
  });

  it("omits the entire list and reports the 257th distinct layer once per read", () => {
    const ids = layerNumbers(257);
    const bytes = layerPdf([...ids, ...ids]);
    const onWarning = vi.fn();
    const warning = { code: "PDF_LAYER_LIMIT_EXCEEDED", limit: 256 };
    expect(extractPdfLayers(bytes, { onWarning })).toEqual([]);
    expect(onWarning.mock.calls).toEqual([[warning]]);
    onWarning.mockClear();
    expect(readPdfLayers(new PdfToolObjects(bytes), onWarning)).toEqual([]);
    expect(onWarning.mock.calls).toEqual([[warning]]);
    expect(extractPdfLayers(bytes)).toEqual([]);
  });

  it("distinguishes a layer warning from an empty metadata result", async () => {
    const bytes = layerPdf(layerNumbers(257));
    await expect(readPdfToolsMetadata(bytes)).resolves.toEqual({
      pdfLayers: [],
      pdfLayerLimitExceeded: true,
      pdfAttachments: [],
    });
  });

  it("ignores references and visibility overrides for previous generations", () => {
    const source = layerPdf([4, 5, 4], "/BaseState /ON /OFF [4 1 R]");
    const pdf = encodeRawLatin1(
      new TextDecoder().decode(source).replace("/OCGs [4 0 R", "/OCGs [4 1 R"),
    );
    expect(extractPdfLayers(pdf).map(({ objNum, visible }) => [objNum, visible])).toEqual([
      [5, true],
      [4, true],
    ]);
  });

  it("preserves layer generations across visibility edits and reopens", () => {
    const input = layerPdf([4, 5, 4], "/BaseState /ON /ON [4 0 R 5 0 R]");
    const text = new TextDecoder()
      .decode(input)
      .replaceAll("4 0 R", "4 2 R")
      .replace("4 0 obj", "4 2 obj")
      .replaceAll("5 0 R", "5 3 R")
      .replace("5 0 obj", "5 3 obj");
    const bytes = encodeRawLatin1(
      text.replace(/(\d{10}) 00000 n/g, (row, offset) => {
        const generation = /^\d+ (\d+) obj/.exec(text.slice(Number(offset)))?.[1];
        return generation ? `${offset} ${generation.padStart(5, "0")} n` : row;
      }),
    );
    const updated = applyPdfLayerVisibility(bytes, [4, 4]);
    expect(new TextDecoder().decode(updated.slice(bytes.length))).toContain("/OFF [4 2 R]");
    expect(new TextDecoder().decode(updated.slice(bytes.length))).toContain("/ON [5 3 R]");
    expect(extractPdfLayers(updated).map((layer) => layer.visible)).toEqual([false, true]);
    const visible = applyPdfLayerVisibility(updated, []);
    expect(extractPdfLayers(visible).map((layer) => layer.visible)).toEqual([true, true]);
  });

  it("doubles only scanner visits when the same references occur twice as often", () => {
    const first = measure(32, 3);
    const second = measure(32, 6);
    expect(second).toEqual({ ...first, visited: 2 * first.visited });
  });

  it("doubles scanner visits, lookups and body reads when the layer count doubles", () => {
    const first = measure(32, 3);
    const second = measure(64, 3);
    expect(second).toEqual({
      visited: 2 * first.visited,
      lookups: 2 * first.lookups,
      bodies: 2 * first.bodies,
    });
  });
});
