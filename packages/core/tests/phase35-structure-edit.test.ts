import { describe, expect, it } from "vitest";
import {
  addOutlineNode,
  deleteOutlineNode,
  formatPageLabel,
  moveOutlineNode,
  renameOutlineNode,
  saveLinksToPdf,
  saveOutlinesToPdf,
  savePageLabelsToPdf,
} from "../src/pdf-structure-edit.js";

function buildThreePagePdf(): Uint8Array {
  const enc = (s: string) => new TextEncoder().encode(s);
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0];
  let cur = 0;
  const push = (b: Uint8Array) => {
    parts.push(b);
    cur += b.byteLength;
  };
  push(enc("%PDF-1.4\n"));
  const add = (id: number, body: string) => {
    offsets[id] = cur;
    push(enc(`${id} 0 obj\n${body}\nendobj\n`));
  };
  add(1, "<< /Type /Catalog /Pages 2 0 R >>");
  add(2, "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>");
  for (const id of [3, 4, 5]) {
    add(id, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>");
  }
  const xrefOff = cur;
  let xref = "xref\n0 6\n0000000000 65535 f \n";
  for (let i = 1; i <= 5; i++) xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  push(enc(`${xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`));
  const out = new Uint8Array(cur);
  let p = 0;
  for (const part of parts) {
    out.set(part, p);
    p += part.byteLength;
  }
  return out;
}

describe("Phase 35.1 — Outlines CRUD, /PageLabels & Link annotations", () => {
  it("supports outline CRUD and writes UTF-16BE Korean /Outlines to PDF", () => {
    let tree = addOutlineNode([], { id: "o1", title: "표지", pageIndex: 0 });
    tree = addOutlineNode(tree, { id: "o2", title: "본문", pageIndex: 1 });
    tree = addOutlineNode(tree, { id: "o2-1", title: "상세", pageIndex: 2 }, "o2");
    tree = renameOutlineNode(tree, "o2", "1장 본문");
    tree = moveOutlineNode(tree, "o2", -1);
    expect(tree.map((n) => n.id)).toEqual(["o2", "o1"]);
    tree = deleteOutlineNode(tree, "o1");
    expect(tree).toHaveLength(1);

    const saved = saveOutlinesToPdf(buildThreePagePdf(), tree);
    const text = new TextDecoder("utf-8").decode(saved);
    expect(text).toContain("/Outlines");
    expect(text).toContain("/Title <FEFF");
    expect(text).toContain("/Dest [4 0 R /Fit]");
  });

  it("formats /PageLabels rules and saves labels and /Link annotations incrementally", () => {
    const rules = [
      { startPage: 0, style: "r" as const, start: 1 },
      { startPage: 1, style: "D" as const, prefix: "A-", start: 1 },
    ];
    expect(formatPageLabel(0, rules)).toBe("i");
    expect(formatPageLabel(1, rules)).toBe("A-1");
    expect(formatPageLabel(2, rules)).toBe("A-2");

    const withLabels = savePageLabelsToPdf(buildThreePagePdf(), rules);
    const withLinks = saveLinksToPdf(withLabels, [
      { pageIndex: 0, rect: [72, 600, 260, 624], uri: "https://github.com/tae2089/vellum" },
      { pageIndex: 0, rect: [72, 560, 260, 584], destPageIndex: 2 },
    ]);
    const text = new TextDecoder("utf-8").decode(withLinks);
    expect(text).toContain("/PageLabels << /Nums [");
    expect(text).toContain("/Subtype /Link");
    expect(text).toContain("https://github.com/tae2089/vellum");
    expect(text).toContain("/Dest [5 0 R /Fit]");
  });
});
