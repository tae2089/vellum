import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { anchor, openFloats, spans, words } from "./float-fixture";

const chart = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>5</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;

test("#2549 DOCX floating chart keeps its place and wraps text", async ({ page: p }, info) => {
  const box = anchor('<c:chart r:id="ch"/>', {
    width: 180,
    height: 90,
    horizontal: '<wp:positionH relativeFrom="margin"><wp:align>right</wp:align></wp:positionH>',
    wrap: '<wp:wrapSquare wrapText="bothSides"/>',
  });
  await openFloats(p, `<w:p>${box}<w:r><w:t>${words(200)}</w:t></w:r></w:p>`, {
    "word/_rels/document.xml.rels":
      '<Relationships><Relationship Id="ch" Type="chart" Target="charts/chart1.xml"/></Relationships>',
    "word/charts/chart1.xml": chart,
  });
  const rows = (await spans(p)).filter((s) => s.text.startsWith("word") && s.y < 54 + 80);
  expect(rows[0]?.y).toBeLessThan(60);
  for (const row of rows) expect(row.x + row.width).toBeLessThan(595 - 54 - 180 + 1);
  await captureTable(p, info, 2549);
});
