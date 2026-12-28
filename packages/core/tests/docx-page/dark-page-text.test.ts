import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseTextbox } from "../../src/adapters/docx/docx-page/textbox.js";
import { parsedDocx } from "./parsed-docx.js";

function box(extra: Record<string, unknown> = {}) {
  const textbox = parseTextbox(
    "<wps:txbx><w:txbxContent><w:p><w:r><w:t>boxed</w:t></w:r></w:p></w:txbxContent></wps:txbx>",
  );
  return { kind: "shape", shapeType: "rect", widthPt: 100, heightPt: 50, textbox, ...extra };
}

function colors(pageBackground: string | undefined, ...blocks: unknown[]) {
  const doc = parsedDocx([""], { blocks: blocks as never, pageBackground });
  const page = layoutDocxDocument(doc).pages[0];
  return page?.shapes.flatMap((s) => s.lines ?? []).map((line) => line.runs[0]?.style.color);
}

describe("#3442 text boxes and notes on a black page", () => {
  it("turns the text of an unfilled box and of a dark box light", () => {
    expect(colors("#000000", box())).toEqual(["#ffffff"]);
    expect(colors("#000000", box({ fill: "#102030" }))).toEqual(["#ffffff"]);
  });

  it("turns footnote text light", () => {
    const doc = parsedDocx(["body"], {
      pageBackground: "#000000",
      footnotes: [{ id: "1", text: "note" }] as never,
    });
    const last = layoutDocxDocument(doc).pages[0]?.lines.at(-1);
    expect(last?.runs.map((run) => run.style.color)).toEqual(["#ffffff"]);
  });

  // Text on something light stays dark, and a white page is as it was.
  it("keeps dark text on a white box and on a white page", () => {
    expect(colors("#000000", box({ fill: "#ffffff" }))).toEqual(["#111827"]);
    expect(colors(undefined, box())).toEqual(["#111827"]);
    expect(colors(undefined, box({ fill: "#102030" }))).toEqual(["#111827"]);
  });
});
