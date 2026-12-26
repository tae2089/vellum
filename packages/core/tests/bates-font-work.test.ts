import { describe, expect, it, vi } from "vitest";
import * as values from "../src/pdf-attachment-values.js";
import { pickBatesFontName, prepareBatesFonts } from "../src/pdf-bates-fonts.js";
import { formatClassicXref } from "../src/pdf-classic-xref.js";
import { loadEditablePdfContext } from "../src/pdf-page-tree.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

function batch(fontCount: number, pageCount: number, inherited: boolean) {
  const entries = Array.from({ length: fontCount }, (_, i) => `/VBates${i || ""} 3 0 R`).join(" ");
  const fonts = `<< ${entries} >>`;
  const ids = Array.from({ length: pageCount }, (_, i) => i + 6);
  const kids = ids.map((id) => `${id} 0 R`).join(" ");
  const resources = inherited ? `/Resources << /Font ${fonts} >>` : "";
  const page = (id: number) => {
    // Distinct resource dictionaries can also point to the same font object.
    const ref = id % 2 ? "5 0 R" : "<< /Font 4 0 R >>";
    return `<< /Type /Page /Parent 2 0 R ${inherited ? "" : `/Resources ${ref}`} >>`;
  };
  const bodies = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /MediaBox [0 0 400 300] /Count ${pageCount} /Kids [${kids}] ${resources} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    inherited ? "null" : fonts,
    "<< /Font 4 0 R >>",
    ...ids.map(page),
  ];
  let text = "%PDF-1.7\n";
  const offsets = new Map<number, number>();
  for (const [i, body] of bodies.entries()) {
    offsets.set(i + 1, text.length);
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  return encodeRawLatin1(
    text +
      formatClassicXref(offsets) +
      `trailer\n<< /Root 1 0 R /Size ${bodies.length + 1} >>\nstartxref\n${text.length}\n%%EOF`,
  );
}

function measure(fontCount: number, pageCount: number, inherited: boolean) {
  const ctx = loadEditablePdfContext(batch(fontCount, pageCount, inherited), "stamp");
  const shared = ctx.pages.filter((p) => inherited || p.resources.id === 5);
  expect(new Set(shared.map((p) => p.resources)).size).toBe(1);
  const lookup = vi.spyOn(ctx.objMap, "get");
  const entries = values.pdfDictionaryEntries;
  const names: string[] = [];
  const scan = vi.spyOn(values, "pdfDictionaryEntries").mockImplementation(function* (dict) {
    for (const entry of entries(dict)) {
      if (entry.name.startsWith("VBates")) names.push(entry.name);
      yield entry;
    }
  });
  try {
    const { fontName, inject } = prepareBatesFonts(ctx);
    const updated = new Map<number, string>();
    const write = vi.spyOn(updated, "set");
    const addShared = vi.fn(() => 900);
    for (const page of ctx.pages) inject(page, 901, updated, addShared);
    expect(fontName).toBe(`VBates${fontCount}`);
    expect(lookup.mock.calls.filter(([id]) => id === 4)).toHaveLength(inherited ? 0 : 1);
    expect(write).toHaveBeenCalledTimes(inherited ? 0 : 1);
    expect(addShared).toHaveBeenCalledTimes(inherited ? 1 : 0);
    expect(names).toHaveLength(fontCount);
    const used = new Set(names);
    const membership = vi.spyOn(used, "has");
    expect(pickBatesFontName(used)).toBe(fontName);
    const probes = membership.mock.calls.length;
    expect(probes).toBe(fontCount + 1);
    return names.length + probes;
  } finally {
    scan.mockRestore();
    lookup.mockRestore();
  }
}

describe.each([true, false])("shared Bates fonts, inherited = %s (#1571)", (inherited) => {
  it("reads and merges once even when twice as many pages share the dictionary", () => {
    expect(measure(128, 16, inherited)).toBe(measure(128, 8, inherited));
  });
  it("doubles the name visits and membership probes when doubling the font count", () => {
    const single = measure(128, 8, inherited);
    const double = measure(256, 8, inherited);
    expect(double / single).toBeGreaterThan(1.98);
    expect(double / single).toBeLessThan(2.02);
  });
});
