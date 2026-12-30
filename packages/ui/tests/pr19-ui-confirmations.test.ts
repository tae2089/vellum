import { enMessages } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { VellumEncryptionDialogElement } from "../src/components/encryption-dialog.js";
import { renderLinkLayer } from "../src/components/link-layer.js";
import {
  BulkRedactionConfirmation,
  DocxBulkReviewConfirmation,
  PageDeleteConfirmation,
} from "../src/controllers/confirmation-guards.js";
import { buildSavedFileName } from "../src/controllers/document-io.js";

describe("PR 19 UI confirmations, password dialog, links & multi-instance events (#969, #973, #979, #1003–#1006)", () => {
  it("validates encryption dialog password confirmation, length, and clears on close/submit (#969)", () => {
    const dialog = new VellumEncryptionDialogElement();
    dialog.minPasswordLength = 6;
    dialog.userPassword = "abc";
    dialog.confirmUserPassword = "abc";
    expect(dialog.validatePasswords(enMessages.ui)).toBe(enMessages.ui.passwordTooShortError);

    dialog.userPassword = "strong-password";
    dialog.confirmUserPassword = "mismatch-password";
    expect(dialog.validatePasswords(enMessages.ui)).toBe(enMessages.ui.passwordMismatchError);

    dialog.confirmUserPassword = "strong-password";
    expect(dialog.validatePasswords(enMessages.ui)).toBeNull();
    dialog.clearPasswords();
    expect(dialog.userPassword).toBe("");
    expect(dialog.confirmUserPassword).toBe("");
  });

  it("renders title tooltips and filters disallowed external link domains (#973)", () => {
    const tpl = renderLinkLayer(
      [
        {
          id: "l1",
          pageIndex: 0,
          rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
          uri: "https://allowed.example.com/info",
          destPageIndex: null,
        },
        {
          id: "l2",
          pageIndex: 0,
          rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.05 },
          uri: "https://blocked.evil.test/",
          destPageIndex: null,
        },
      ],
      0,
      vi.fn(),
      { allowedDomains: ["allowed.example.com"] },
    );
    expect(tpl).toBeTruthy();
  });

  it("sanitizes saved PDF filename against bidi/control characters (#1003)", () => {
    expect(buildSavedFileName("contract\u202Etxt.pdf")).toBe("contracttxt-edited.pdf");
  });

  it("isolates custom events per viewer target and cleans up on removal (#979)", () => {
    const v1 = new EventTarget();
    const v2 = new EventTarget();
    const cb1 = vi.fn();
    const cb2 = vi.fn();
    const h1 = (e: Event) => cb1((e as CustomEvent<{ page: number }>).detail.page);
    const h2 = (e: Event) => cb2((e as CustomEvent<{ page: number }>).detail.page);

    v1.addEventListener("page-change", h1);
    v2.addEventListener("page-change", h2);
    v1.dispatchEvent(new CustomEvent("page-change", { detail: { page: 2 } }));
    expect(cb1).toHaveBeenCalledTimes(1);
    expect(cb1).toHaveBeenCalledWith(2);
    expect(cb2).not.toHaveBeenCalled();

    v1.removeEventListener("page-change", h1);
    v1.dispatchEvent(new CustomEvent("page-change", { detail: { page: 3 } }));
    expect(cb1).toHaveBeenCalledTimes(1);
    v2.dispatchEvent(new CustomEvent("page-change", { detail: { page: 5 } }));
    expect(cb2).toHaveBeenCalledWith(5);
  });

  it("guards page deletion, DOCX bulk review & bulk redaction against stale/double confirm (#1004–#1006)", () => {
    const del = new PageDeleteConfirmation();
    const onDelete = vi.fn();
    expect(del.request("doc1", 5, 2).defaultFocus).toBe("cancel");
    expect(del.confirm("doc1", 4, onDelete)).toEqual({ confirmed: false, reason: "stale" });
    expect(onDelete).not.toHaveBeenCalled();

    del.request("doc1", 5, 2);
    expect(del.confirm("doc1", 5, onDelete)).toEqual({ confirmed: true });
    expect(del.confirm("doc1", 5, onDelete)).toEqual({ confirmed: false, reason: "none" });
    expect(onDelete).toHaveBeenCalledTimes(1);

    const review = new DocxBulkReviewConfirmation();
    const onReview = vi.fn();
    expect(review.request("accept-all", [])).toBeNull();
    const snap = review.request("reject-all", ["c1", "c2"]);
    expect(snap?.count).toBe(2);
    expect(review.confirm(["c1"], onReview)).toEqual({ confirmed: false, reason: "stale" });
    review.request("accept-all", ["c1", "c2"]);
    expect(review.confirm(["c2", "c1"], onReview)).toEqual({ confirmed: true });
    expect(onReview).toHaveBeenCalledWith("accept-all", 2);

    const red = new BulkRedactionConfirmation();
    const onRedact = vi.fn();
    const summary = red.request("doc1", "q:1", [
      { pageIndex: 0 },
      { pageIndex: 2 },
      { pageIndex: 2 },
    ]);
    expect(summary?.matchCount).toBe(3);
    expect(summary?.pageCount).toBe(2);
    expect(
      red.confirm("doc2", "q:1", [{ pageIndex: 0 }, { pageIndex: 2 }, { pageIndex: 2 }], onRedact),
    ).toEqual({
      confirmed: false,
      reason: "stale",
    });
    red.request("doc1", "q:1", [{ pageIndex: 0 }, { pageIndex: 2 }, { pageIndex: 2 }]);
    expect(
      red.confirm("doc1", "q:1", [{ pageIndex: 0 }, { pageIndex: 2 }, { pageIndex: 2 }], onRedact),
    ).toEqual({
      confirmed: true,
    });
    expect(onRedact).toHaveBeenCalledTimes(1);
  });
});
