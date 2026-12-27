import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extractPdfAttachments } from "../src/pdf-attachments.js";
import { applyPdfLayerVisibility, extractPdfLayers } from "../src/pdf-layers.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

function buildPdfWithXref(objs: string[]): Uint8Array {
  let out = "%PDF-1.7\n";
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(out.length);
    out += obj;
  }
  const xrefOffset = out.length;
  out += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

function assertValidXrefOffsets(bytes: Uint8Array): void {
  const text = decodeRawLatin1(bytes);
  const startxrefMatches = [...text.matchAll(/startxref\s+(\d+)/g)];
  const lastStartXref = Number.parseInt(startxrefMatches.at(-1)?.[1] ?? "-1", 10);
  expect(lastStartXref).toBeGreaterThan(0);
  expect(text.slice(lastStartXref, lastStartXref + 4)).toBe("xref");

  // Validate every entry in the latest xref table points to the exact object header.
  const trailerIdx = text.indexOf("trailer", lastStartXref);
  const xrefLines = text
    .slice(lastStartXref + 4, trailerIdx)
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let i = 0;
  while (i < xrefLines.length) {
    const [startStr, countStr] = (xrefLines[i] ?? "").split(/\s+/);
    const startObj = Number.parseInt(startStr ?? "0", 10);
    const count = Number.parseInt(countStr ?? "0", 10);
    i += 1;
    for (let j = 0; j < count; j++) {
      const entry = xrefLines[i] ?? "";
      i += 1;
      const parts = entry.split(/\s+/);
      if (parts[2] === "n") {
        const off = Number.parseInt(parts[0] ?? "-1", 10);
        const objNum = startObj + j;
        expect(text.slice(off, off + `${objNum} `.length)).toBe(`${objNum} `);
      }
    }
  }
}

describe("Batch 9: PDF attachments & layers (#498, #499, #500, #501, #502, #508)", () => {
  it("#498: resolves incrementally replaced attachment stream without duplicating", async () => {
    const base = buildPdfWithXref([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(a.txt) 4 0 R] >> >> >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n",
      "4 0 obj\n<< /Type /Filespec /F (a.txt) /EF << /F 5 0 R >> >>\nendobj\n",
      "5 0 obj\n<< /Type /EmbeddedFile /Length 5 >>\nstream\nhello\nendstream\nendobj\n",
    ]);
    const baseText = decodeRawLatin1(base);
    const prevXref = Number.parseInt(
      [...baseText.matchAll(/startxref\s+(\d+)/g)].at(-1)?.[1] ?? "0",
      10,
    );
    const newObjOffset = base.byteLength;
    const incObj = "5 0 obj\n<< /Type /EmbeddedFile /Length 3 >>\nstream\nnew\nendstream\nendobj\n";
    const newXrefOffset = base.byteLength + incObj.length;
    const incTail =
      `xref\n0 1\n0000000000 65535 f \n5 1\n${String(newObjOffset).padStart(10, "0")} 00000 n \n` +
      `trailer\n<< /Size 6 /Root 1 0 R /Prev ${prevXref} >>\nstartxref\n${newXrefOffset}\n%%EOF\n`;
    const incBytes = encodeRawLatin1(baseText + incObj + incTail);

    const before = await extractPdfAttachments(base);
    expect(before).toHaveLength(1);
    expect(new TextDecoder().decode(before[0]?.data)).toBe("hello");

    const after = await extractPdfAttachments(incBytes);
    expect(after).toHaveLength(1);
    expect(after[0]?.size).toBe(3);
    expect(new TextDecoder().decode(after[0]?.data)).toBe("new");
  });

  it("#499: inflates /Filter [/FlateDecode] array and marks unsupported filters compressed", async () => {
    const compressed = new Uint8Array(deflateSync(Buffer.from("hello")));
    const makeWithFilter = (filterExpr: string): Uint8Array => {
      const prefix = encodeRawLatin1(
        [
          "%PDF-1.7",
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(a.txt) 4 0 R] >> >> >>\nendobj",
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj",
          "4 0 obj\n<< /Type /Filespec /F (a.txt) /EF << /F 5 0 R >> >>\nendobj",
          `5 0 obj\n<< /Type /EmbeddedFile /Filter ${filterExpr} /Length ${compressed.byteLength} >>\nstream\n`,
        ].join("\n"),
      );
      const suffix = encodeRawLatin1("\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
      const out = new Uint8Array(prefix.length + compressed.length + suffix.length);
      out.set(prefix, 0);
      out.set(compressed, prefix.length);
      out.set(suffix, prefix.length + compressed.length);
      return out;
    };

    const single = await extractPdfAttachments(makeWithFilter("/FlateDecode"));
    const array = await extractPdfAttachments(makeWithFilter("[/FlateDecode]"));
    const unknown = await extractPdfAttachments(makeWithFilter("[/LZWDecode]"));

    expect(single[0]?.compressed).toBe(false);
    expect(new TextDecoder().decode(single[0]?.data)).toBe("hello");

    expect(array[0]?.compressed).toBe(false);
    expect(array[0]?.size).toBe(5);
    expect(new TextDecoder().decode(array[0]?.data)).toBe("hello");

    expect(unknown[0]?.compressed).toBe(true);
    expect(unknown[0]?.data).toEqual(compressed);
  });

  it("#500: preserves exact startxref and object offsets when /OFF grows or shrinks", () => {
    const pdf = buildPdfWithXref([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [4 0 R 5 0 R] /D << /BaseState /ON /OFF [4 0 R] >> >> >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n",
      "4 0 obj\n<< /Type /OCG /Name (Red) >>\nendobj\n",
      "5 0 obj\n<< /Type /OCG /Name (Blue) >>\nendobj\n",
    ]);

    const shrunk = applyPdfLayerVisibility(pdf, []);
    assertValidXrefOffsets(shrunk);
    expect(extractPdfLayers(shrunk).map((l) => l.visible)).toEqual([true, true]);

    const grown = applyPdfLayerVisibility(shrunk, [4, 5]);
    assertValidXrefOffsets(grown);
    expect(extractPdfLayers(grown).map((l) => l.visible)).toEqual([false, false]);
  });

  it("#501: resolves indirect /D dictionary without duplicating /D and preserves sibling keys", () => {
    const pdf = buildPdfWithXref([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [4 0 R] /D 5 0 R >> >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n",
      "4 0 obj\n<< /Type /OCG /Name (Overlay) >>\nendobj\n",
      "5 0 obj\n<< /BaseState /ON /OFF [4 0 R] /Order [4 0 R] /Name (DefaultView) >>\nendobj\n",
    ]);

    expect(extractPdfLayers(pdf)).toEqual([
      { id: "ocg-4", name: "Overlay", visible: false, objNum: 4 },
    ]);

    const updated = applyPdfLayerVisibility(pdf, []);
    assertValidXrefOffsets(updated);
    const updatedText = decodeRawLatin1(updated);
    expect(updatedText.match(/\/D\s/g)?.length ?? 0).toBe(1);
    expect(updatedText).toContain("/Order [4 0 R]");
    expect(updatedText).toContain("/Name (DefaultView)");
    expect(extractPdfLayers(updated)).toEqual([
      { id: "ocg-4", name: "Overlay", visible: true, objNum: 4 },
    ]);
  });

  it("#502: parses escaped parentheses and OCG names longer than 600 chars", () => {
    const longName = "A".repeat(610);
    const pdf = buildPdfWithXref([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [4 0 R 5 0 R 6 0 R] /D << /BaseState /ON /OFF [] >> >> >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n",
      "4 0 obj\n<< /Type /OCG /Name (Plan) >>\nendobj\n",
      "5 0 obj\n<< /Type /OCG /Name (Plan \\(A\\)) >>\nendobj\n",
      `6 0 obj\n<< /Type /OCG /Name (${longName}) >>\nendobj\n`,
    ]);

    const layers = extractPdfLayers(pdf);
    expect(layers.map((l) => l.name)).toEqual(["Plan", "Plan (A)", longName]);
  });

  it("#508: reads latest /OCProperties visibility from incrementally updated PDF", () => {
    const base = buildPdfWithXref([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [4 0 R 5 0 R] /D << /BaseState /ON /OFF [] >> >> >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n",
      "4 0 obj\n<< /Type /OCG /Name (Red) >>\nendobj\n",
      "5 0 obj\n<< /Type /OCG /Name (Blue) >>\nendobj\n",
    ]);
    const hiddenRed = applyPdfLayerVisibility(base, [4]);
    expect(extractPdfLayers(hiddenRed)).toEqual([
      { id: "ocg-4", name: "Red", visible: false, objNum: 4 },
      { id: "ocg-5", name: "Blue", visible: true, objNum: 5 },
    ]);
  });
});
