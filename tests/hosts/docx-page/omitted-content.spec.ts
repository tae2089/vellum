import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openFloats, spans } from "./float-fixture";

const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;

test("#2662 #2488 DOCX omitted content is marked", async ({ page: p }, info) => {
  const art =
    '<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><dgm:relIds r:dm="a"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  await openFloats(p, `${text("one")}<w:p><w:subDoc r:id="sd"/></w:p>${art}${text("two")}`);
  const layer = p.locator('.page-slot[data-page="0"] .text-layer');
  await expect(layer).toContainText("[Unsupported subdocument]");
  await expect(layer).toContainText("[Unsupported SmartArt]");
  await captureTable(p, info, 2662);
  await captureTable(p, info, 2488);
});

test("#2489 DOCX embedded object preview", async ({ page: p }, info) => {
  const object =
    '<w:p><w:r><w:object><v:shape style="width:100pt;height:50pt"><v:imagedata r:id="img"/></v:shape></w:object></w:r></w:p>';
  await openFloats(p, `${text("before")}${object}${text("after")}`);
  const after = (await spans(p)).find((s) => s.text === "after");
  expect(after?.y).toBeGreaterThan(54 + 50);
  await captureTable(p, info, 2489);
});

test("#2652 DOCX equation paragraphs are aligned", async ({ page: p }, info) => {
  const math = (jc: string, value: string) =>
    `<w:p><m:oMathPara><m:oMathParaPr><m:jc m:val="${jc}"/></m:oMathParaPr><m:oMath><m:r><m:t>${value}</m:t></m:r></m:oMath></m:oMathPara></w:p>`;
  await openFloats(p, `${text("start")}${math("center", "mid")}${math("right", "end")}`);
  const found = Object.fromEntries((await spans(p)).map((s) => [s.text, s]));
  expect(found.mid?.x).toBeGreaterThan(250);
  expect(found.end?.x).toBeGreaterThan(500);
  await captureTable(p, info, 2652);
});
