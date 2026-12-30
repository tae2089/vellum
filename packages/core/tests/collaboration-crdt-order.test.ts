import { describe, expect, it } from "vitest";
import {
  type CrdtAnnotationRecord,
  LwwAnnotationMap,
  toTombstoneSnapshot,
} from "../src/collaboration-crdt.js";

const clock = { timestamp: 100, replicaId: "remote" };

describe("collaboration snapshots order raw record IDs #4124", () => {
  it("preserves distinct canonical forms in tombstone snapshots regardless of incoming order", () => {
    const records = ["é", "e\u0301"].map((id) => ({
      id,
      clock,
      deleted: true,
      payload: { text: id },
    }));
    const first = toTombstoneSnapshot(records);
    const reversed = toTombstoneSnapshot([...records].reverse());

    expect(JSON.stringify(first)).toBe(JSON.stringify(reversed));
    expect(first).toEqual([
      { id: "e\u0301", clock, deleted: true },
      { id: "é", clock, deleted: true },
    ]);
    expect(records.map(({ payload }) => payload.text)).toEqual(["é", "e\u0301"]);
  });

  it("uses the same code-unit order for values and both snapshot formats", () => {
    const records: CrdtAnnotationRecord<{ text: string }>[] = [
      "é",
      "z",
      "😀",
      "\uE000",
      "ä",
      "a",
      "e\u0301",
      "A",
      "removed",
    ].map((id) => ({
      id,
      clock,
      deleted: id === "removed",
      payload: { text: id },
    }));
    const expectedLive = ["A", "a", "e\u0301", "z", "ä", "é", "😀", "\uE000"];
    const expectedAll = ["A", "a", "e\u0301", "removed", "z", "ä", "é", "😀", "\uE000"];
    const snapshots = [records, [...records].reverse()].map((incoming) => {
      const replica = new LwwAnnotationMap<{ text: string }>("local");
      expect(replica.merge(incoming, 100)).toBe(records.length);
      expect(replica.merge(incoming, 100)).toBe(0);

      expect(replica.values().map(({ id }) => id)).toEqual(expectedLive);
      const legacy = replica.snapshot();
      const compact = replica.snapshot({ omitDeletedPayload: true });
      expect(legacy.map(({ id }) => id)).toEqual(expectedAll);
      expect(compact.map(({ id }) => id)).toEqual(expectedAll);
      expect(compact).toEqual(toTombstoneSnapshot(legacy));
      expect(replica.get("é")?.payload.text).toBe("é");
      expect(replica.get("e\u0301")?.payload.text).toBe("e\u0301");
      expect(replica.get("removed")).toBeUndefined();
      return JSON.stringify({ legacy, compact });
    });

    expect(snapshots[0]).toBe(snapshots[1]);
  });
});
