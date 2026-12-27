import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

function linkedDeck() {
  const ids = [1, 2];
  const shape = (y: number) =>
    `<a:xfrm><a:off x="508000" y="${12700 * y}"/><a:ext cx="3302000" cy="889000"/></a:xfrm>`;
  const files: Record<string, string> = {
    "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${ids.map((i) => `<p:sldId id="${255 + i}" r:id="r${i}"/>`).join("")}</p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships>${ids.map((i) => `<Relationship Id="r${i}" Target="slides/slide${i}.xml"/>`).join("")}</Relationships>`,
    "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="1" name="Shape"><a:hlinkClick r:id="shape"/></p:cNvPr></p:nvSpPr><p:spPr>${shape(40)}<a:solidFill><a:srgbClr val="CDF5ED"/></a:solidFill></p:spPr><p:txBody><a:p><a:r><a:t>Shape link</a:t></a:r></a:p></p:txBody></p:sp>
    <p:pic><p:nvPicPr><p:cNvPr id="2" name="Picture"><a:hlinkClick r:id="jump" action="ppaction://hlinksldjump"/></p:cNvPr></p:nvPicPr><p:blipFill><a:blip r:embed="img"/></p:blipFill><p:spPr>${shape(150)}</p:spPr></p:pic>
    <p:graphicFrame><p:xfrm><a:off x="508000" y="3302000"/><a:ext cx="3302000" cy="889000"/></p:xfrm><a:graphic><a:graphicData><a:tbl>
    <a:tblGrid><a:gridCol w="3302000"/></a:tblGrid>
    <a:tr h="889000"><a:tc><a:txBody><a:p><a:r><a:t>Plain </a:t></a:r><a:r><a:rPr><a:hlinkClick r:id="cell"/></a:rPr><a:t>Cell link</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>`,
    "ppt/slides/slide2.xml": `<p:sld><p:cSld><p:spTree><p:sp><p:spPr>${shape(30)}</p:spPr><p:txBody><a:p><a:r><a:t>Destination</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": `<Relationships>
    <Relationship Id="img" Target="../media/image.png"/>
    <Relationship Id="shape" Target="https://example.com/shape" TargetMode="External"/>
    <Relationship Id="cell" Target="https://example.com/cell" TargetMode="External"/>
    <Relationship Id="jump" Target="slide2.xml"/></Relationships>`,
  };
  return {
    name: "links.pptx",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    buffer: Buffer.from(
      buildStoredZip([
        ...Object.entries(files).map(([name, body]) => ({
          name,
          data: new TextEncoder().encode(body),
        })),
        {
          name: "ppt/media/image.png",
          data: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "base64",
          ),
        },
      ]),
    ),
  };
}
test("PPTX shape, picture and table run links navigate #2441", async ({ page: p }, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(linkedDeck());
  const viewer = p.locator("vellum-viewer");
  await expect(viewer.locator(".pdf-link")).toHaveCount(3);
  const clicked = await viewer.evaluateHandle((el) => {
    const uris: string[] = [];
    el.addEventListener("vellum-external-link", (event) => {
      event.preventDefault();
      uris.push((event as CustomEvent).detail.uri);
    });
    return uris;
  });
  for (const name of ["shape", "cell"]) {
    const link = viewer.locator(`a.pdf-link[href="https://example.com/${name}"]`);
    await link.click();
  }
  expect(await clicked.jsonValue()).toEqual([
    "https://example.com/shape",
    "https://example.com/cell",
  ]);
  await clicked.dispose();
  if (process.env.VELLUM_EVIDENCE && ["wc", "wc-chromium"].includes(info.project.name))
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2441.png` });
  await viewer.locator("button.pdf-link").click();
  await expect(p.locator(".page-input")).toHaveValue("2");
  await expect(
    viewer.locator('.page-slot[data-page="1"] .text-layer').getByText("Destination"),
  ).toBeInViewport();
});
