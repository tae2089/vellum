import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#3379 paints the embedded background image from the slide master's linked theme", async ({
  page,
}, info) => {
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    ctx.fillStyle = "#11aa66";
    ctx.fillRect(0, 0, 16, 32);
    ctx.fillStyle = "#e08822";
    ctx.fillRect(16, 0, 16, 32);
    return canvas.toDataURL().split(",")[1] ?? "";
  });
  const theme = (fill: string) =>
    Buffer.from(
      `<a:theme><a:themeElements><a:fmtScheme><a:bgFillStyleLst>${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
    );
  const files = {
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="layout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="image" Target="../media/not-present.png"/></Relationships>',
    ),
    "ppt/slideLayouts/slideLayout1.xml": Buffer.from("<p:sldLayout/>"),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="master" Target="../slideMasters/slideMaster1.xml"/></Relationships>',
    ),
    "ppt/slideMasters/slideMaster1.xml": Buffer.from("<p:sldMaster/>"),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="theme" Target="../theme/theme2.xml"/></Relationships>',
    ),
    "ppt/theme/theme1.xml": theme('<a:solidFill><a:srgbClr val="550088"/></a:solidFill>'),
    "ppt/theme/theme2.xml": theme(
      '<a:blipFill><a:blip r:embed="image"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>',
    ),
    "ppt/theme/_rels/theme2.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="image" Target="../media/theme.png"/></Relationships>',
    ),
    "ppt/media/theme.png": Buffer.from(image, "base64"),
  };
  const canvas = await openSlide(
    page,
    "",
    files,
    '<p:bg><p:bgRef idx="1001"><a:srgbClr val="113388"/></p:bgRef></p:bg>',
  );
  expect(
    await canvas.evaluate(pixels, [
      [175, 170],
      [525, 170],
    ]),
  ).toEqual([
    [17, 170, 102, 255],
    [224, 136, 34, 255],
  ]);
  await captureSlide(page, info, 3379);
});
