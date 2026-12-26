import { VellumError } from "../errors.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

interface Destination {
  pageIndex: number;
  viaAction: boolean;
  view: string;
}

const views = ["", "XYZ", "Fit", "FitH", "FitV", "FitR", "FitB", "FitBH", "FitBV"];
const parameters = [0, 3, 0, 1, 1, 4, 0, 1, 1];

function coordinate(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) return "null";
  return String(Number(value.toFixed(5)));
}

// PDFium fpdf_doc.h. GetView writes up to four floats. XYZ also has three
// presence flags so a null coordinate can be distinguished from zero.
function destinationView(mod: PdfiumModule, dest: number, ptr: number) {
  if (!mod._FPDFDest_GetView) return "/Fit";
  const i = ptr >> 2;
  const mode = mod._FPDFDest_GetView(dest, ptr, ptr + 4);
  const count = mod.HEAP32[i];
  if (!views[mode] || count !== parameters[mode]) return "/Fit";
  const values = [`/${views[mode]}`];
  if (mode === 1 && mod._FPDFDest_GetLocationInPage) {
    const ok = mod._FPDFDest_GetLocationInPage(
      dest,
      ptr,
      ptr + 4,
      ptr + 8,
      ptr + 12,
      ptr + 16,
      ptr + 20,
    );
    if (!ok) return "/Fit";
    for (let k = 0; k < 3; k++) {
      values.push(mod.HEAP32[i + k] ? coordinate(mod.HEAPF32[i + 3 + k]) : "null");
    }
  } else {
    for (let k = 0; k < count; k++) values.push(coordinate(mod.HEAPF32[i + 1 + k]));
  }
  return values.join(" ");
}

function readDestination(mod: PdfiumModule, doc: number, link: number, ptr: number) {
  let dest = mod._FPDFLink_GetDest(doc, link);
  const viaAction = !dest;
  if (!dest) {
    const action = mod._FPDFLink_GetAction(link);
    if (!action || mod._FPDFAction_GetType(action) !== 1) return null;
    dest = mod._FPDFAction_GetDest(doc, action);
  }
  if (!dest) return null;
  const pageIndex = mod._FPDFDest_GetDestPageIndex(doc, dest);
  return pageIndex < 0 ? null : { pageIndex, viaAction, view: destinationView(mod, dest, ptr) };
}

/** Preserve even the non-local link positions when pairing imported annotations. */
export function readLinkDestinations(mod: PdfiumModule, doc: number, index: number) {
  const page = mod._FPDF_LoadPage(doc, index);
  if (!page) throw new VellumError("PAGE_OPERATION_FAILED", "Could not read source page links.");
  try {
    return withWasmBuffers(mod, ({ malloc }) => {
      const cursor = malloc(32, "link destinations");
      const links: (Destination | null)[] = [];
      mod.HEAP32[cursor >> 2] = 0;
      while (mod._FPDFLink_Enumerate(page, cursor, cursor + 4)) {
        const link = mod.HEAP32[(cursor >> 2) + 1];
        links.push(link ? readDestination(mod, doc, link, cursor + 8) : null);
      }
      return links;
    });
  } finally {
    mod._FPDF_ClosePage(page);
  }
}
