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

/** A 100×60pt square-wrapped picture, centered in the column unless `offset` (pt) is given. */
export function floatingImage(options: {
  wrapText?: "bothSides" | "left" | "right" | "largest";
  offset?: number;
}): DocxParsedDocument["blocks"][number] {
  return {
    kind: "image",
    mediaPath: "word/media/a.png",
    widthPt: 100,
    heightPt: 60,
    floating: true,
    anchor: {
      relative: "column",
      align: options.offset === undefined ? "center" : "offset",
      offset: options.offset ?? 0,
      wrap: "square",
      behind: false,
      left: 6,
      right: 6,
      top: 0,
      bottom: 0,
      ...(options.wrapText ? { wrapText: options.wrapText } : {}),
    },
  };
}
