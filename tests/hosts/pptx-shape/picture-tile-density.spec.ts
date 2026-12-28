import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

// Synthetic 96x96 four-color PNG, with the pHYs chunk present only in the first byte stream.
const pngData =
  "AAAAwElEQVR4nO3QUQ2DABBAMaxMAwrmaHyhAQlTggl8zMZccC+hSRV0Wfcr5fddU5bxEUGCBAkKGR8RJEiQoBBBggQJEiRIkCBBEeMjggQJEhQiSJAgQYIECRIkKGJ8RJAgQYJCBAkSJEiQIEGCBEWMjwgSJOjWoM95pLzeW4ogQYIECRIkSJCgiPERQYIECQoRJEiQIEGCBAkSFDE+IkiQIEEhggQJEiRIkCBBgiLGRwQJEiQoRJAgQYIECRIk6KlBf3dKDv5FYNzQAAAAAElFTkSuQmCC";
const png = (phys: string) =>
  Buffer.from(`iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBv${phys}${pngData}`, "base64");

test("#3458 192 DPI produces four tiles along a 144pt box, but ordinary images still use 96 DPI", async ({
  page,
}, info) => {
  const tile = (id: string) =>
    `<a:blipFill><a:blip r:embed="${id}"/><a:tile algn="tl"/></a:blipFill>`;
  const canvas = await openSlide(
    page,
    shape(40, 40, tile("dense"), "rect", 144, 144) +
      shape(230, 40, tile("plain"), "rect", 144, 144),
    {
      "ppt/media/dense.png": png("AAAACXBIWXMAAB2HAAAdhwGP5fFl"),
      "ppt/media/plain.png": png(""),
      "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
        '<Relationships><Relationship Id="dense" Target="../media/dense.png"/><Relationship Id="plain" Target="../media/plain.png"/></Relationships>',
      ),
    },
  );
  const blue = [51, 119, 204, 255];
  const gold = [231, 153, 51, 255];
  expect(
    await canvas.evaluate(pixels, [
      [46, 46],
      [64, 46],
      [82, 46],
      [100, 46],
      [236, 46],
      [254, 46],
      [272, 46],
      [290, 46],
    ]),
  ).toEqual([blue, gold, blue, gold, blue, blue, gold, gold]);
  await captureSlide(page, info, 3458);
});
