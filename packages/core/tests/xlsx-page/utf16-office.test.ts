import { expect, test } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { listZipEntries, readZipEntryText } from "../../src/adapters/office-zip.js";
import { utf16Text, xmlUtf16 } from "./utf16-fixture.js";

test.each([true, false])(
  "BOM-marked Office XML is decoded without changing ZIP filename decoding (LE=%s) #2469",
  async (le) => {
    const bytes = buildStoredZip([
      { name: "xl/한글.xml", data: xmlUtf16(`<display>${utf16Text}</display>`, le) },
    ]);
    const entry = listZipEntries(bytes)[0];
    expect(entry.name).toBe("xl/한글.xml");
    expect(await readZipEntryText(bytes, entry)).toContain(`<display>${utf16Text}</display>`);
  },
);
