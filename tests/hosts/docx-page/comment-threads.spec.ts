import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { comments } from "../edit-fixture";
import { openFloats } from "./float-fixture";

test("#2720 DOCX comment replies group under a resolved comment", async ({ page: p }, info) => {
  const comment = (id: number, para: string, text: string) =>
    `<w:comment w:id="${id}" w:author="A${id}"><w:p w14:paraId="${para}"><w:r><w:t>${text}</w:t></w:r></w:p></w:comment>`;
  await openFloats(p, "<w:p><w:r><w:t>body</w:t></w:r></w:p>", {
    "word/comments.xml": `<w:comments>${comment(0, "0A", "question")}${comment(1, "0B", "answer")}</w:comments>`,
    "word/commentsExtended.xml":
      '<w15:commentsEx><w15:commentEx w15:paraId="0A" w15:done="1"/><w15:commentEx w15:paraId="0B" w15:paraIdParent="0A"/></w15:commentsEx>',
  });
  await comments(p);
  await expect(p.locator(".review-reply")).toContainText("answer");
  await expect(p.locator("[data-action=set-status]").first()).toHaveValue("completed");
  await captureTable(p, info, 2720);
});
