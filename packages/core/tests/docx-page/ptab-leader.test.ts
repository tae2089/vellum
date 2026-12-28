import { describe, expect, it } from "vitest";
import { parseSingleRunBody } from "../../src/adapters/docx/docx-run-parser.js";
import type { DocxRun, DocxRunStyle } from "../../src/adapters/docx/docx-types.js";

describe("#2806 position tab leaders", () => {
  it("keeps heavy and middle dot leaders", () => {
    const runs: DocxRun[] = [];
    const tab = (leader: string) => `<w:ptab w:alignment="right" w:leader="${leader}"/>`;
    parseSingleRunBody(
      `${tab("heavy")}${tab("middleDot")}${tab("dot")}${tab("odd")}`,
      {} as DocxRunStyle,
      undefined,
      () => runs,
      [],
      [],
    );
    expect(runs.map((r) => r.positionTab?.leader)).toEqual(["heavy", "middleDot", "dot", "none"]);
  });
});
