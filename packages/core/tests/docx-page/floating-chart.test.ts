import { describe, expect, it } from "vitest";
import { orderAnchors } from "../../src/adapters/docx/docx-anchor.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractChartFromRun } from "../../src/adapters/docx/docx-notes.js";
import { parsedDocx } from "./parsed-docx.js";

const run = `<wp:anchor distL="0" distR="0"><wp:positionH relativeFrom="margin"><wp:align>right</wp:align></wp:positionH><wp:extent cx="2286000" cy="1143000"/><wp:wrapSquare wrapText="bothSides"/><c:chart r:id="c"/></wp:anchor>`;

describe("#2549 floating charts", () => {
  it("takes its position and lets the paragraph flow beside it", () => {
    const chart = extractChartFromRun(run, new Map(), new Map());
    const text = Array.from({ length: 300 }, (_, i) => `w${i}`).join(" ");
    const doc = parsedDocx([text]);
    doc.blocks = orderAnchors(doc.blocks, chart ? [chart] : []);
    const [page] = layoutDocxDocument(doc).pages;
    expect([page?.charts?.[0]?.x, page?.charts?.[0]?.y]).toEqual([595 - 54 - 180, 54]);
    expect(page?.lines[0]?.y).toBe(54);
    const first = page?.lines[0];
    expect(Math.max(...(first?.runs.map((r) => r.x + r.width) ?? []))).toBeLessThan(487 - 180);
  });
});
