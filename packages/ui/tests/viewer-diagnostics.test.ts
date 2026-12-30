import {
  formatErrorMessage,
  VellumError,
  type VellumErrorCode,
  type VellumLocale,
} from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { reportWorkspaceError } from "../src/components/workspace-notices.js";
import { dispatchViewerError } from "../src/controllers/load-failure.js";
import { type VellumDiagnosticSummary, VellumViewerElement } from "../src/viewer.js";

function observe(viewer: EventTarget) {
  const summaries: CustomEvent<VellumDiagnosticSummary>[] = [];
  const raw: CustomEvent<{ code: string; message: string }>[] = [];
  const receive = (e: Event) => summaries.push(e as CustomEvent<VellumDiagnosticSummary>);
  viewer.addEventListener("viewer-diagnostic", receive);
  viewer.addEventListener("viewer-error", (e) =>
    raw.push(e as CustomEvent<{ code: string; message: string }>),
  );
  return { summaries, raw, stop: () => viewer.removeEventListener("viewer-diagnostic", receive) };
}

describe("instance-local viewer diagnostics (#1251)", () => {
  it.each(["ko", "en"] as const)(
    "shares only the canonical %s summary and preserves the original callback",
    (locale) => {
      const instance = new EventTarget();
      const { summaries, raw, stop } = observe(instance);
      const error = new VellumError("FETCH_FAILED", "synthetic.pdf failed", {
        cause: new Error("inner value"),
        details: { path: "path/to/source", bytes: 1234 },
      });
      dispatchViewerError(instance, locale, error);
      expect(summaries).toHaveLength(1);
      const event = summaries[0];
      expect(event.bubbles).toBe(false);
      expect(event.composed).toBe(false);
      expect(event.detail).toStrictEqual({
        code: "FETCH_FAILED",
        message: locale === "ko" ? "문서 파일을 가져오지 못했습니다." : "Failed to fetch document.",
        locale,
      });
      expect(Object.isFrozen(event.detail)).toBe(true);
      expect(raw).toHaveLength(1);
      expect(raw[0].detail).toEqual({ message: error.message, code: error.code });
      expect(raw[0]).toMatchObject({ bubbles: true, composed: true });
      stop();
      dispatchViewerError(instance, locale, error);
      expect(summaries).toHaveLength(1);
      expect(raw).toHaveLength(2);
    },
  );

  it.each([
    new Error("synthetic.pdf"),
    { code: "INVALID_PASSWORD", message: "not an SDK error" },
    new VellumError("unrecognized" as VellumErrorCode, "private"),
    "arbitrary text",
  ])("maps unknown values to a common message", (error) => {
    const instance = new EventTarget();
    const { summaries } = observe(instance);
    dispatchViewerError(instance, "custom" as VellumLocale, error);
    expect(summaries[0].detail).toStrictEqual({
      code: "UNKNOWN",
      locale: "en",
      message: formatErrorMessage("UNKNOWN", "en"),
    });
  });

  it("summarizes the SDK error before reading the legacy message", () => {
    const instance = new EventTarget();
    const { summaries, raw } = observe(instance);
    const error = new VellumError("ANNOTATION_FAILED", "internal");
    const read = vi.fn(() => {
      Object.assign(error, { code: "INVALID_REGEX" });
      return "internal";
    });
    Object.defineProperty(error, "message", { get: read });
    dispatchViewerError(instance, "ko", error);
    expect(read).toHaveBeenCalledOnce();
    expect(raw[0].detail.message).toBe("internal");
    expect(summaries[0].detail.code).toBe("ANNOTATION_FAILED");
  });

  it("routes each failed API call only to the originating viewer using its current locale", async () => {
    const left = new VellumViewerElement();
    const right = new VellumViewerElement();
    left.initEngine();
    right.initEngine();
    try {
      const first = observe(left);
      const second = observe(right);
      left.locale = "ko";
      right.locale = "en";
      await left.loadDocument(new File([], "first.pdf"));
      expect(second.summaries).toHaveLength(0);
      left.locale = "en";
      await Promise.all([
        left.loadDocument(new File([], "second.pdf")),
        right.loadDocument(new File([], "third.pdf")),
      ]);
      expect(first.summaries.map((e) => e.detail.locale)).toEqual(["ko", "en"]);
      expect(second.summaries.map((e) => e.detail.locale)).toEqual(["en"]);
      expect(first.raw).toHaveLength(2);
      expect(second.raw).toHaveLength(1);
      for (const event of [...first.summaries, ...second.summaries]) {
        expect(event.detail).toStrictEqual({
          locale: event.detail.locale,
          code: event.detail.code,
          message: formatErrorMessage(event.detail.code, event.detail.locale),
        });
      }
    } finally {
      left.getEngine().dispose();
      right.getEngine().dispose();
    }
  });

  it("summarizes workspace-owned notices without forwarding their contextual text", () => {
    const host = new EventTarget();
    const { summaries, raw } = observe(host);
    reportWorkspaceError(host, "en", "save");
    expect(raw).toHaveLength(1);
    expect(summaries).toHaveLength(1);
    expect(summaries[0].detail.message).not.toBe(raw[0].detail.message);
    expect(summaries[0].detail).toEqual({
      code: "PAGE_OPERATION_FAILED",
      locale: "en",
      message: formatErrorMessage("PAGE_OPERATION_FAILED", "en"),
    });
  });
});
