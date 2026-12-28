import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { spans } from "./float-fixture";

test("#2927 DOCX frames follow xAlign, yAlign and fit their text", async ({ page: p }, info) => {
  const framed = (attrs: string, text: string) =>
    `<w:p><w:pPr><w:framePr ${attrs} w:wrap="around"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  await openTable(
    p,
    [
      framed('w:w="2400" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"', "righted"),
      framed('w:vAnchor="page" w:hAnchor="page" w:x="7000" w:y="3000"', "auto"),
      framed(
        'w:w="2400" w:vAnchor="page" w:hAnchor="page" w:xAlign="center" w:yAlign="bottom"',
        "bottom",
      ),
      paragraph("body"),
    ].join(""),
  );
  const found = Object.fromEntries((await spans(p)).map((s) => [s.text, s]));
  expect(found.righted?.x).toBeCloseTo(595 - 54 - 120, 0);
  expect(found.auto?.x).toBeCloseTo(350, 0);
  expect(found.bottom?.x).toBeCloseTo((595 - 120) / 2, 0);
  expect(found.bottom?.y).toBeGreaterThan(810);
  await captureTable(p, info, 2927);
});
