import { DEFAULT_PAGE_SETUP, type DocxParsedDocument } from "../../src/adapters/docx/docx-types.js";

export function parsedDocx(
  paragraphs: string[],
  extra: Partial<DocxParsedDocument> = {},
): DocxParsedDocument {
  return {
    title: "t",
    pageSetup: DEFAULT_PAGE_SETUP,
    blocks: paragraphs.map((text) => ({
      kind: "paragraph",
      headingLevel: null,
      align: "left",
      indentLeft: 0,
      spaceBefore: 0,
      spaceAfter: 4,
      runs: [
        {
          text,
          style: {
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            fontSize: 11,
            color: "#000000",
            highlight: null,
            fontFamily: "sans-serif",
          },
        },
      ],
    })),
    headerText: "",
    footerText: "",
    media: new Map(),
    comments: [],
    ...extra,
  };
}
