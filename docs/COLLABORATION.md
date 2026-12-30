# Collaboration Sync Guide

This guide covers the optional tombstone-only CRDT snapshot format (`#1256`) and per-connection pending operation status checks before closing a collaboration bridge (`#1257`).

## 1. Tombstone-Only CRDT Snapshots (`#1256`)

`LwwAnnotationMap` preserves the deterministic LWW ordering (`timestamp`, then lexicographic `replicaId`) from `#743` and all input validation limits from `#948` (`MAX_CRDT_ID_LENGTH`, `MAX_CRDT_FUTURE_SKEW_MS`, `MAX_CRDT_PAYLOAD_BYTES`, integer non-negative timestamps, boolean `deleted`).

By default, `map.snapshot()` keeps the legacy format (including `payload` on deleted records). To omit deleted annotation body text from **newly generated** snapshots, pass `{ omitDeletedPayload: true }`:

```ts
import { LwwAnnotationMap, isTombstoneOnlyRecord, toTombstoneSnapshot } from "@vellum-sdk/core";

const map = new LwwAnnotationMap<{ text: string }>("replica-a");
map.upsert("note-1", { text: "Keep this comment" }, 100);
map.upsert("note-2", { text: "Draft removed before sync" }, 110);
map.remove("note-2", 200);

// Opt-in tombstone-only snapshot for newly generated sync payloads
const snapshot = map.snapshot({ omitDeletedPayload: true });
// [
//   { id: "note-1", clock: { timestamp: 100, replicaId: "replica-a" }, deleted: false, payload: { text: "Keep this comment" } },
//   { id: "note-2", clock: { timestamp: 200, replicaId: "replica-a" }, deleted: true },
// ]

const deleted = snapshot.find((r) => r.id === "note-2");
if (deleted && isTombstoneOnlyRecord(deleted)) {
  // Only `id`, `clock`, and `deleted: true` are present.
}

// You can also sanitize an existing snapshot copy before re-emitting it:
const sanitizedCopy = toTombstoneSnapshot(map.snapshot());
```

### Compatibility Scope & Limitations

- **Backward read compatibility**: `LwwAnnotationMap.merge()` and `applyRemote()` in this version accept both legacy snapshots (deleted records with `payload`) and tombstone-only snapshots (deleted records without `payload`).
- **Forward consumer note**: Older consumers built before `#1256` whose application code assumes `record.payload` is always defined when `record.deleted === true` must guard on `if (!record.deleted)` before reading `record.payload`.
- **Same-clock / older-update safety**: A tombstone-only record carries the exact `clock` metadata used by LWW comparisons. Out-of-order delivery converges identically across replicas, and older `upsert`/`update` records cannot resurrect a deleted annotation.
- **Scope limitation**: `{ omitDeletedPayload: true }` and `toTombstoneSnapshot()` apply **only to newly generated sync snapshots**. They do **not** retroactively erase or rewrite previously stored snapshots, server logs, message broker queues, or already-exported PDF/XFDF payloads.

## 2. Per-Connection Pending Status Before Disconnect (`#1257`)

`AnnotationCollabBridge.getPendingStatus()` exposes privacy-safe counters for a single bridge connection so hosts can decide whether to warn or defer closing a document while local annotation changes have not yet been handed off to the transport layer.

The returned `AnnotationSyncPendingStatus` contains **only counts and boolean state** — never annotation IDs, XFDF/content text, author names, or peer IDs:

| Field              | Meaning                                                                       |
| ------------------ | ----------------------------------------------------------------------------- |
| `queuedCount`      | Local ops waiting behind active remote `applyRemote()` calls (`#443`).        |
| `preparingCount`   | Local ops currently awaiting `target.exportXfdf()` before `transport.send()`. |
| `unsentCount`      | `queuedCount + preparingCount`.                                               |
| `hasUnsentChanges` | `true` when `unsentCount > 0`.                                                |
| `handedOffCount`   | Ops passed to `transport.send()` without throwing.                            |
| `failedCount`      | Ops that threw during `exportXfdf()` or synchronous `transport.send()`.       |
| `cancelledCount`   | Queued or preparing ops cancelled when `dispose()` ran (`#524`).              |
| `disposed`         | Whether `dispose()` has already closed this bridge.                           |

### Transport Handoff vs. Server Acknowledgment

`AnnotationSyncTransport.send(event)` is a host-supplied synchronous callback returning `void`:

- **`handedOffCount` is NOT server acknowledgment.** It only means the event was handed to `transport.send()` without throwing an exception.
- To confirm that the remote server received, validated, and persisted an event, the host transport must track server acks separately (for example, by correlation ID or sequence number).
- **Failures and cancellations are never counted as sent.** Errors during `exportXfdf()` or synchronous `transport.send()` increment `failedCount`, and pending or in-flight operations cancelled by `dispose()` increment `cancelledCount`. Neither increments `handedOffCount`.

### Host Integration Example (Confirm Before Closing)

```ts
import {
  AnnotationCollabBridge,
  type AnnotationSyncTarget,
  type AnnotationSyncTransport,
} from "@vellum-sdk/core";

function createGuardedCollabSession(
  target: AnnotationSyncTarget,
  transport: AnnotationSyncTransport,
  author: string,
  confirmClose: (unsentCount: number, failedCount: number) => boolean,
) {
  const bridge = new AnnotationCollabBridge(target, transport, { author });

  // Optional browser unload guard (no annotation body or user PII exposed)
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    const status = bridge.getPendingStatus();
    if (status.hasUnsentChanges || status.failedCount > 0) {
      event.preventDefault();
      event.returnValue = "";
    }
  };
  window.addEventListener("beforeunload", onBeforeUnload);

  // Explicit close action allowing the user to defer closing the document
  function requestClose(): boolean {
    const status = bridge.getPendingStatus();
    if (status.hasUnsentChanges || status.failedCount > 0) {
      const proceed = confirmClose(status.unsentCount, status.failedCount);
      if (!proceed) return false;
    }
    window.removeEventListener("beforeunload", onBeforeUnload);
    bridge.dispose();
    return true;
  }

  return { bridge, requestClose };
}
```

## 3. Remote Delete Validation & Sequential Ordering (`#1320`, `#1607`)

`AnnotationCollabBridge.applyRemote()` validates incoming remote events before queuing or touching the document target:

- **Target ID validation (`missing-target`)**: Remote `delete` events require a non-empty `annotationId` (trimmed non-empty, `<= 256` chars). Missing or empty target IDs are rejected without calling `importXfdf(..., { mode: "replace" })`.
- **Timestamp & future skew validation (`invalid-timestamp`, `future-timestamp`)**: Timestamps must be valid ISO-8601 datetimes with an explicit timezone (`Z` or `±HH:MM`) representing a valid calendar date, non-negative epoch time, and within `maxFutureSkewMs` (default `MAX_COLLAB_FUTURE_SKEW_MS`, 24 hours).
- **Message size & history bounds (`message-too-large`)**: Event payloads are checked in UTF-8 bytes against `maxMessageBytes` (default `MAX_COLLAB_MESSAGE_BYTES`, 256 KiB). Per-bridge version, tombstone, and birth maps are bounded by `maxHistorySize` (default `MAX_COLLAB_HISTORY_SIZE`, 10,000 entries) using O(1) LRU eviction.
- **Host failure notifications (`onRemoteError`)**: Validation rejections and target apply failures invoke `onRemoteError({ reason, message, eventType, annotationId, cause })`. Failed changes never record versions, tombstones, or births and never invoke `onRemoteApplied`.
- **Sequential ordering & non-regressing versions**: Accepted remote events are applied strictly sequentially so overlapping arrivals compare against previously completed results. Recorded versions never regress to older timestamps, and mixed single-item (`add`/`update`/`delete`) and bulk (`import`) updates converge identically regardless of arrival order. Concurrent `delete` vs `update` preserves the `#707` delete-wins-over-update invariant while keeping the highest recorded version clock.
