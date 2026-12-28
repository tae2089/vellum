import { DocxDocumentAdapter } from "../../../packages/core/src/adapters/docx/docx-adapter.js";

/** Loads DOCX bytes and returns the PDF the adapter saves, as the public SDK does. */
export async function exportDocx(bytes: number[]) {
  const adapter = new DocxDocumentAdapter();
  await adapter.load({ bytes: new Uint8Array(bytes), fileName: "a.docx" }, {});
  return Array.from(await adapter.saveDocument({ format: "pdf" }));
}
