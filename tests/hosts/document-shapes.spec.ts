import { expect, test } from "@playwright/test";
import { drawingDocument, inlineDrawing, picture } from "./document-drawing";

const solid = '<a:solidFill><a:srgbClr val="FF00FF"/></a:solidFill>';
const gradient =
  '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>';
function shape(type: string, fill = solid, label = "", vertical = false) {
  const transform = type === "rightArrow" ? '<a:xfrm rot="2700000"/>' : "";
  const stroke = type === "line" ? `<a:ln w="50800">${solid}</a:ln>` : "";
  const text = label
    ? `<wps:txbx><w:txbxContent><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>${label}</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr vert="${vertical ? "eaVert" : "horz"}"/>`
    : "";
  return inlineDrawing(
    `<wps:wsp><wps:spPr>${transform}<a:prstGeom prst="${type}"/>${fill}${stroke}</wps:spPr>${text}</wps:wsp>`,
  );
}
test("DOCX preset shapes, rotation, gradients, centered and vertical labels #2433", async ({
  page: p,
}, info) => {
  await p.goto("/");
  const origin = inlineDrawing(picture(), '<a:hlinkClick r:id="link"/>');
  const body = [
    origin,
    shape("triangle"),
    shape("rightArrow"),
    shape("star5"),
    shape("line", ""),
    shape("wedgeRectCallout"),
    shape("rect", gradient),
    shape("rect", "", "HH"),
    shape("rect", "", "HHH", true),
  ]
    .map((s) => `<w:p><w:pPr><w:spacing w:after="120"/></w:pPr><w:r>${s}</w:r></w:p>`)
    .join("");
  const rels =
    '<Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://example.org/origin"/>';
  await p.locator("#file-picker").setInputFiles(await drawingDocument(p, body, rels));
  const link = p.locator(".link-layer a");
  await expect(link).toBeVisible();
  const box = await link.boundingBox();
  const canvas = p.locator(".page-slot canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate((el, box) => {
        if (!(el instanceof HTMLCanvasElement) || !box) return [];
        const ctx = el.getContext("2d");
        if (!ctx) return [];
        const rect = el.getBoundingClientRect(),
          scale = el.width / rect.width,
          pt = el.width / (11906 / 20);
        const pixels = ctx.getImageData(0, 0, el.width, el.height).data;
        // Each 54pt drawing is a paragraph with 6pt after it (#2862).
        const sample = (n: number, x: number, y: number) => {
          const px = Math.floor((box.x - rect.x + box.width / 2) * scale + (x - 27) * pt),
            py = Math.floor((box.y - rect.y + box.height / 2) * scale + (60 * n + y - 27) * pt);
          const start = (py * el.width + px) * 4;
          return pixels.subarray(start, start + 3);
        };
        const ink = (n: number, x: number, y: number) => sample(n, x, y)[1] < 50;
        function extents() {
          const horizontal: number[] = [],
            vertical: number[] = [];
          for (let i = 0; i < 54 * 54; i++) {
            const x = i % 54,
              y = Math.floor(i / 54);
            if (sample(7, x, y)[0] < 150) horizontal.push(x);
            if (sample(8, x, y)[0] < 150) vertical.push(y);
          }
          return { horizontal, vertical };
        }
        const { horizontal, vertical } = extents();
        return [
          ink(1, 27, 20) && !ink(1, 6, 5),
          ink(2, 10, 10) && !ink(2, 8, 31),
          ink(3, 27, 9) && !ink(3, 4, 42),
          ink(4, 27, 27) && !ink(4, 18, 36),
          ink(5, 19, 45) && !ink(5, 47, 48),
          sample(6, 5, 25)[0] > 180 && sample(6, 48, 25)[2] > 180,
          Math.abs((Math.min(...horizontal) + Math.max(...horizontal)) / 2 - 27) < 3,
          // Latin letters of an eaVert box lie on their side, in one line down the middle (#3414).
          Math.abs((Math.min(...vertical) + Math.max(...vertical)) / 2 - 27) < 3 &&
            Math.max(...vertical) - Math.min(...vertical) > 16,
        ];
      }, box),
    )
    .toEqual(Array(8).fill(true));
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2433.png` });
});
