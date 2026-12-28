import { expect, type Page } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";

/** A 4×4 crimson square. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGO4I2IDRwzEcQDxwxLBRAwpIgAAAABJRU5ErkJggg==";
const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

export const emu = (pt: number) => Math.round(pt * 12700);

export const anchor = (
  content: string,
  { width = 100, height = 60, horizontal = "", vertical = "", wrap = "<wp:wrapNone/>" },
) =>
  `<w:r><w:drawing><wp:anchor distL="76200" distR="76200" behindDoc="0">${horizontal || '<wp:positionH relativeFrom="column"><wp:align>left</wp:align></wp:positionH>'}${vertical}<wp:extent cx="${emu(width)}" cy="${emu(height)}"/>${wrap}<a:graphic><a:graphicData>${content}</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
export const picture = '<pic:pic><pic:blipFill><a:blip r:embed="img"/></pic:blipFill></pic:pic>';

/** Opens a DOCX with one crimson picture relationship. */
export async function openFloats(p: Page, body: string, parts: Record<string, string> = {}) {
  const xml: Record<string, string> = {
    "word/document.xml": `<w:document ${NS}><w:body>${body}</w:body></w:document>`,
    "word/_rels/document.xml.rels":
      '<Relationships><Relationship Id="img" Type="image" Target="media/dot.png"/></Relationships>',
    ...parts,
  };
  const entries = Object.entries(xml).map(([name, data]) => ({
    name,
    data: new TextEncoder().encode(data),
  }));
  entries.push({ name: "word/media/dot.png", data: new Uint8Array(Buffer.from(PNG, "base64")) });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "floats.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(buildStoredZip(entries)),
  });
  await expect(button(p, "Page 1")).toBeVisible();
  await expect(p.locator('.page-slot[data-page="0"] .text-layer span').first()).toBeAttached();
}

/** Text spans of page 1 in points of a default A4 page. */
export function spans(p: Page) {
  return p.locator('.page-slot[data-page="0"]').evaluate((slot) => {
    const outer = slot.getBoundingClientRect();
    const scale = 595 / outer.width;
    return [...slot.querySelectorAll(".text-layer span")].map((span) => {
      const box = span.getBoundingClientRect();
      return {
        text: span.textContent ?? "",
        x: (box.left - outer.left) * scale,
        y: (box.top - outer.top) * scale,
        width: box.width * scale,
        height: box.height * scale,
      };
    });
  });
}
export const words = (count: number) =>
  Array.from({ length: count }, (_, i) => `word${i}`).join(" ");
