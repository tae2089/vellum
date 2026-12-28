import { test } from "@playwright/test";
import { expectHeader, openWithHeader } from "./header-fixture";

test("#3408 DOCX header PAGE field without a saved result", async ({ page: p }) => {
  const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  const page = `${fld("begin")}<w:r><w:instrText> PAGE </w:instrText></w:r>${fld("end")}`;
  const body =
    '<w:p><w:r><w:t>one</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>';
  await openWithHeader(p, body, `<w:r><w:t>[</w:t></w:r>${page}<w:r><w:t>]</w:t></w:r>`);
  await expectHeader(p, 0, "HDR:[1]");
});
