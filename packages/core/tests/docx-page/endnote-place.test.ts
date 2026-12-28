import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "./parsed-docx.js";

const lines = (count: number) => Array.from({ length: count }, (_, i) => `p${i}`);
const endnotes = [{ id: "1", text: "the end note" }];

describe("#2612 endnotes follow the last body text", () => {
  it("uses the space left on the last page", () => {
    const pages = layoutDocxDocument(parsedDocx(lines(3), { endnotes })).pages;
    expect(pages).toHaveLength(1);
    const body = pages[0]?.lines[2];
    const note = pages[0]?.lines[3];
    expect((note?.y ?? 0) - (body?.y ?? 0)).toBeLessThan(40);
    expect(pages[0]?.fullText).toContain("the end note");
  });

  it("stays above the footnotes of that page and spills when full", () => {
    const doc = parsedDocx(lines(2), { endnotes, footnotes: [{ id: "2", text: "foot" }] });
    const pages = layoutDocxDocument(doc).pages;
    expect(pages).toHaveLength(1);
    const y = (text: string) =>
      pages[0]?.lines.find((line) => line.runs.some((run) => run.text.includes(text)))?.y ?? 0;
    expect(y("end note")).toBeLessThan(y("foot"));
    const many = Array.from({ length: 80 }, (_, i) => ({ id: `${i + 1}`, text: `n${i}` }));
    const long = layoutDocxDocument(parsedDocx(lines(3), { endnotes: many })).pages;
    expect(long.length).toBe(2);
    expect(long[0]?.lines.length).toBeGreaterThan(20);
    for (const line of long[0]?.lines ?? []) expect(line.y + line.height).toBeLessThanOrEqual(788);
  });
});
