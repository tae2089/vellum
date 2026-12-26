import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { applyHwpEditOperation, type RhwpEditableDocument } from "../src/worker/hwp-edit-ops.js";
import { exportHwpDocument, type RhwpExportableDocument } from "../src/worker/hwp-export-ops.js";

const require = createRequire(import.meta.url);

interface RealRhwpDoc extends RhwpEditableDocument {
  createBlankDocument(): void;
  getTextFileText(): string;
  getTableDimensions(sec: number, para: number, ctrl: number): string;
  getMemoList(): string;
  insertTextInCell(
    sec: number,
    parentPara: number,
    ctrl: number,
    cellIdx: number,
    cellPara: number,
    offset: number,
    text: string,
  ): string;
  free(): void;
}

interface RealRhwpModule {
  initSync(arg: { module: Uint8Array }): void;
  // biome-ignore lint/style/useNamingConvention: @rhwp/core WASM class export
  HwpDocument: {
    createEmpty(): RealRhwpDoc;
    new (bytes: Uint8Array): RealRhwpDoc;
  };
}

let rhwp: RealRhwpModule;

beforeAll(async () => {
  const pkgDir = path.dirname(require.resolve("@rhwp/core/package.json"));
  const wasmBytes = fs.readFileSync(path.join(pkgDir, "rhwp_bg.wasm"));
  const mod = (await import(path.join(pkgDir, "rhwp.js"))) as RealRhwpModule;
  mod.initSync({ module: wasmBytes });
  rhwp = mod;
});

function createBaseDoc(): RealRhwpDoc {
  const doc = rhwp.HwpDocument.createEmpty();
  doc.createBlankDocument();
  doc.insertText?.(0, 0, 0, "ABCDEFGHIJ");
  return doc;
}

function roundtripHwpx(doc: RealRhwpDoc): RealRhwpDoc {
  const exported = exportHwpDocument(doc as unknown as RhwpExportableDocument, {
    format: "hwpx",
  });
  return new rhwp.HwpDocument(exported.bytes);
}

describe("Phase 51-1 — real @rhwp/core WASM edit ops roundtrip (#1108-#1112)", () => {
  it("#1108 deletes exact [start, end) range matching deleteRange and rejects invalid ranges", () => {
    const docA = createBaseDoc();
    const docB = createBaseDoc();
    try {
      applyHwpEditOperation(docA, {
        op: "deleteText",
        sectionIndex: 0,
        paraIndex: 0,
        start: 2,
        end: 5,
      });
      applyHwpEditOperation(docB, {
        op: "deleteRange",
        sectionIndex: 0,
        startPara: 0,
        startOffset: 2,
        endPara: 0,
        endOffset: 5,
      });
      const reA = roundtripHwpx(docA);
      const reB = roundtripHwpx(docB);
      try {
        expect(JSON.parse(reA.getTextFileText())).toBe("ABFGHIJ");
        expect(JSON.parse(reB.getTextFileText())).toBe("ABFGHIJ");
      } finally {
        reA.free();
        reB.free();
      }
      // Empty range is a safe no-op.
      applyHwpEditOperation(docA, {
        op: "deleteText",
        sectionIndex: 0,
        paraIndex: 0,
        start: 2,
        end: 2,
      });
      expect(JSON.parse(docA.getTextFileText())).toBe("ABFGHIJ");
      // Reversed / negative range throws without mutating text.
      expect(() =>
        applyHwpEditOperation(docA, {
          op: "deleteText",
          sectionIndex: 0,
          paraIndex: 0,
          start: 5,
          end: 2,
        }),
      ).toThrow();
      expect(JSON.parse(docA.getTextFileText())).toBe("ABFGHIJ");
    } finally {
      docA.free();
      docB.free();
    }
  });

  it("#1109 deletes middle table row and column accurately and rejects out-of-range tableIndex", () => {
    const makeTableDoc = () => {
      const doc = createBaseDoc();
      applyHwpEditOperation(doc, {
        op: "createTable",
        sectionIndex: 0,
        paraIndex: 0,
        rows: 3,
        cols: 3,
      });
      for (let i = 0; i < 9; i++) {
        doc.insertTextInCell(0, 1, 0, i, 0, 0, `V${i}`);
      }
      return doc;
    };

    const rowDoc = makeTableDoc();
    const colDoc = makeTableDoc();
    try {
      applyHwpEditOperation(rowDoc, { op: "deleteTableRow", tableIndex: 0, rowIndex: 1 });
      const rowRe = roundtripHwpx(rowDoc);
      try {
        expect(JSON.parse(rowRe.getTableDimensions(0, 1, 0))).toMatchObject({
          rowCount: 2,
          colCount: 3,
        });
        const txt = JSON.parse(rowRe.getTextFileText()) as string;
        for (const kept of ["V0", "V1", "V2", "V6", "V7", "V8"]) expect(txt).toContain(kept);
        for (const gone of ["V3", "V4", "V5"]) expect(txt).not.toContain(gone);
      } finally {
        rowRe.free();
      }

      applyHwpEditOperation(colDoc, { op: "deleteTableColumn", tableIndex: 0, colIndex: 1 });
      const colRe = roundtripHwpx(colDoc);
      try {
        expect(JSON.parse(colRe.getTableDimensions(0, 1, 0))).toMatchObject({
          rowCount: 3,
          colCount: 2,
        });
        const txt = JSON.parse(colRe.getTextFileText()) as string;
        for (const kept of ["V0", "V2", "V3", "V5", "V6", "V8"]) expect(txt).toContain(kept);
        for (const gone of ["V1", "V4", "V7"]) expect(txt).not.toContain(gone);
      } finally {
        colRe.free();
      }

      expect(() =>
        applyHwpEditOperation(colDoc, { op: "deleteTableRow", tableIndex: 99, rowIndex: 0 }),
      ).toThrow();
      expect(JSON.parse(colDoc.getTableDimensions(0, 1, 0))).toMatchObject({
        rowCount: 3,
        colCount: 2,
      });
    } finally {
      rowDoc.free();
      colDoc.free();
    }
  });

  it("#1110 inserts paragraph text once and preserves blank paragraph insertion across roundtrip", () => {
    const doc = createBaseDoc();
    const blankDoc = createBaseDoc();
    try {
      applyHwpEditOperation(doc, {
        op: "insertParagraph",
        sectionIndex: 0,
        paraIndex: 0,
        text: "NEWTEST",
      });
      applyHwpEditOperation(blankDoc, {
        op: "insertParagraph",
        sectionIndex: 0,
        paraIndex: 0,
        text: "",
      });
      const re = roundtripHwpx(doc);
      const reBlank = roundtripHwpx(blankDoc);
      try {
        expect(JSON.parse(re.getTextFileText())).toBe("NEWTEST\r\nABCDEFGHIJ");
        expect(JSON.parse(reBlank.getTextFileText())).toBe("\r\nABCDEFGHIJ");
      } finally {
        re.free();
        reBlank.free();
      }
    } finally {
      doc.free();
      blankDoc.free();
    }
  });

  it("#1111 creates 2x2 and asymmetric 3x4 tables preserving dimensions after HWPX roundtrip", () => {
    for (const [rows, cols] of [
      [2, 2],
      [3, 4],
    ] as const) {
      const doc = createBaseDoc();
      try {
        applyHwpEditOperation(doc, {
          op: "createTable",
          sectionIndex: 0,
          paraIndex: 0,
          rows,
          cols,
        });
        const re = roundtripHwpx(doc);
        try {
          expect(JSON.parse(re.getTableDimensions(0, 1, 0))).toMatchObject({
            rowCount: rows,
            colCount: cols,
            cellCount: rows * cols,
          });
        } finally {
          re.free();
        }
      } finally {
        doc.free();
      }
    }
  });

  it("#1112 inserts memo and linked reply visible in getMemoList()", () => {
    const doc = createBaseDoc();
    try {
      applyHwpEditOperation(doc, {
        op: "insertMemo",
        sectionIndex: 0,
        paraIndex: 0,
        start: 0,
        end: 3,
        author: "user",
        text: "Memo",
      });
      applyHwpEditOperation(doc, {
        op: "insertMemoReply",
        memoId: "1",
        author: "Tom",
        text: "REPLY",
      });
      const list = JSON.parse(doc.getMemoList()) as Array<{
        id: number;
        parentId: number | null;
        author: string;
        text: string;
      }>;
      expect(list).toHaveLength(2);
      expect(list[0]).toMatchObject({ id: 1, parentId: null, author: "user", text: "Memo" });
      expect(list[1]).toMatchObject({ id: 2, parentId: 1, author: "Tom", text: "REPLY" });
      expect(() =>
        applyHwpEditOperation(doc, {
          op: "insertMemoReply",
          memoId: "not-a-number",
          author: "Tom",
          text: "BAD",
        }),
      ).toThrow();
    } finally {
      doc.free();
    }
  });
});
