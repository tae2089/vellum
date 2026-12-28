import { expect, test } from "vitest";
import {
  createEmptyDocxPage,
  pushLineArtifacts,
} from "../../src/adapters/docx/docx-layout-extras.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

test("#2943 registers links without duplicating text or bookmarks for repeated table headers", () => {
  const page = createEmptyDocxPage(1, 400, 600);
  const cursor = { value: 12 };
  const linkCounter = { value: 3 };
  const text = pushLineArtifacts(
    page,
    {
      x: 50,
      y: 70,
      width: 80,
      height: 20,
      align: "left",
      isRepeatedHeader: true,
      runs: [
        {
          text: "Header link",
          style: DEFAULT_RUN_STYLE,
          x: 0,
          width: 80,
          hyperlink: "#top",
          bookmarks: ["header"],
        },
      ],
    },
    cursor,
    linkCounter,
  );
  expect(text).toBe("");
  expect(cursor.value).toBe(12);
  expect(page.links).toMatchObject([{ uri: "#top", rect: { left: 0.125, width: 0.2 } }]);
  expect(page.spans).toEqual([]);
  expect(page.bookmarks).toBeUndefined();
});
