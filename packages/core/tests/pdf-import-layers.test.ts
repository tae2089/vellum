import { expect, test } from "vitest";
import { extractPdfLayers } from "../src/pdf-layers.js";
import { restoreImportedLayers } from "../src/worker/pdf-import-layers.js";

function documentBytes(objects: string[]) {
  let text = "%PDF-1.7\n";
  const offsets = objects.map((object, i) => {
    const offset = text.length;
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const start = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) text += `${offset} 00000 n \n`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new TextEncoder().encode(text);
}

const group = "<< /Type /OCG /Name (Same name) >>";
const source = documentBytes([
  "<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [5 0 R 6 0 R] /D << /OFF [5 0 R] >> >> >>",
  "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
  "<< /Type /Page /Parent 2 0 R /Resources << /Properties << /Layer 5 0 R >> >> >>",
  "<< /Type /Page /Parent 2 0 R /Resources << /Properties << /Layer 6 0 R >> >> >>",
  group,
  group,
]);

test("extract matches the selected page instead of similarly named layers on other pages #2390", () => {
  const extracted = documentBytes([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Properties << /Layer 4 0 R >> >> >>",
    "<< /Type /Page /Parent 2 0 R >>",
    group,
  ]);
  for (const index of [0, 1]) {
    const restored = restoreImportedLayers(extracted, source, { selection: [index] });
    expect(extractPdfLayers(restored)).toEqual([
      { name: "Same name", objNum: 4, id: "ocg-4", visible: index === 1 },
    ]);
  }
});

test("merge retains independent duplicate names and an indirect destination default-off configuration #2390", () => {
  const merged = documentBytes([
    "<< /Type /Catalog /Pages 2 0 R /OCProperties 9 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /Properties << /Layer 6 0 R >> >> >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /Properties << /Layer 8 0 R >> >> >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /Properties << /Layer 7 0 R >> >> >>",
    group,
    group,
    group,
    "<< /OCGs [6 0 R] /D 10 0 R >>",
    "<< /BaseState /OFF /ON 11 0 R /Order [6 0 R] >>",
    "[6 0 R]",
  ]);
  const output = restoreImportedLayers(merged, source, { offset: 1 });
  expect(extractPdfLayers(output).map((l) => [l.objNum, l.visible])).toEqual([
    [6, true],
    [8, false],
    [7, true],
  ]);
});
