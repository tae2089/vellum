import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import {
  applyHwpEditOperation,
  assertRhwpOk,
  type RhwpEditableDocument,
} from "../src/worker/hwp-edit-ops.js";
import { HwpSnapshotHistory, readHwpEditSnapshot } from "../src/worker/hwp-history.js";

const require = createRequire(import.meta.url);
const SAMPLE_HWP = path.resolve(process.cwd(), "tests/fixtures/korean-sample.hwp");

interface RealRhwpModule {
  initSync(arg: { module: Uint8Array }): void;
  // biome-ignore lint/style/useNamingConvention: @rhwp/core WASM class export
  HwpDocument: { new (bytes: Uint8Array): RhwpEditableDocument & { free(): void } };
}

let rhwp: RealRhwpModule;

beforeAll(async () => {
  const pkgDir = path.dirname(require.resolve("@rhwp/core/package.json"));
  const mod = (await import(path.join(pkgDir, "rhwp.js"))) as RealRhwpModule;
  mod.initSync({ module: fs.readFileSync(path.join(pkgDir, "rhwp_bg.wasm")) });
  rhwp = mod;
});

function makePng(): Uint8Array {
  const raw = Buffer.from([0, 0x0e, 0x6b, 0x52, 0xff]);
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const out = Buffer.alloc(4);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([len, body, out]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

describe("Track B-1: HWP snapshot history, inspection, and extended edit ops", () => {
  it("supports undo/redo roundtrip via @rhwp/core snapshots", () => {
    const doc = new rhwp.HwpDocument(fs.readFileSync(SAMPLE_HWP));
    const history = new HwpSnapshotHistory();
    try {
      const before = doc.getPageText(0);
      history.recordBeforeEdit(doc);
      applyHwpEditOperation(doc, {
        op: "replaceParagraphText",
        sectionIndex: 0,
        paraIndex: 0,
        text: "스냅샷 테스트",
      });
      expect(doc.getPageText(0)).toContain("스냅샷 테스트");
      expect(readHwpEditSnapshot(doc, 0, true, false).paragraphTexts?.[0]).toBe("스냅샷 테스트");
      expect(history.canUndo).toBe(true);
      expect(history.canRedo).toBe(false);

      history.undo(doc, assertRhwpOk);
      expect(doc.getPageText(0)).toBe(before);
      expect(readHwpEditSnapshot(doc, 0, false, true).paragraphTexts?.[0]).toContain("Vellum");
      expect(history.canUndo).toBe(false);
      expect(history.canRedo).toBe(true);

      history.redo(doc, assertRhwpOk);
      expect(doc.getPageText(0)).toContain("스냅샷 테스트");
      expect(readHwpEditSnapshot(doc, 0, true, false).paragraphTexts?.[0]).toBe("스냅샷 테스트");
    } finally {
      history.reset(doc);
      doc.free();
    }
  });

  it("reads snapshot metadata and applies table row/col, picture resize/delete, and memo update/delete", () => {
    const doc = new rhwp.HwpDocument(fs.readFileSync(SAMPLE_HWP));
    try {
      applyHwpEditOperation(doc, {
        op: "insertParagraph",
        sectionIndex: 0,
        paraIndex: 1,
        text: "두 번째 문단",
      });
      applyHwpEditOperation(doc, {
        op: "createTable",
        sectionIndex: 0,
        paraIndex: 1,
        rows: 2,
        cols: 2,
      });
      applyHwpEditOperation(doc, {
        op: "insertTableRow",
        tableIndex: 0,
        rowIndex: 0,
        below: true,
      });
      applyHwpEditOperation(doc, {
        op: "insertTableColumn",
        tableIndex: 0,
        colIndex: 0,
        right: true,
      });
      applyHwpEditOperation(doc, {
        op: "insertPicture",
        sectionIndex: 0,
        paraIndex: 0,
        bytes: makePng(),
        mimeType: "image/png",
        width: 15000,
        height: 9000,
      });
      applyHwpEditOperation(doc, {
        op: "insertMemo",
        sectionIndex: 0,
        paraIndex: 0,
        author: "테스터",
        text: "초기 메모",
      });

      const snap1 = readHwpEditSnapshot(doc, 0, true, false);
      expect(snap1.paragraphCount).toBeGreaterThanOrEqual(2);
      expect(snap1.paragraphTexts).toHaveLength(snap1.paragraphCount);
      expect(snap1.paragraphTexts?.[0]).toContain("Vellum");
      expect(snap1.paragraphTexts).toContain("두 번째 문단");
      expect(snap1.paragraphBoxes).toHaveLength(snap1.paragraphCount);
      for (const box of snap1.paragraphBoxes ?? []) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.width).toBeGreaterThan(0);
        expect(box.height).toBeGreaterThan(0);
        expect(box.x + box.width).toBeLessThanOrEqual(1.001);
        expect(box.y + box.height).toBeLessThanOrEqual(1.001);
      }
      expect(snap1.tables).toHaveLength(1);
      expect(snap1.pictures).toHaveLength(1);
      expect(snap1.memos).toHaveLength(1);
      const memoId = snap1.memos[0]?.id ?? -1;

      applyHwpEditOperation(doc, {
        op: "resizePicture",
        pictureIndex: 0,
        width: 24000,
        height: 15000,
      });
      applyHwpEditOperation(doc, { op: "updateMemo", memoId, text: "수정된 메모" });
      const snap2 = readHwpEditSnapshot(doc, 0, true, false);
      expect(snap2.pictures[0]?.widthPx).toBe(320);
      expect(snap2.memos[0]?.text).toBe("수정된 메모");

      applyHwpEditOperation(doc, { op: "deletePicture", pictureIndex: 0 });
      applyHwpEditOperation(doc, { op: "deleteMemo", memoId });
      const snap3 = readHwpEditSnapshot(doc, 0, true, false);
      expect(snap3.pictures).toHaveLength(0);
      expect(snap3.memos).toHaveLength(0);
    } finally {
      doc.free();
    }
  });
});
