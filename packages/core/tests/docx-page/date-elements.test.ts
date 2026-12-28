import { describe, expect, it, vi } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseSingleRunBody } from "../../src/adapters/docx/docx-run-parser.js";
import type { DocxParagraph, DocxRun } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

describe("#2480 date and page number elements", () => {
  it("shows today and the current page", () => {
    vi.useFakeTimers({ now: new Date(2026, 2, 5) });
    const [block] = parsedDocx(["x"]).blocks as DocxParagraph[];
    const runs: DocxRun[] = [];
    const tags = [
      "dayShort",
      "dayLong",
      "monthShort",
      "monthLong",
      "yearShort",
      "yearLong",
      "pgNum",
    ];
    const body = tags.map((tag) => `<w:${tag}/><w:t>|</w:t>`).join("");
    const style = (block as DocxParagraph).runs[0]?.style ?? ({} as DocxRun["style"]);
    parseSingleRunBody(body, style, undefined, () => runs, [], []);
    const doc = parsedDocx([]);
    doc.blocks.push({ ...(block as DocxParagraph), runs });
    expect(layoutDocxDocument(doc).pages[0]?.fullText).toBe("5|05|3|March|26|2026|1|");
    vi.useRealTimers();
  });
});
