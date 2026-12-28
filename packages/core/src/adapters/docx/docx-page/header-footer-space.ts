import { resolveHeaderFooterEntryForPage } from "../docx-header-footer.js";
import type { DocxLayoutPage } from "../docx-layout-types.js";
import type { DocxPageSetup, DocxParsedDocument } from "../docx-types.js";
import { reservePicture } from "./header/floating.js";
import { headerFooterHeight, headerPictures } from "./header-footer-lines.js";

export const HEADER_FOOTER_LINE_HEIGHT = 12;

export function headerTop(setup: DocxPageSetup): number {
  return Math.max(16, setup.marginTop * 0.4);
}

export function footerTop(pageHeight: number, setup: DocxPageSetup, height: number): number {
  const last = pageHeight - Math.max(24, setup.marginBottom * 0.5);
  return last - Math.max(0, height - HEADER_FOOTER_LINE_HEIGHT);
}

interface FlowState {
  current: DocxLayoutPage;
  pageSetup: DocxPageSetup;
  heightPt: number;
  marginTop: number;
  bottomLimit: number;
  noteSpace: { reserved: number };
}

function contentTemplate(
  doc: DocxParsedDocument,
  page: DocxLayoutPage,
  side: "headers" | "footers",
) {
  const set = page.pageSetup?.[side] ?? doc[side];
  const fallback = (side === "headers" ? doc.headerText : doc.footerText) ?? "";
  const pageNo = page.displayPageNumber ?? page.pageIndex + 1;
  // The total page count only changes digits, never the number of lines.
  const { text } = resolveHeaderFooterEntryForPage(
    set,
    fallback,
    pageNo,
    pageNo,
    page.sectionPageNumber ?? pageNo,
  );
  return text;
}

/** Moves the body out of the way of a header or footer taller than its margin (#2512). */
export function reserveHeaderFooter(doc: DocxParsedDocument, st: FlowState): void {
  const page = st.current;
  const setup = page.pageSetup ?? st.pageSetup;
  const headerText = contentTemplate(doc, page, "headers");
  const header = headerFooterHeight(headerText, setup);
  const footer = headerFooterHeight(contentTemplate(doc, page, "footers"), setup);
  const top = header ? headerTop(setup) + header : 0;
  const bottom = footer ? st.heightPt - footerTop(st.heightPt, setup, footer) : 0;
  // A header cannot take more than half of the page, a footer more than a quarter.
  const marginTop = Math.max(st.pageSetup.marginTop, Math.min(top, st.heightPt / 2));
  const marginBottom = Math.max(st.pageSetup.marginBottom, Math.min(bottom, st.heightPt / 4));
  const moved = marginTop > setup.marginTop || marginBottom > setup.marginBottom;
  page.bodyMargins = moved ? { marginTop, marginBottom } : undefined;
  st.marginTop = marginTop;
  st.bottomLimit = st.heightPt - marginBottom - st.noteSpace.reserved;
  for (const picture of headerPictures(headerText, setup)) {
    reservePicture(page, setup, headerTop(setup) + picture.y, picture.image, picture.anchor);
  }
}
