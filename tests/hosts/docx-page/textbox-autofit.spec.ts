import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats, spans } from "./float-fixture";

test("#2594 DOCX auto-fit text box shows all of its text", async ({ page: p }, info) => {
  const content = Array.from(
    { length: 6 },
    (_, i) => `<w:p><w:r><w:t>inside${i}</w:t></w:r></w:p>`,
  ).join("");
  const box = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(150)}" cy="${emu(30)}"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:ln><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></wps:spPr><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr><a:spAutoFit/></wps:bodyPr></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  await openFloats(p, `${box}<w:p><w:r><w:t>after</w:t></w:r></w:p>`);
  const found = await spans(p);
  const last = found.find((s) => s.text === "inside5");
  expect(found.find((s) => s.text === "after")?.y).toBeGreaterThan((last?.y ?? 0) + 10);
  // Dark ink of the last line is on the canvas, not clipped away.
  const inked = await p
    .locator('.page-slot[data-page="0"] canvas')
    .first()
    .evaluate(
      (c: HTMLCanvasElement, y) => {
        const data = c
          .getContext("2d")
          ?.getImageData(
            (c.width * 62) / 595,
            (c.height * y) / 842,
            (c.width * 60) / 595,
            (c.height * 10) / 842,
          ).data;
        return Array.from(data ?? []).filter((v, i) => i % 4 === 0 && v < 120).length;
      },
      (last?.y ?? 0) + 3,
    );
  expect(inked).toBeGreaterThan(10);
  await captureTable(p, info, 2594);
});
