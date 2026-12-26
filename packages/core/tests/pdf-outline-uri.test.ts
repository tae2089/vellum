import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { parseIndirectObjects } from "../src/pdf-object-parser.js";
import type { OutlineItem } from "../src/types.js";
import { offsetOutlineItems, remapOutlineForExtractedPages } from "../src/worker/pdf-merge-meta.js";
import { injectOutlinesIntoPdf } from "../src/worker/pdf-outline-inject.js";
import { collectOutline } from "../src/worker/pdfium-outline.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const web = "https://example.invalid/문서(1)?mode=read&section=2#figures";
const plain = "http://docs.example.invalid/files%20here";
const email = "mailto:team@example.invalid";

function readNestedBookmark(uri: string, actionType = 3, failedRead = false) {
  const bytes = new TextEncoder().encode(`${uri}\0`);
  const heap = new Uint8Array(1024);
  const free = vi.fn();
  const readUri = vi.fn((doc: number, action: number, ptr: number, length: number) => {
    if (doc !== 17 || action !== 23) return 0;
    if (ptr === 0) return bytes.length;
    if (failedRead || length !== bytes.length) return 0;
    heap.set(bytes, ptr);
    return bytes.length;
  });
  // biome-ignore-start lint/style/useNamingConvention: PDFium C ABI
  const pdfium = {
    HEAPU8: heap,
    _malloc: () => 16,
    _free: free,
    _FPDFBookmark_GetTitle: () => 0,
    _FPDFBookmark_GetDest: (_doc: number, id: number) => (id === 1 ? 9 : 0),
    _FPDFDest_GetDestPageIndex: () => 1,
    _FPDFBookmark_GetFirstChild: (_doc: number, id: number) => (id === 1 ? 2 : 0),
    _FPDFBookmark_GetNextSibling: () => 0,
    _FPDFBookmark_GetAction: (id: number) => (id === 2 ? 23 : 0),
    _FPDFAction_GetType: () => actionType,
    _FPDFAction_GetURIPath: readUri,
  } as unknown as PdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: PDFium C ABI
  return { tree: collectOutline(pdfium, 17, 1), readUri, free };
}

// The writer rebuilds the xref. Inspect the resulting action objects independently.
function savedBookmarks(tree: OutlineItem[]) {
  const bytes = new TextEncoder().encode(`%PDF-1.7
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] >> endobj
4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] >> endobj
trailer << /Size 5 /Root 1 0 R >>
%%EOF`);
  return parseIndirectObjects(injectOutlinesIntoPdf(bytes, tree))
    .map(({ bodyBytes }) => new TextDecoder().decode(bodyBytes))
    .filter((body) => body.includes("/Title"));
}

function readSavedUri(body: string) {
  const encoded = /\/A\s*<<\s*\/S\s*\/URI\s*\/URI\s*<([\da-f]+)>\s*>>/i.exec(body)?.[1];
  return encoded ? Buffer.from(encoded, "hex").toString("utf8") : undefined;
}

describe("PDF bookmark web destinations (#1425)", () => {
  it.each([web, plain])("reads an HTTP(S) action without changing the page destination", (uri) => {
    const { tree, free } = readNestedBookmark(uri);
    expect(tree).toEqual([
      {
        title: "",
        pageIndex: 1,
        children: [{ title: "", pageIndex: null, uri, children: [] }],
      },
    ]);
    expect(free).toHaveBeenCalledExactlyOnceWith(16);
  });

  it("moves only page destinations on merge and writes the URI as a separate action", () => {
    const { tree } = readNestedBookmark(web);
    const shifted = offsetOutlineItems(tree, 2);
    expect(shifted[0].pageIndex).toBe(3);
    expect(shifted[0].children[0]).toMatchObject({ pageIndex: null, uri: web });
    const [parent, child] = savedBookmarks(tree);
    expect(parent).toContain("/Dest [4 0 R /Fit]");
    expect(parent).not.toContain("/URI");
    expect(child).not.toContain("/Dest");
    expect(readSavedUri(child)).toBe(web);
  });

  it("keeps a URI subtree even if its parent's page is not extracted", () => {
    const { tree } = readNestedBookmark(plain);
    const subset = remapOutlineForExtractedPages(tree, [0]);
    expect(subset).toEqual([{ ...tree[0], pageIndex: null }]);
    const [parent, child] = savedBookmarks(subset);
    expect(parent).not.toContain("/Dest");
    expect(readSavedUri(child)).toBe(plain);
    expect(tree[0].pageIndex).toBe(1);
  });

  it("retains a top-level URI and reindexes its children on extraction", () => {
    const tree = [
      { title: "Guide", pageIndex: null, uri: web, children: readNestedBookmark(plain).tree },
    ];
    const subset = remapOutlineForExtractedPages(tree, [1]);
    const [root, parent, child] = savedBookmarks(subset);
    expect(readSavedUri(root)).toBe(web);
    expect(parent).toContain("/Dest [3 0 R /Fit]");
    expect(readSavedUri(child)).toBe(plain);
  });

  it("leaves other actions and non-web schemes out of saved bookmarks", () => {
    expect(readNestedBookmark(plain, 2).readUri).not.toHaveBeenCalled();
    const { tree } = readNestedBookmark(email);
    expect(tree[0].children[0]).not.toHaveProperty("uri");
    expect(remapOutlineForExtractedPages(tree, [0])).toEqual([]);
    const [heading] = savedBookmarks([
      { title: "Contact", pageIndex: null, uri: email, children: [] },
    ]);
    expect(heading).not.toContain("/URI");
  });

  it("releases the URI buffer if PDFium cannot read the action", () => {
    const { tree, free } = readNestedBookmark(plain, 3, true);
    expect(tree[0].children[0]).not.toHaveProperty("uri");
    expect(free).toHaveBeenCalledExactlyOnceWith(16);
  });
});
