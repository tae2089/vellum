import { expect, test } from "@playwright/test";
import { fixtureWorkbookBytes } from "../../../packages/core/tests/xlsx-workbook-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("users can click a hyperlink range even when no worksheet cells are stored there #2866", async ({
  page: p,
}, info) => {
  await p.goto("/");
  const buffer = Buffer.from(
    fixtureWorkbookBytes([
      {
        name: "Source",
        rows: [["Blank B5 and C5 link"]],
        tail: '<hyperlinks><hyperlink ref="B5:C5" location="Next!A1"/></hyperlinks>',
      },
      { name: "Next", rows: [["Destination"]] },
    ]),
  );
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "blank-links.xlsx", mimeType: "application/octet-stream", buffer });
  const cellLinks = p.getByRole("button", { name: "Go to page 2" });
  await expect(cellLinks).toHaveCount(2);
  await cellLinks.first().hover();
  await captureSheet(p, info, 2866);
  await cellLinks.first().click();
  await expect(p.getByRole("spinbutton", { name: "Page" })).toHaveValue("2");
});
