import type { Annotation, Rotation } from "@vellum-sdk/core";

export const MAX_DRAFT_BYTES = 25 * 1024 * 1024;
export const DRAFT_KEY = "latest";
const DB_NAME = "vellum-draft-recovery";
const STORE_NAME = "drafts";
const DB_VERSION = 1;

export interface DraftRecord {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
  annotations: Annotation[];
  currentPage: number;
  zoom: number;
  rotation: Rotation;
  savedAt: number;
}

export interface DraftStore {
  read(key: string): Promise<DraftRecord | null>;
  write(key: string, record: DraftRecord): Promise<void>;
  remove(key: string): Promise<void>;
}

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

function openDraftDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDbAvailable()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function runTx<T>(
  mode: IDBTransactionMode,
  exec: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  return openDraftDb().then((db) => {
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, mode);
        const req = exec(tx.objectStore(STORE_NAME));
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
        tx.oncomplete = () => db.close();
        tx.onerror = () => {
          db.close();
          resolve(null);
        };
      } catch {
        db.close();
        resolve(null);
      }
    });
  });
}

function normalizeStoredRecord(raw: unknown): DraftRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Partial<DraftRecord>;
  if (typeof rec.fileName !== "string" || !rec.fileName) return null;
  if (!(rec.bytes instanceof Uint8Array)) return null;
  if (rec.bytes.byteLength === 0 || rec.bytes.byteLength > MAX_DRAFT_BYTES) return null;
  return {
    fileName: rec.fileName,
    mimeType: typeof rec.mimeType === "string" && rec.mimeType ? rec.mimeType : "application/pdf",
    bytes: rec.bytes,
    annotations: Array.isArray(rec.annotations) ? rec.annotations : [],
    currentPage: typeof rec.currentPage === "number" && rec.currentPage >= 1 ? rec.currentPage : 1,
    zoom: typeof rec.zoom === "number" && rec.zoom > 0 ? rec.zoom : 1,
    rotation:
      rec.rotation === 0 || rec.rotation === 90 || rec.rotation === 180 || rec.rotation === 270
        ? rec.rotation
        : 0,
    savedAt: typeof rec.savedAt === "number" ? rec.savedAt : Date.now(),
  };
}

/** Creates an IndexedDB-backed draft store that degrades cleanly when unavailable. */
export function createIndexedDbDraftStore(): DraftStore {
  return {
    async read(key) {
      const raw = await runTx("readonly", (store) => store.get(key));
      return normalizeStoredRecord(raw);
    },
    async write(key, record) {
      if (record.bytes.byteLength === 0 || record.bytes.byteLength > MAX_DRAFT_BYTES) return;
      await runTx("readwrite", (store) => store.put(record, key));
    },
    async remove(key) {
      await runTx("readwrite", (store) => store.delete(key));
    },
  };
}
