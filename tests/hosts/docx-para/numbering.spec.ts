import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import {
  definition,
  instance,
  item,
  level,
  openNumbering,
  readTextPaint,
  recordTextPaint,
} from "./paint-fixture";

test("DOCX paints repeated letters after Z #2808", async ({ page }, info) => {
  const groups = ["lowerLetter", "upperLetter"].map((format, i) => {
    const id = i + 1;
    return {
      numbering: definition(id, level(0, format, "%1.", 25)) + instance(id),
      body: [1, 2, 3, 4].map((n) => item(id, 0, `${format} item ${n}`)).join(""),
    };
  });
  await recordTextPaint(page);
  await openNumbering(
    page,
    groups.map((group) => group.numbering).join(""),
    groups.map((group) => group.body).join(""),
  );
  const paint = await readTextPaint(page);
  const markers = paint.map(({ text }) => text).filter((text) => /^[a-z]+\.$/i.test(text));
  expect(markers.slice(0, 8)).toEqual(["y.", "z.", "aa.", "bb.", "Y.", "Z.", "AA.", "BB."]);
  await captureTable(page, info, 2808);
});

test("DOCX paints distinct Korean numbering formats #2805", async ({ page }, info) => {
  const groups = ["koreanLegal", "koreanDigital", "koreanCounting"].map((format, i) => {
    const id = i + 1;
    return {
      numbering: definition(id, level(0, format, "%1.", 9)) + instance(id),
      body: [9, 10, 11, 12].map((n) => item(id, 0, `${format} ${n}`)).join(""),
    };
  });
  await recordTextPaint(page);
  await openNumbering(
    page,
    groups.map((group) => group.numbering).join(""),
    groups.map((group) => group.body).join(""),
  );
  const paint = await readTextPaint(page);
  const markers = paint.map(({ text }) => text).filter((text) => /^[가-힣]+\.$/.test(text));
  expect(markers.slice(0, 12)).toEqual([
    "아홉.",
    "열.",
    "열하나.",
    "열둘.",
    "구.",
    "일영.",
    "일일.",
    "일이.",
    "구.",
    "십.",
    "십일.",
    "십이.",
  ]);
  await captureTable(page, info, 2805);
});

test("DOCX restarts child numbering under bullet and unnumbered parents #2836", async ({
  page,
}, info) => {
  const groups = ["bullet", "none"].map((format, i) => {
    const id = i + 1;
    return {
      numbering: definition(id, level(0, format, "•") + level(1, "decimal", "%2.")) + instance(id),
      body: [0, 1, 1, 0, 1, 1]
        .map((depth, n) =>
          item(id, depth, depth === 0 ? `${format} parent ${n + 1}` : `Child ${n + 1}`),
        )
        .join(""),
    };
  });
  await recordTextPaint(page);
  await openNumbering(
    page,
    groups.map((group) => group.numbering).join(""),
    groups.map((group) => group.body).join(""),
  );
  const paint = await readTextPaint(page);
  const markers = paint.map(({ text }) => text).filter((text) => /^(?:\d+\.|•)$/.test(text));
  expect(markers.slice(0, 10)).toEqual(["•", "1.", "2.", "•", "1.", "2.", "1.", "2.", "1.", "2."]);
  await captureTable(page, info, 2836);
});

test("DOCX restarted lists also reset their child numbers #2833", async ({ page }, info) => {
  const numbering =
    definition(1, level(0, "decimal", "%1.") + level(1, "decimal", "%1.%2")) +
    instance(1) +
    instance(2, 1, '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>');
  const items = [1, 2].flatMap((id) =>
    [0, 1, 1, 0, 1, 1].map((depth, i) => item(id, depth, `List ${id}, item ${i + 1}`)),
  );
  await recordTextPaint(page);
  await openNumbering(page, numbering, items.join(""));
  const paint = await readTextPaint(page);
  const markers = paint.map(({ text }) => text).filter((text) => /^\d+\.\d*$/.test(text));
  const expected = ["1.", "1.1", "1.2", "2.", "2.1", "2.2"];
  expect(markers.slice(0, 12)).toEqual([...expected, ...expected]);
  await captureTable(page, info, 2833);
});
