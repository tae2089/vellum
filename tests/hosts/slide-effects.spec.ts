import { expect, test } from "@playwright/test";
import { transform } from "./pptx-shape-fixture";
import { fill, openSlide } from "./pptx-table-fixture";

test("PPTX small caps, wave, double underline, colored underline, gradient and outlined text #2455", async ({
  page: p,
}, info) => {
  await p.addInitScript(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const { fillText, strokeText, quadraticCurveTo, fillRect } = proto;
    proto.fillText = function (text, x, y, max) {
      const data = this.canvas.dataset;
      if (text === "A" || text === "BC")
        data[text.toLowerCase()] = String(
          Number.parseFloat(this.font.match(/([0-9.]+)px/)?.[1] ?? "0"),
        );
      if (text === "Outline") data.filled = "yes";
      if (text === "Gradient" && typeof this.fillStyle !== "string") data.gradient = "yes";
      fillText.call(this, text, x, y, max);
    };
    proto.strokeText = function (text, x, y, max) {
      if (text === "Outline") this.canvas.dataset.outline = String(this.strokeStyle);
      strokeText.call(this, text, x, y, max);
    };
    proto.quadraticCurveTo = function (...args) {
      if (this.strokeStyle === "#00ff00") this.canvas.dataset.wave = "yes";
      quadraticCurveTo.call(this, ...args);
    };
    proto.fillRect = function (x, y, w, h) {
      if (this.fillStyle === "#ff00ff")
        this.canvas.dataset.rules = `${this.canvas.dataset.rules ?? ""}${y},`;
      fillRect.call(this, x, y, w, h);
    };
  });
  const gradient =
    '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>';
  const rows = [
    ["Abc", 'cap="small"', ""],
    ["Wave", 'u="wavy"', `<a:uFill>${fill("00FF00")}</a:uFill>`],
    ["Double", 'u="dbl"', `<a:uFill>${fill("FF00FF")}</a:uFill>`],
    ["Gradient", "", gradient],
    ["Outline", "", `<a:noFill/><a:ln w="12700">${fill("FF0000")}</a:ln>`],
  ];
  const content = rows
    .map(
      ([text, attr, props], i) =>
        `<p:sp><p:spPr>${transform(40, 25 + i * 70, 560, 64)}</p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="3600" ${attr}>${props}</a:rPr><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`,
    )
    .join("");
  const canvas = await openSlide(p, content);
  const data = await canvas.evaluate((el: HTMLCanvasElement) => ({ ...el.dataset }));
  expect(data).toMatchObject({
    a: "36",
    bc: "28.8",
    outline: "#ff0000",
    wave: "yes",
    gradient: "yes",
  });
  expect(data.filled).toBeUndefined();
  expect(new Set(data.rules?.split(",").filter(Boolean)).size).toBe(2);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2455.png` });
});
