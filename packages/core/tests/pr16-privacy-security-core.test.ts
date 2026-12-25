import { describe, expect, it } from "vitest";
import { DicomDocumentAdapter } from "../src/adapters/dicom-adapter.js";
import { EmailDocumentAdapter } from "../src/adapters/email-adapter.js";
import { filterXfdfByAnnotationIds } from "../src/annotation-xfdf-filter.js";
import { ContentEditHistory } from "../src/content-edit-history.js";
import {
  diffPageTexts,
  diffRgbaBuffers,
  summarizeTextDiff,
  summarizeVisualDiff,
} from "../src/document-diff.js";

function encU16(v: number): number[] {
  return [v & 0xff, (v >> 8) & 0xff];
}

function buildMetaDicom(): Uint8Array {
  const bytes: number[] = new Array(128).fill(0);
  bytes.push(0x44, 0x49, 0x43, 0x4d);
  const enc = new TextEncoder();
  const put = (g: number, e: number, vr: string, data: Uint8Array) => {
    const pad = data.length % 2 === 1 ? new Uint8Array([...data, 0]) : data;
    bytes.push(
      ...encU16(g),
      ...encU16(e),
      vr.charCodeAt(0),
      vr.charCodeAt(1),
      ...encU16(pad.length),
      ...pad,
    );
  };
  put(0x0002, 0x0010, "UI", enc.encode("1.2.840.10008.1.2.1"));
  put(0x0008, 0x0060, "CS", enc.encode("CT"));
  put(0x0010, 0x0010, "PN", enc.encode("SYNTH^PATIENT"));
  put(0x0028, 0x0010, "US", new Uint8Array(encU16(1)));
  put(0x0028, 0x0011, "US", new Uint8Array(encU16(1)));
  put(0x0028, 0x0100, "US", new Uint8Array(encU16(8)));
  bytes.push(...encU16(0x7fe0), ...encU16(0x0010), 0x4f, 0x42, 0, 0, 1, 0, 0, 0, 42);
  return new Uint8Array(bytes);
}

describe("PR 16 core privacy & security regressions (#919, #920, #941, #942, #944)", () => {
  it("#919 filters DICOM metadata tags by explicit allowlist without mutating source tags", async () => {
    const adapter = new DicomDocumentAdapter();
    await adapter.load(
      { bytes: buildMetaDicom(), fileName: "meta.dcm", mimeType: "application/dicom" },
      {},
    );
    const all = adapter.getMetadataTags();
    expect(all.some((t) => t.name === "PatientName")).toBe(true);
    expect(adapter.getMetadataTags([])).toEqual([]);
    const onlyMod = adapter.getMetadataTags(["(0008,0060)", "(9999,9999)"]);
    expect(onlyMod).toHaveLength(1);
    expect(onlyMod[0]?.value).toBe("CT");
    // Original list remains intact.
    expect(adapter.getMetadataTags().length).toBe(all.length);
  });

  it("#920 hides email address headers from both rendered lines and getPageText when enabled", async () => {
    const eml = new TextEncoder().encode(
      [
        "Subject: Status Update",
        "From: sender@example.test",
        "To: recipient@example.test",
        "Cc: cc@example.test",
        "Date: Fri, 25 Dec 2026 00:00:00 +0000",
        "",
        "Body stays visible.",
      ].join("\r\n"),
    );

    const shown = new EmailDocumentAdapter();
    await shown.load({ bytes: eml, fileName: "m.eml", mimeType: "message/rfc822" }, {});
    const shownText = (await shown.getPageText(0)).fullText;
    expect(shownText).toContain("sender@example.test");
    expect(shownText).toContain("recipient@example.test");

    const hidden = new EmailDocumentAdapter({ hideAddressHeaders: true });
    await hidden.load({ bytes: eml, fileName: "m.eml", mimeType: "message/rfc822" }, {});
    const hiddenText = (await hidden.getPageText(0)).fullText;
    expect(hiddenText).toContain("Status Update");
    expect(hiddenText).toContain("Body stays visible.");
    expect(hiddenText).not.toContain("sender@example.test");
    expect(hiddenText).not.toContain("recipient@example.test");
    expect(hiddenText).not.toContain("cc@example.test");
  });

  it("#941 summarizes text and visual diffs as numeric stats only", () => {
    const tDiff = diffPageTexts("secret line 1\ncommon", "new line 2\ncommon");
    const tSum = summarizeTextDiff(tDiff);
    expect(Object.keys(tSum).sort()).toEqual([
      "addedCount",
      "changeRatio",
      "removedCount",
      "unchangedCount",
      "unit",
    ]);
    expect(tSum.addedCount).toBe(tDiff.addedCount);
    expect(JSON.stringify(tSum)).not.toContain("secret line 1");

    const a = new Uint8Array([0, 0, 0, 255, 10, 10, 10, 255]);
    const b = new Uint8Array([255, 0, 0, 255, 10, 10, 10, 255]);
    const vDiff = diffRgbaBuffers(a, b, 2, 1);
    const vSum = summarizeVisualDiff(vDiff);
    expect(Object.keys(vSum).sort()).toEqual(["changeRatio", "changedPixels", "totalPixels"]);
    expect(vSum.changedPixels).toBe(1);
    expect(vSum.totalPixels).toBe(2);
  });

  it("#942 enforces ContentEditHistory maxDepth and clean clear()", () => {
    const hist = new ContentEditHistory(2);
    hist.push({ kind: "replace-text", pageIndex: 0, objectIndex: 0, before: "a", after: "b" });
    hist.push({ kind: "replace-text", pageIndex: 0, objectIndex: 1, before: "b", after: "c" });
    hist.push({ kind: "replace-text", pageIndex: 0, objectIndex: 2, before: "c", after: "d" });
    expect(hist.getState().undoCount).toBe(2);
    expect(hist.undo()?.after).toBe("d");
    expect(hist.getState().canRedo).toBe(true);
    hist.clear();
    hist.clear();
    expect(hist.getState()).toEqual({
      canUndo: false,
      canRedo: false,
      undoCount: 0,
      redoCount: 0,
    });
    expect(hist.undo()).toBeNull();
    expect(hist.redo()).toBeNull();
  });

  it("#944 exports only explicitly selected XFDF annotations and rejects orphan replies", () => {
    const annots = [{ id: "a1" }, { id: "a2" }, { id: "r1", inReplyTo: "a1" }];
    const xfdf = [
      "<xfdf><annots>",
      '<text name="a1" contents="one"/>',
      '<text name="a2" contents="two"/>',
      '<text name="r1" inreplyto="a1" contents="reply"/>',
      "</annots></xfdf>",
    ].join("\n");

    const onlyA1 = filterXfdfByAnnotationIds(xfdf, annots, ["a1"]);
    expect(onlyA1).toContain('name="a1"');
    expect(onlyA1).not.toContain('name="a2"');
    expect(onlyA1).not.toContain('name="r1"');

    const withReply = filterXfdfByAnnotationIds(xfdf, annots, ["a1", "r1"]);
    expect(withReply).toContain('name="a1"');
    expect(withReply).toContain('name="r1"');

    expect(() => filterXfdfByAnnotationIds(xfdf, annots, ["r1"])).toThrow(/parent/i);
    expect(() => filterXfdfByAnnotationIds(xfdf, annots, [])).toThrow(/at least one/i);
  });
});
