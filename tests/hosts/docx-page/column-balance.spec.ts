import { expect, test } from "@playwright/test";
import { openFloats, spans } from "./float-fixture";

const rows = (props = "") =>
  Array.from(
    { length: 20 },
    (_, i) => `<w:p><w:pPr>${props}</w:pPr><w:r><w:t>row${i}</w:t></w:r></w:p>`,
  ).join("");

test("#3410 DOCX columns of unequal width share a section", async ({ page: p }) => {
  const cols =
    '<w:cols w:num="2" w:equalWidth="0"><w:col w:w="3000" w:space="400"/><w:col w:w="5600"/></w:cols>';
  await openFloats(p, `${rows()}<w:sectPr>${cols}</w:sectPr>`);
  const lefts = async () => new Set((await spans(p)).map((s) => Math.round(s.x)));
  await expect.poll(async () => (await lefts()).size).toBe(2);
});

test("#3424 DOCX columns with a shaded paragraph are shared", async ({ page: p }) => {
  const body = `${rows('<w:shd w:fill="DBEAFE"/>')}<w:sectPr><w:cols w:num="2"/></w:sectPr>`;
  await openFloats(p, body);
  const lefts = async () => new Set((await spans(p)).map((s) => Math.round(s.x)));
  await expect.poll(async () => (await lefts()).size).toBe(2);
});
