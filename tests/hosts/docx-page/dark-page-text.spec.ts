import { expect, type Page, test } from "@playwright/test";
import { anchor, emu, openFloats, spans } from "./float-fixture";

/** The brightest red value painted in a box of page points. */
function brightest(p: Page, area: { x: number; y: number; width: number; height: number }) {
  return p
    .locator('.page-slot[data-page="0"] canvas')
    .first()
    .evaluate((canvas: HTMLCanvasElement, box) => {
      const scale = canvas.width / 595;
      const data = canvas
        .getContext("2d")
        ?.getImageData(box.x * scale, box.y * scale, box.width * scale, box.height * scale).data;
      let max = 0;
      for (let i = 0; data && i < data.length; i += 4) max = Math.max(max, data[i] ?? 0);
      return max;
    }, area);
}

test("#3442 DOCX text box and footnote on a black page are readable", async ({ page: p }) => {
  const box =
    "<wps:wsp><wps:spPr><a:prstGeom prst='rect'/></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>boxed</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>";
  const note =
    '<w:footnotes><w:footnote w:id="1"><w:p><w:r><w:t>footword</w:t></w:r></w:p></w:footnote></w:footnotes>';
  const body = `<w:p>${anchor(box, {})}<w:r><w:footnoteReference w:id="1"/></w:r></w:p>`;
  await openFloats(p, body, {
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:background w:color="000000"/><w:body>${body}</w:body></w:document>`,
    "word/settings.xml":
      '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:displayBackgroundShape/></w:settings>',
    "word/footnotes.xml": note,
  });
  for (const word of ["boxed", "footword"]) {
    await expect.poll(async () => (await spans(p)).some((s) => s.text.includes(word))).toBe(true);
    const found = (await spans(p)).find((s) => s.text.includes(word));
    if (!found) throw new Error(word);
    await expect.poll(() => brightest(p, found)).toBeGreaterThan(200);
  }
});

test("preserves the explicitly chosen default-like color in DOCX text and text boxes #4099", async ({
  page: p,
}) => {
  const colored = (text: string, color: string) =>
    `<w:p><w:r><w:rPr><w:color w:val="${color}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const box = `<wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent>${colored("Explicit box", "111827")}${colored("Automatic box", "auto")}</w:txbxContent></wps:txbx></wps:wsp>`;
  const body = `${colored("Explicit body", "111827")}${colored("Automatic body", "auto")}<w:p>${anchor(box, { width: 160, height: 80, vertical: `<wp:positionV relativeFrom="page"><wp:posOffset>${emu(145)}</wp:posOffset></wp:positionV>` })}</w:p>`;
  await openFloats(p, body, {
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:background w:color="000000"/><w:body>${body}</w:body></w:document>`,
    "word/settings.xml":
      '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:displayBackgroundShape/></w:settings>',
  });
  for (const [word, explicit] of [
    ["Explicit body", true],
    ["Automatic body", false],
    ["Explicit box", true],
    ["Automatic box", false],
  ] as const) {
    await expect
      .poll(async () => (await spans(p)).some((span) => span.text.includes(word)))
      .toBe(true);
    const found = (await spans(p)).find((span) => span.text.includes(word));
    if (!found) throw new Error(word);
    if (explicit) {
      await expect.poll(() => brightest(p, found)).toBeLessThan(70);
      await expect.poll(() => brightest(p, found)).toBeGreaterThan(7);
    } else {
      await expect.poll(() => brightest(p, found)).toBeGreaterThan(200);
    }
  }
});
