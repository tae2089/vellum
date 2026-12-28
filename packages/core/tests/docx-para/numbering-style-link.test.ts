import { expect, test } from "vitest";
import {
  createDocxNumberingState,
  parseNumbering,
  resolveDocxListMarker,
} from "../../src/adapters/docx/docx-numbering.js";
import { documentWarnings } from "../../src/document-warnings.js";

const definition =
  '<w:abstractNum w:abstractNumId="1"><w:styleLink w:val="NL"/><w:lvl w:ilvl="0"><w:lvlText w:val="(%1)"/><w:pPr><w:ind w:left="900"/></w:pPr></w:lvl></w:abstractNum>';
const linked = (id: string, style: string) =>
  `<w:abstractNum w:abstractNumId="${id}"><w:numStyleLink w:val="${style}"/></w:abstractNum>`;
const numbering = (id: string) => `<w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`;

test("#2556 resolves an abstract numbering definition by styleLink", () => {
  const map = parseNumbering(definition + linked("2", "NL") + numbering("2"));
  expect(map.get("2:0")).toMatchObject({ lvlText: "(%1)", indentLeft: 45, abstractNumId: "2" });
});

test("#2556 follows numbering style numId and bounds cycles", () => {
  const xml =
    definition +
    linked("2", "ViaStyle") +
    linked("3", "Cycle") +
    numbering("1") +
    numbering("2") +
    numbering("3");
  const map = parseNumbering(
    xml,
    new Map([
      ["ViaStyle", { numId: "1" }],
      ["Cycle", { numId: "3" }],
    ]),
  );
  expect(map.get("2:0")).toMatchObject({ lvlText: "(%1)", indentLeft: 45 });
  expect(map.get("3:0")?.lvlText).toBe("%1.");
});

test("#2547 displays and warns once for an unsupported picture bullet", () => {
  const pict =
    '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:lvlPicBulletId w:val="0"/><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>';
  const map = parseNumbering(pict + numbering("1"));
  const warnings: string[] = [];
  const state = createDocxNumberingState();
  const props = '<w:numPr><w:numId w:val="1"/></w:numPr>';
  expect(resolveDocxListMarker(props, undefined, map, state, warnings)).toBe("•");
  expect(resolveDocxListMarker(props, undefined, map, state, warnings)).toBe("•");
  expect(warnings).toEqual([documentWarnings.docxPictureBullet]);
});
