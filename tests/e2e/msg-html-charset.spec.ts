import { expect, test } from "@playwright/test";
import {
  buildSyntheticMsg,
  encodeUtf16LeZ,
} from "../../packages/core/tests/helpers/synthetic-msg.js";
import { replaceDocument } from "./replace-document";

test("#4130 MSG uses the real HTML charset rather than commented or data attributes", async ({
  page,
}) => {
  const html =
    "<html><head><!-- <meta charset=windows-1252> -->" +
    '<meta title="A > B" data-charset="euc-kr" charset="utf-8">' +
    "</head><body><p>회의록을 확인해 주세요.</p></body></html>";
  const message = buildSyntheticMsg([
    { name: "__substg1.0_0037001F", data: encodeUtf16LeZ("프로젝트 회의") },
    { name: "__substg1.0_10130102", data: new TextEncoder().encode(html) },
  ]);

  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "review.msg",
    mimeType: "application/vnd.ms-outlook",
    buffer: Buffer.from(message),
  });
  await expect(viewer.locator(".text-layer").first()).toContainText("회의록을 확인해 주세요.");
});
