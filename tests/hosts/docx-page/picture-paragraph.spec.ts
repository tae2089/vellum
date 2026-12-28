import { expect, type Page, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { emu, openFloats } from "./float-fixture";

const picture = (props: string) =>
  `<w:p><w:pPr>${props}</w:pPr><w:r><w:drawing><wp:inline><wp:extent cx="${emu(100)}" cy="${emu(50)}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="img"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

const color = (p: Page, page: number, x: number, y: number) =>
  p
    .locator(`.page-slot[data-page="${page}"] canvas`)
    .first()
    .evaluate(
      (c: HTMLCanvasElement, [px, py]) => {
        const d = c
          .getContext("2d")
          ?.getImageData((c.width * px) / 595, (c.height * py) / 842, 1, 1).data;
        if (!d) return "";
        if (d[0] > 180 && d[1] < 80) return "picture";
        return d[2] < 100 && d[0] > 200 ? "shading" : "paper";
      },
      [x, y],
    );

test("#2862 #2868 DOCX picture paragraphs keep their formatting", async ({ page: p }, info) => {
  const indented = picture(
    '<w:ind w:left="1440"/><w:spacing w:before="800"/><w:shd w:fill="FFFF00"/>',
  );
  const caption = "<w:p><w:r><w:t>end</w:t></w:r></w:p>";
  await openFloats(p, `${caption}${indented}${picture("<w:pageBreakBefore/>")}`);
  // 54pt margin, one caption line, 72pt indent and 40pt space before; the shading lies beside the picture.
  await expect.poll(() => color(p, 0, 130, 130)).toBe("picture");
  expect(await color(p, 0, 80, 130)).toBe("paper");
  expect(await color(p, 0, 300, 130)).toBe("shading");
  await captureTable(p, info, 2862);
  await button(p, "Page 2").click();
  await expect.poll(() => color(p, 1, 80, 70)).toBe("picture");
});
