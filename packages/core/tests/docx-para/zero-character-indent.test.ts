import { expect, it } from "vitest";
import {
  relativeLength,
  resolveParagraphIndent,
} from "../../src/adapters/docx/docx-para/indent.js";

it("#2545: zero character units leave the absolute indent in force", () => {
  const header = '<w:ind w:leftChars="0" w:left="760" w:firstLineChars="0" w:firstLine="200">';
  expect(relativeLength(header, "w:leftChars", 10)).toBeUndefined();
  expect(resolveParagraphIndent(header, 10, { indentLeft: 38 }, undefined, 0)).toMatchObject({
    indentLeft: 38,
    firstLineIndent: 10,
  });
  // Korean Word turns the list style's character indent off this way; the list level then applies.
  expect(
    resolveParagraphIndent('<w:ind w:leftChars="0">', 10, { indentLeft: 40 }, { left: 38 }, 0),
  ).toMatchObject({ indentLeft: 38 });
});

it("#3365: direct zero overrides inherited character units but not the underlying twips or list", () => {
  const inherited = { indentLeftChars: 400, firstLineChars: 200 };
  const direct = { indentLeftChars: 0, firstLineChars: 0 };
  const box = { indentLeft: 38 };
  const list = { left: 25, firstLine: -8 };
  const header = '<w:ind w:leftChars="0" w:left="760" w:firstLineChars="0" w:firstLine="200">';
  expect(resolveParagraphIndent(header, 10, box, list, 0, direct, inherited)).toMatchObject({
    indentLeft: 38,
    firstLineIndent: 10,
  });
  expect(
    resolveParagraphIndent(
      '<w:ind w:leftChars="0" w:firstLineChars="0">',
      10,
      box,
      list,
      0,
      direct,
      inherited,
    ),
  ).toMatchObject({ indentLeft: 25, firstLineIndent: -8 });
  expect(resolveParagraphIndent("", 10, box, list, 0, {}, inherited)).toMatchObject({
    indentLeft: 40,
    firstLineIndent: 20,
  });
});
