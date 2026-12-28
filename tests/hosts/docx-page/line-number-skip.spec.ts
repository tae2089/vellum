import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";

test("#2930 DOCX line numbers skip suppressed paragraphs and frames", async ({ page: p }, info) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      // Line numbers are the only right-aligned text of this document.
      if (this.textAlign === "right" && this.canvas.isConnected)
        this.canvas.dataset.numbers = `${this.canvas.dataset.numbers ?? ""}${text}@${Math.round(y)} `;
      if (max === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, max);
    };
  });
  const props = (inner: string, text: string) =>
    `<w:p><w:pPr>${inner}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const body = [
    paragraph("first"),
    props("<w:suppressLineNumbers/>", "quiet"),
    props('<w:framePr w:w="2000" w:x="5000" w:hAnchor="margin" w:vAnchor="text"/>', "framed"),
    paragraph("second"),
  ].join("");
  const canvas = await openTable(
    p,
    `${body}<w:sectPr><w:lnNumType w:countBy="1" w:restart="newPage"/></w:sectPr>`,
  );
  const numbers = async () =>
    [...new Set(((await canvas.getAttribute("data-numbers")) ?? "").trim().split(" "))].map(
      (entry) => entry.split("@")[0],
    );
  await expect.poll(numbers).toEqual(["1", "2"]);
  await captureTable(p, info, 2930);
});
