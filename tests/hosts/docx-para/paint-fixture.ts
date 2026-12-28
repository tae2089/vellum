import { expect, type Page } from "@playwright/test";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";

export async function recordTextPaint(p: Page) {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (maxWidth === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, maxWidth);
      const transform = this.getTransform();
      const point = transform.transformPoint({ x, y });
      const color = typeof this.fillStyle === "string" ? this.fillStyle : "";
      const width = this.measureText(text).width * transform.a;
      const sample = JSON.stringify({
        text,
        x: point.x,
        y: point.y,
        color,
        font: this.font,
        width,
      });
      this.canvas.dataset.textPaint = `${this.canvas.dataset.textPaint ?? ""}${sample}\n`;
    };
  });
}

export async function readTextPaint(
  p: Page,
): Promise<{ text: string; x: number; y: number; color: string; font: string; width: number }[]> {
  const canvas = p.locator(".viewport canvas[data-text-paint]").first();
  await expect(canvas).toBeVisible();
  return ((await canvas.getAttribute("data-text-paint")) ?? "")
    .trim()
    .split("\n")
    .map((sample) => JSON.parse(sample));
}

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

export function openNumbering(p: Page, numbering: string, body: string) {
  return openDocxParts(p, body, {
    "word/numbering.xml": `<w:numbering xmlns:w="${ns}">${numbering}</w:numbering>`,
  });
}

export async function openDocxParts(p: Page, body: string, parts: Record<string, string>) {
  const files = {
    "word/document.xml": `<w:document xmlns:w="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`,
    ...parts,
  };
  const buffer = Buffer.from(
    buildStoredZip(
      Object.entries(files).map(([name, value]) => ({
        name,
        data: new TextEncoder().encode(value),
      })),
    ),
  );
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "numbering.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer,
  });
  await expect(button(p, "Page 1")).toBeVisible();
}

export const item = (id: number, level: number, label: string) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;

export const level = (index: number, format: string, marker: string, start = 1) =>
  `<w:lvl w:ilvl="${index}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${marker}"/></w:lvl>`;

export const definition = (id: number, levels: string) =>
  `<w:abstractNum w:abstractNumId="${id}">${levels}</w:abstractNum>`;

export const instance = (id: number, abstract = id, override = "") =>
  `<w:num w:numId="${id}"><w:abstractNumId w:val="${abstract}"/>${override}</w:num>`;
