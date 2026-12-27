import { expect, test } from "@playwright/test";
import { shape } from "./pptx-shape-fixture";
import { captureSlide, fill, openSlide } from "./pptx-table-fixture";

test("PPTX unsupported effects show a dismissible localized warning #2449", async ({
  page: p,
}, info) => {
  const effects = ["outerShdw", "innerShdw", "glow", "reflection", "softEdge"];
  const slide = effects
    .map((name, i) =>
      shape(
        20 + 135 * i,
        `${fill("FF8800")}<a:effectLst><a:${name} rad="25400" blurRad="25400"><a:srgbClr val="000000"/></a:${name}></a:effectLst>`,
        "ellipse",
        "",
        50,
        100,
        100,
      ),
    )
    .join("");
  await openSlide(p, slide);
  const banner = p.getByTestId("document-warnings-banner");
  await expect(banner).toBeVisible();
  await p.getByTestId("document-warnings-toggle").click();
  await expect(banner).toContainText("PPTX");
  await expect(banner).toContainText(/shadow|그림자/i);
  await captureSlide(p, info, 2449);
  await p.getByTestId("document-warnings-dismiss").click();
  await expect(banner).not.toBeVisible();
});
