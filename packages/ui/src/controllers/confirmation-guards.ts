export interface PageDeleteRequest {
  docId: string;
  pageCount: number;
  targetPageIndex: number;
  /** Default keyboard focus belongs on the Cancel button (#1004). */
  defaultFocus: "cancel";
}

/**
 * Coordinates safe PDF page deletion confirmations (#1004).
 * Cancels on Escape, ignores duplicate confirms, and invalidates when doc or page count changes.
 */
export class PageDeleteConfirmation {
  private pending: PageDeleteRequest | null = null;

  request(docId: string, pageCount: number, targetPageIndex: number): PageDeleteRequest {
    const req: PageDeleteRequest = {
      docId,
      pageCount,
      targetPageIndex,
      defaultFocus: "cancel",
    };
    this.pending = req;
    return req;
  }

  getPending(): PageDeleteRequest | null {
    return this.pending;
  }

  cancel(): void {
    this.pending = null;
  }

  confirm(
    currentDocId: string,
    currentPageCount: number,
    onDelete: (pageIndex: number) => void,
  ): { confirmed: boolean; reason?: "none" | "stale" } {
    const req = this.pending;
    this.pending = null;
    if (!req) return { confirmed: false, reason: "none" };
    if (req.docId !== currentDocId || req.pageCount !== currentPageCount) {
      return { confirmed: false, reason: "stale" };
    }
    onDelete(req.targetPageIndex);
    return { confirmed: true };
  }
}

export type DocxBulkReviewAction = "accept-all" | "reject-all";

export interface DocxBulkReviewSnapshot {
  action: DocxBulkReviewAction;
  count: number;
  /** Only action & count are shown in confirmation copy (no body/author text, #1005). */
  fingerprint: string;
}

function idsFingerprint(ids: readonly string[]): string {
  return JSON.stringify([...ids].sort());
}

/** Coordinates DOCX bulk track-change accept/reject confirmation (#1005). */
export class DocxBulkReviewConfirmation {
  private pending: DocxBulkReviewSnapshot | null = null;

  request(
    action: DocxBulkReviewAction,
    changeIds: readonly string[],
  ): DocxBulkReviewSnapshot | null {
    if (changeIds.length === 0) {
      this.cancel();
      return null;
    }
    const snap: DocxBulkReviewSnapshot = {
      action,
      count: changeIds.length,
      fingerprint: idsFingerprint(changeIds),
    };
    this.pending = snap;
    return snap;
  }

  cancel(): void {
    this.pending = null;
  }

  confirm(
    currentChangeIds: readonly string[],
    onApply: (action: DocxBulkReviewAction, count: number) => void,
  ): { confirmed: boolean; reason?: "none" | "stale" } {
    const snap = this.pending;
    this.pending = null;
    if (!snap) return { confirmed: false, reason: "none" };
    if (snap.fingerprint !== idsFingerprint(currentChangeIds)) {
      return { confirmed: false, reason: "stale" };
    }
    onApply(snap.action, snap.count);
    return { confirmed: true };
  }
}

export interface BulkRedactionSummary {
  matchCount: number;
  pageCount: number;
  /** Confirmation UI displays only match & page counts (no query or matched text, #1006). */
  scopeKey: string;
}

/** Coordinates search-result bulk redaction confirmation (#1006). */
export class BulkRedactionConfirmation {
  private pending: BulkRedactionSummary | null = null;

  request(
    docId: string,
    querySignature: string,
    matches: ReadonlyArray<{ pageIndex: number }>,
  ): BulkRedactionSummary | null {
    if (matches.length === 0) return null;
    const uniquePages = new Set(matches.map((m) => m.pageIndex));
    const summary: BulkRedactionSummary = {
      matchCount: matches.length,
      pageCount: uniquePages.size,
      scopeKey: `${docId}::${querySignature}::${matches.length}::${uniquePages.size}`,
    };
    this.pending = summary;
    return summary;
  }

  cancel(): void {
    this.pending = null;
  }

  confirm(
    currentDocId: string,
    currentQuerySignature: string,
    currentMatches: ReadonlyArray<{ pageIndex: number }>,
    onApply: () => void,
  ): { confirmed: boolean; reason?: "none" | "stale" } {
    const pending = this.pending;
    this.pending = null;
    if (!pending) return { confirmed: false, reason: "none" };
    const uniquePages = new Set(currentMatches.map((m) => m.pageIndex));
    const currentKey = `${currentDocId}::${currentQuerySignature}::${currentMatches.length}::${uniquePages.size}`;
    if (pending.scopeKey !== currentKey) {
      return { confirmed: false, reason: "stale" };
    }
    onApply();
    return { confirmed: true };
  }
}
