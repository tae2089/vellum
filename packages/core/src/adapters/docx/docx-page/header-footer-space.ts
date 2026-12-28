import {
  type DocxHeaderFooterSet,
  resolveHeaderFooterEntryForPage,
} from "../docx-header-footer.js";
import type { DocxLayoutPage } from "../docx-layout-types.js";
import type { DocxPageSetup, DocxParsedDocument } from "../docx-types.js";
import { reservePicture } from "./header/floating.js";
import { headerBlocksHeight, headerKind } from "./header/measured-height.js";
import { headerFooterHeight, headerPictures, shownHeaderHeight } from "./header-footer-lines.js";

export const HEADER_FOOTER_LINE_HEIGHT = 12;

/** Word's distance of a header or footer from the page edge when the section states none. */
const DEFAULT_DISTANCE = 36;

export function headerTop(setup: DocxPageSetup): number {
  return setup.headerDistance ?? DEFAULT_DISTANCE;
}

export function footerTop(pageHeight: number, setup: DocxPageSetup, height: number): number {
  return pageHeight - (setup.footerDistance ?? DEFAULT_DISTANCE) - height;
}

interface FlowState {
  current: DocxLayoutPage;
  pageSetup: DocxPageSetup;
  heightPt: number;
  marginTop: number;
  bottomLimit: number;
  noteSpace: { reserved: number };
}

type Side = "headers" | "footers";

function sideOf(doc: DocxParsedDocument, page: DocxLayoutPage, side: Side) {
  const set: DocxHeaderFooterSet | undefined = page.pageSetup?.[side] ?? doc[side];
  const fallback = (side === "headers" ? doc.headerText : doc.footerText) ?? "";
  const pageNo = page.displayPageNumber ?? page.pageIndex + 1;
  const sectionPage = page.sectionPageNumber ?? pageNo;
  // The total page count only changes digits, never the number of lines.
  const { text } = resolveHeaderFooterEntryForPage(set, fallback, pageNo, pageNo, sectionPage);
  return { text, blocks: set?.blocks?.[headerKind(set, pageNo, sectionPage)] };
}

/** The room a header or footer takes: what Word lays out, but never less than is drawn. */
export function sideHeight(
  doc: DocxParsedDocument,
  page: DocxLayoutPage,
  side: Side,
  setup: DocxPageSetup,
): number {
  const { text, blocks } = sideOf(doc, page, side);
  if (!blocks) return headerFooterHeight(text, setup);
  const height = headerBlocksHeight(blocks, setup, doc.addParagraphSpacing);
  return Math.max(height, shownHeaderHeight(text, setup));
}

/** Moves the body out of the way of a header or footer taller than its margin (#2512). */
export function reserveHeaderFooter(doc: DocxParsedDocument, st: FlowState): void {
  const page = st.current;
  const setup = page.pageSetup ?? st.pageSetup;
  const header = sideHeight(doc, page, "headers", setup);
  const footer = sideHeight(doc, page, "footers", setup);
  const top = header ? headerTop(setup) + header : 0;
  const bottom = footer ? st.heightPt - footerTop(st.heightPt, setup, footer) : 0;
  // A header cannot take more than half of the page, a footer more than a quarter.
  const marginTop = Math.max(st.pageSetup.marginTop, Math.min(top, st.heightPt / 2));
  const marginBottom = Math.max(st.pageSetup.marginBottom, Math.min(bottom, st.heightPt / 4));
  const moved = marginTop > setup.marginTop || marginBottom > setup.marginBottom;
  page.bodyMargins = moved ? { marginTop, marginBottom } : undefined;
  st.marginTop = marginTop;
  st.bottomLimit = st.heightPt - marginBottom - st.noteSpace.reserved;
  for (const picture of headerPictures(sideOf(doc, page, "headers").text, setup)) {
    reservePicture(page, setup, headerTop(setup) + picture.y, picture.image, picture.anchor);
  }
}
