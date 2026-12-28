import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openFloats, spans } from "./float-fixture";

test("#2592 DOCX footnotes keep their lines and table cells", async ({ page: p }, info) => {
  const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const notes = `<w:footnotes><w:footnote w:id="1">${para("first end")}${para("second start")}<w:tbl><w:tr><w:tc>${para("left")}</w:tc><w:tc>${para("right")}</w:tc></w:tr></w:tbl></w:footnote></w:footnotes>`;
  await openFloats(p, '<w:p><w:r><w:t>body</w:t><w:footnoteReference w:id="1"/></w:r></w:p>', {
    "word/footnotes.xml": notes,
  });
  const found = await spans(p);
  const at = (text: string) => found.find((s) => s.text.includes(text))?.y ?? 0;
  expect(at("second start")).toBeGreaterThan(at("first end"));
  // The cells of the table stand side by side on one row (#3418).
  expect(at("left")).toBeGreaterThan(at("second start"));
  expect(at("right")).toBeCloseTo(at("left"), 0);
  const x = (text: string) => found.find((s) => s.text === text)?.x ?? 0;
  expect(x("right")).toBeGreaterThan(x("left"));
  await captureTable(p, info, 2592);
});
