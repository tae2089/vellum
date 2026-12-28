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
