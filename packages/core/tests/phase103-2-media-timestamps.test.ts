import { describe, expect, it } from "vitest";
import {
  buildMediaTimestampSummary,
  createMediaAnnotation,
  exportMediaAnnotationsJson,
  exportMediaTimestampsJson,
  importMediaAnnotationsJson,
  MEDIA_TIMESTAMP_SUMMARY_NOTE,
  type MediaTimecodeAnnotation,
} from "../src/media-annotations.js";

describe("Phase 103-2 media timestamp-only export (#1200)", () => {
  const sampleNotes = (): MediaTimecodeAnnotation[] => [
    createMediaAnnotation({
      id: "note-secret-1",
      startSec: 12.345,
      endSec: 18.9875,
      author: "Reviewer A",
      content: "@Editor private discussion body",
      createdAt: "2026-12-27T01:02:03.456Z",
    }),
    createMediaAnnotation({
      id: "note-secret-2",
      startSec: 45.125,
      author: "Reviewer B",
      content: "@Lead check transition cut",
      createdAt: "2026-12-27T02:03:04.789Z",
    }),
    createMediaAnnotation({
      id: "note-secret-3",
      startSec: 60.5,
      endSec: 60.5,
      author: "Reviewer C",
      content: "Exact boundary interval",
      createdAt: "2026-12-27T03:04:05.000Z",
    }),
  ];

  it("exports only startSec and optional endSec with decimal precision and excludes metadata", () => {
    const items = sampleNotes();
    const withExtra = {
      ...items[0],
      updatedAt: "2026-12-27T09:99:99.000Z",
      extraSecret: "do-not-leak",
    } as MediaTimecodeAnnotation;
    const input = [
      withExtra,
      items[1] as MediaTimecodeAnnotation,
      items[2] as MediaTimecodeAnnotation,
    ];
    const snapshot = structuredClone(input);

    const json = exportMediaTimestampsJson(input, [
      "note-secret-1",
      "note-secret-2",
      "note-secret-3",
    ]);
    const parsed = JSON.parse(json) as {
      format: string;
      version: number;
      restorable: boolean;
      note: string;
      items: Array<Record<string, unknown>>;
    };

    expect(parsed.format).toBe("vellum-media-timestamps");
    expect(parsed.version).toBe(1);
    expect(parsed.restorable).toBe(false);
    expect(parsed.note).toBe(MEDIA_TIMESTAMP_SUMMARY_NOTE);
    expect(parsed.note.toLowerCase()).toContain("cannot be restored");

    expect(parsed.items).toEqual([
      { kind: "interval", startSec: 12.345, endSec: 18.9875 },
      { kind: "point", startSec: 45.125 },
      { kind: "interval", startSec: 60.5, endSec: 60.5 },
    ]);

    expect(json).not.toContain("note-secret");
    expect(json).not.toContain("Reviewer");
    expect(json).not.toContain("private discussion");
    expect(json).not.toContain("@Editor");
    expect(json).not.toContain("2026-12-27");
    expect(json).not.toContain("updatedAt");
    expect(json).not.toContain("do-not-leak");
    expect(Object.keys(parsed.items[1] ?? {})).toEqual(["kind", "startSec"]);
    expect(input).toEqual(snapshot);
  });

  it("handles empty selections, unmatched IDs, and keeps full backup export unchanged", () => {
    const items = sampleNotes();
    const emptySelected = buildMediaTimestampSummary(items, []);
    expect(emptySelected.items).toEqual([]);
    expect(emptySelected.restorable).toBe(false);

    const unmatched = buildMediaTimestampSummary(items, ["missing-id"]);
    expect(unmatched.items).toEqual([]);

    const filtered = buildMediaTimestampSummary(items, ["note-secret-2"]);
    expect(filtered.items).toEqual([{ kind: "point", startSec: 45.125 }]);

    // Full backup export/import remains completely separate and lossless.
    const fullJson = exportMediaAnnotationsJson(items);
    const restored = importMediaAnnotationsJson(fullJson);
    expect(restored).toEqual(items);

    // Timestamp-only summary cannot be imported back as full annotations.
    const summaryJson = exportMediaTimestampsJson(items);
    expect(importMediaAnnotationsJson(summaryJson)).toEqual([]);
  });
});
