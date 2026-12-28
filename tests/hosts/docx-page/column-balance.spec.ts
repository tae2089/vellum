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

test("#3716 DOCX last page of a long section shares its columns", async ({ page: p }) => {
  const cols =
    '<w:cols w:num="2" w:equalWidth="0"><w:col w:w="2000" w:space="400"/><w:col w:w="3000"/></w:cols>';
  const size =
    '<w:pgSz w:w="7000" w:h="5000"/><w:pgMar w:top="500" w:bottom="500" w:left="600" w:right="600"/>';
  const body = Array.from({ length: 30 }, (_, i) => `<w:p><w:r><w:t>row${i}</w:t></w:r></w:p>`);
  await openFloats(p, `${body.join("")}<w:sectPr>${size}${cols}</w:sectPr>`);
  await p.getByRole("button", { name: "Page 2", exact: true }).click();
  const layer = p.locator('.page-slot[data-page="1"] .text-layer');
  await expect(layer).toContainText("row29");
  const lefts = await layer.evaluate((node) => [
    ...new Set(
      [...node.querySelectorAll("span")].map((s) => Math.round(s.getBoundingClientRect().left)),
    ),
  ]);
  expect(lefts).toHaveLength(2);
});
