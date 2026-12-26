import { describe, expect, it } from "vitest";
import { appendPdfA3Attachments } from "../src/pdf-a3-names.js";
import { extractPdfAttachments, listPdfAttachments } from "../src/pdf-attachments.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const extra = { fileName: "z.txt", mimeType: "text/plain", bytes: encodeRawLatin1("NEW") };
const exceeded = expect.objectContaining({
  name: "VellumError",
  code: "PDF_STRUCTURE_LIMIT_EXCEEDED",
  details: { limit: 64 },
});

function fixture() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>",
    "<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length 3 >>\nstream\nOLD\nendstream",
    "<< /Type /Filespec /F (a.txt) /EF << /F 4 0 R >> >>",
    "<< /Type /Filespec /F (b.txt) /EF << /F 4 0 R >> >>",
  ];
  function add(body: string) {
    return `${objects.push(body)} 0 R`;
  }
  function finish() {
    let bytes = "%PDF-2.0\n";
    const xref = ["0000000000 65535 f \n"];
    for (const [index, body] of objects.entries()) {
      xref.push(`${String(bytes.length).padStart(10, "0")} 00000 n \n`);
      bytes += `${index + 1} 0 obj\n${body}\nendobj\n`;
    }
    const start = bytes.length;
    bytes += `xref\n0 ${xref.length}\n${xref.join("")}`;
    bytes += `trailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
    return encodeRawLatin1(bytes);
  }
  return { objects, add, finish };
}

function nameTree(depth: number, inline: boolean) {
  const { objects, add, finish } = fixture();
  // /Names and /Kids arrays can be indirect without adding a level of their own.
  const entries = add("[(a.txt) 5 0 R]");
  let node = `<< /Limits [(a.txt) (a.txt)] /Names ${entries} >>`;
  for (let level = 2; level <= depth; level++) {
    const child = add(node);
    const children =
      level === depth ? `${child} ${child} ${add("<< /Names [(b.txt) 6 0 R] >>")}` : child;
    node = `<< /Kids ${add(`[${children}]`)} >>`;
  }
  const names = `<< /Dests << /Names [(intro) [3 0 R /Fit]] >> /EmbeddedFiles ${inline ? node : add(node)} >>`;
  objects[0] = `<< /Type /Catalog /Pages 2 0 R /Names ${inline ? names : add(names)} >>`;
  return finish();
}

function pageTree(depth: number) {
  const { objects, add, finish } = fixture();
  const ids = [2, ...Array.from({ length: depth - 2 }, () => objects.push("")), 3];
  for (const [i, id] of ids.slice(0, -1).entries()) {
    const parent = i ? `/Parent ${ids[i - 1]} 0 R` : "";
    objects[id - 1] = `<< /Type /Pages ${parent} /Kids [${ids[i + 1]} 0 R] /Count 1 >>`;
  }
  const annot = add("<< /Type /Annot /Subtype /FileAttachment /FS 5 0 R /Rect [0 0 10 10] >>");
  objects[2] = `<< /Type /Page /Parent ${ids.at(-2)} 0 R /MediaBox [0 0 100 100] /Annots [${annot}] >>`;
  return finish();
}

function structureTree(depth: number, terminal = "[0]", extraNodes: string[] = []) {
  const { objects, add, finish } = fixture();
  objects[0] = "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 7 0 R >>";
  add("<< /Type /StructTreeRoot /K [8 0 R] >>");
  for (let i = 2; i <= depth; i++) {
    const parent = objects.length;
    const child = `${parent + 2} 0 R`;
    const kids = i % 2 === 0 ? child : `[${child}]`;
    add(
      `<< /Type /StructElem /S /Div /P ${parent} 0 R /K ${i === depth ? `${terminal} /AF [5 0 R]` : kids} >>`,
    );
  }
  for (const body of extraNodes) add(body);
  return finish();
}

function formTree(depth: number) {
  const { objects, add, finish } = fixture();
  let node = "";
  for (let i = 0; i < depth; i++) {
    const child = i ? `/Resources << /XObject << /Nested ${node} >> >>` : "/AF [5 0 R]";
    node = add(
      `<< /Type /XObject /Subtype /Form /BBox [0 0 10 10] ${child} /Length 0 >>\nstream\n\nendstream`,
    );
  }
  objects[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /Plan ${node} >> >> >>`;
  return finish();
}

async function rejectDeepTree(bytes: Uint8Array) {
  const original = bytes.slice();
  expect(() => listPdfAttachments(bytes)).toThrowError(exceeded);
  await expect(extractPdfAttachments(bytes)).rejects.toThrowError(exceeded);
  expect(bytes).toEqual(original);
}

describe("PDF attachment traversal limits (#1332)", () => {
  it.each([
    { name: "direct array", terminal: "[0]", nodes: [] },
    { name: "indirect array", terminal: "71 0 R", nodes: ["[0]"] },
    { name: "indirect marked-content ID", terminal: "71 0 R", nodes: ["0"] },
    { name: "array with indirect IDs", terminal: "[71 0 R 72 0 R]", nodes: ["0", "1"] },
    { name: "shared nested arrays", terminal: "71 0 R", nodes: ["[72 0 R 72 0 R]", "[0 71 0 R]"] },
  ])("counts only real structure nodes for a terminal /K $name", ({ terminal, nodes }) => {
    const bytes = structureTree(64, terminal, nodes);
    expect(listPdfAttachments(bytes)).toMatchObject([{ fileName: "a.txt" }]);
  });

  it.each([true, false])(
    "preserves ordered names over 64 levels with inline root %s",
    async (inline) => {
      const bytes = nameTree(64, inline);
      const original = bytes.slice();
      expect(listPdfAttachments(bytes).map(({ fileName }) => fileName)).toEqual(["b.txt", "a.txt"]);
      const output = appendPdfA3Attachments(bytes, [extra]);
      expect(bytes).toEqual(original);
      expect(output.subarray(0, bytes.length)).toEqual(original);
      const update = decodeRawLatin1(output.subarray(bytes.length));
      expect(update).toContain("/Dests << /Names [(intro) [3 0 R /Fit]] >>");
      expect(update).toContain("/Names [(a.txt) 5 0 R (b.txt) 6 0 R (z.txt)");
      const files = await extractPdfAttachments(output);
      expect(files.map(({ fileName, data }) => [fileName, decodeRawLatin1(data)])).toEqual([
        ["z.txt", "NEW"],
        ["a.txt", "OLD"],
        ["b.txt", "OLD"],
      ]);
    },
  );

  it.each([true, false])(
    "rejects 65 levels before an incremental update with inline root %s",
    async (inline) => {
      const bytes = nameTree(65, inline);
      const original = bytes.slice();
      await rejectDeepTree(bytes);
      expect(() => appendPdfA3Attachments(bytes, [extra])).toThrowError(exceeded);
      expect(bytes).toEqual(original);
    },
  );

  it("keeps an indirect Names array distinct from the Catalog's inline Names dictionary", () => {
    const bytes = nameTree(1, true);
    const output = appendPdfA3Attachments(bytes, [extra]);
    expect(listPdfAttachments(output).map(({ fileName }) => fileName)).toEqual(["z.txt", "a.txt"]);
    expect(() => appendPdfA3Attachments(bytes, [{ ...extra, fileName: "a.txt" }])).toThrowError(
      expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
    );
  });

  it("preserves existing file names and destinations after a leading Catalog comment", async () => {
    const { objects, add, finish } = fixture();
    const tree = add("<< /Names [(a.txt) 5 0 R] >>");
    const names = add(`<< /Dests << /Names [(intro) [3 0 R /Fit]] >> /EmbeddedFiles ${tree} >>`);
    objects[0] = `% Catalog\n<< /Type /Catalog /Pages 2 0 R /Names ${names} >>`;
    const bytes = finish();
    const original = bytes.slice();
    const output = appendPdfA3Attachments(bytes, [extra]);
    expect(output.subarray(0, bytes.length)).toEqual(original);
    expect(decodeRawLatin1(output.subarray(bytes.length))).toContain("/Dests << /Names [(intro)");
    expect((await extractPdfAttachments(output)).map(({ fileName }) => fileName)).toEqual([
      "z.txt",
      "a.txt",
    ]);
  });

  it.each([
    ["page", pageTree],
    ["structure", structureTree],
    ["form XObject", formTree],
  ] as const)("accepts 64 levels and rejects 65 in a %s tree", async (_, make) => {
    const bytes = make(64);
    const original = bytes.slice();
    expect(listPdfAttachments(bytes)).toMatchObject([{ fileName: "a.txt" }]);
    await expect(extractPdfAttachments(bytes)).resolves.toMatchObject([
      { fileName: "a.txt", data: encodeRawLatin1("OLD") },
    ]);
    expect(bytes).toEqual(original);
    await rejectDeepTree(make(65));
  });
});
