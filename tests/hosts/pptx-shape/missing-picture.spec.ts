import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#2830 PPTX linked-only and missing pictures keep their frame and warn", async ({
  page,
}, info) => {
  const pic = (x: number, attr: string, label: string) =>
    `<p:pic><p:nvPicPr><p:cNvPr id="${x}" name="${label}"/></p:nvPicPr><p:blipFill><a:blip ${attr}/></p:blipFill><p:spPr><a:xfrm><a:off x="${x * 12700}" y="508000"/><a:ext cx="2032000" cy="1016000"/></a:xfrm></p:spPr></p:pic>`;
  const fetched: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("example.invalid")) fetched.push(request.url());
  });
  const canvas = await openSlide(
    page,
    pic(40, 'r:link="external"', "Linked image") + pic(240, 'r:embed="missing"', "Missing image"),
    {
      "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
        '<Relationships><Relationship Id="external" TargetMode="External" Target="https://example.invalid/remote.png"/></Relationships>',
      ),
    },
  );
  await page.getByTestId("document-warnings-toggle").click();
  await expect(page.getByText(/Missing embedded image:.*Linked image/i)).toBeVisible();
  await expect(page.getByText(/Missing embedded image:.*Missing image/i)).toBeVisible();
  expect(
    await canvas.evaluate(pixels, [
      [60, 60],
      [260, 60],
      [425, 60],
    ]),
  ).toEqual([
    [241, 245, 249, 255],
    [241, 245, 249, 255],
    [255, 255, 255, 255],
  ]);
  expect(fetched).toEqual([]);
  await captureSlide(page, info, 2830);
});
