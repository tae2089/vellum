import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openDocxParts } from "./paint-fixture";

test("DOCX gives links an authored description for hover and accessibility #2952", async ({
  page,
}, info) => {
  const uri = "https://example.org/help";
  const label = "Read the help guide";
  await openDocxParts(
    page,
    `<w:p><w:hyperlink r:id="rLink" w:tooltip="${label}"><w:r><w:t>Help</w:t></w:r></w:hyperlink></w:p><w:p><w:hyperlink r:id="rLink"><w:r><w:t>Fallback</w:t></w:r></w:hyperlink></w:p>`,
    {
      "word/_rels/document.xml.rels": `<Relationships><Relationship Id="rLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${uri}" TargetMode="External"/></Relationships>`,
    },
  );
  const described = page.getByRole("link", { name: label, exact: true });
  await expect(described).toBeVisible();
  await expect(described).toHaveAttribute("title", label);
  await expect(described).toHaveAttribute("href", uri);
  await expect(page.getByRole("link", { name: uri, exact: true })).toHaveAttribute("title", uri);
  await captureTable(page, info, 2952);
});
