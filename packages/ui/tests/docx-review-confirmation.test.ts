import { describe, expect, it, vi } from "vitest";
import { DocxBulkReviewConfirmation } from "../src/controllers/confirmation-guards.js";

describe("DOCX bulk confirmation", () => {
  it("rejects different target lists even if IDs contain separators", () => {
    const review = new DocxBulkReviewConfirmation();
    const apply = vi.fn();
    review.request("accept-all", ["a|b", "c"]);
    expect(review.confirm(["a", "b|c"], apply)).toEqual({ confirmed: false, reason: "stale" });
    expect(apply).not.toHaveBeenCalled();
  });

  it("invalidates an old approval on an empty request and applies a fresh one only once", () => {
    const review = new DocxBulkReviewConfirmation();
    const apply = vi.fn();
    review.request("accept-all", ["c1"]);
    expect(review.request("reject-all", [])).toBeNull();
    expect(review.confirm(["c1"], apply).confirmed).toBe(false);
    review.request("reject-all", ["c1"]);
    expect(review.confirm(["c1"], apply).confirmed).toBe(true);
    expect(review.confirm(["c1"], apply).confirmed).toBe(false);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith("reject-all", 1);
  });
});
