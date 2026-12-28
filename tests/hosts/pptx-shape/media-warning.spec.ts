import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#2831 keeps the media poster and says playback is unsupported", async ({ page }, info) => {
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing fixture canvas");
    ctx.fillStyle = "#c00000";
    ctx.fillRect(0, 0, 8, 8);
    return c.toDataURL().split(",")[1] ?? "";
  });
  const xml =
    '<p:pic><p:nvPicPr><p:nvPr><a:videoFile r:link="video"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="poster"/></p:blipFill><p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="1524000" cy="1016000"/></a:xfrm></p:spPr></p:pic>';
  const canvas = await openSlide(page, xml, {
    "ppt/media/poster.png": Buffer.from(png, "base64"),
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="poster" Target="../media/poster.png"/><Relationship Id="video" Target="../media/video.mp4"/></Relationships>',
    ),
  });
  await page.getByTestId("document-warnings-toggle").click();
  await expect(page.getByText(/contains video or audio that cannot be played/i)).toBeVisible();
  expect(await canvas.evaluate(pixels, [[100, 80]])).toEqual([[192, 0, 0, 255]]);
  await captureSlide(page, info, 2831);
});
