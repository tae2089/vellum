import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { comments } from "./edit-fixture";

function reviewDeck() {
  const ids = [1, 2, 3];
  const files: Record<string, string> = {
    "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${ids.map((i) => `<p:sldId id="${255 + i}" r:id="r${i}"/>`).join("")}</p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships>${ids.map((i) => `<Relationship Id="r${i}" Target="slides/slide${i}.xml"/>`).join("")}<Relationship Id="authors" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors" Target="commentAuthors.xml"/></Relationships>`,
    "ppt/commentAuthors.xml":
      '<p:cmAuthorLst><p:cmAuthor id="0" name="Alex &amp; Kim" initials="AK" lastIdx="3" clrIdx="0"/></p:cmAuthorLst>',
  };
  for (const i of ids) {
    files[`ppt/slides/slide${i}.xml`] =
      `<p:sld${i === 2 ? ' show="0"' : ""}><p:cSld><p:spTree><p:sp>
    <p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="8128000" cy="1905000"/></a:xfrm></p:spPr>
    <p:txBody><a:p><a:r><a:rPr sz="3800"/><a:t>Slide ${i}</a:t></a:r></a:p></p:txBody>
    </p:sp></p:spTree></p:cSld></p:sld>`;
    if (i === 1) continue;
    files[`ppt/slides/_rels/slide${i}.xml.rels`] =
      `<Relationships><Relationship Id="comments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments/comment${i}.xml"/></Relationships>`;
    files[`ppt/comments/comment${i}.xml`] =
      `<p:cmLst><p:cm authorId="0" dt="2026-01-01T10:00:00Z" idx="${i}"><p:pos x="2500" y="800"/><p:text>Review &amp; check slide ${i}</p:text></p:cm></p:cmLst>`;
  }
  return {
    name: "pptx-comments.pptx",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(files).map(([name, body]) => ({
          name,
          data: new TextEncoder().encode(body),
        })),
      ),
    ),
  };
}

test("PPTX slide comments list the author and jump to the visible slide #2443", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(reviewDeck());
  await expect(p.locator(".page-slot")).toHaveCount(2);
  await comments(p);
  await expect(p.locator(".review-item")).toHaveCount(1);
  await expect(p.locator(".review-author")).toHaveText("Alex & Kim");
  await expect(p.locator(".review-preview")).toHaveText("Review & check slide 3");
  await p.locator('[data-action="jump-annotation"]').click();
  await expect(p.locator(".page-input")).toHaveValue("2");
  await expect(
    p.locator('.page-slot[data-page="1"] .text-layer').getByText("Slide 3"),
  ).toBeInViewport();
  await expect(p.locator('.page-slot[data-page="1"] .annot-note')).toBeInViewport({ ratio: 0.95 });
  if (process.env.VELLUM_EVIDENCE && ["wc", "wc-chromium"].includes(info.project.name))
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2443.png` });
});
