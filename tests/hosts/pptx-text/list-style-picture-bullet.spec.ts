import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";
import { png } from "./png";

test("PPTX shape list style picture bullet is drawn #3455", async ({ page: p }, info) => {
  const lst =
    '<a:lvl1pPr marL="457200" indent="-457200"><a:buBlip><a:blip r:embed="rId9"/></a:buBlip></a:lvl1pPr>';
  const canvas = await openSlide(p, textBox(40, 40, 400, 60, para(run("HHHH")), lst), {
    "ppt/slides/_rels/slide1.xml.rels":
      '<Relationships><Relationship Id="rId9" Type="x/image" Target="../media/dot.png"/></Relationships>',
    "ppt/media/dot.png": png(32, () => [255, 0, 255, 255]),
  });
  await captureSlide(p, info, 3455);
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width / 4, c.height / 3).data;
        let count = 0;
        for (let i = 0; i < (data?.length ?? 0); i += 4) {
          if ((data?.[i] ?? 0) > 200 && (data?.[i + 1] ?? 255) < 80 && (data?.[i + 2] ?? 0) > 200) {
            count += 1;
          }
        }
        return count;
      }),
    )
    .toBeGreaterThan(60);
  expect((await ink(canvas, [40, 40, 400, 60])).count).toBeGreaterThan(0);
});
