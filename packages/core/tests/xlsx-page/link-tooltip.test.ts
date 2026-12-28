import { expect, test } from "vitest";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { anchored, linkedBook } from "./link-fixtures.js";

test("worksheet author tooltip reaches the page link without changing its destination #2952", async () => {
  const adapter = new XlsxDocumentAdapter();
  await adapter.load(
    { bytes: linkedBook('tooltip="업데이트 &amp; Review"'), fileName: "link.xlsx", mimeType: "" },
    {},
  );
  const [link] = await adapter.getPageLinks(0);
  expect(link).toMatchObject({ tooltip: "업데이트 & Review", uri: anchored, destPageIndex: null });
});
