import { type DocumentInfo, type VellumEngine, VellumError } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { ViewportInterruption } from "../src/controllers/viewport-interruption.js";

function setup() {
  const host = Object.assign(new EventTarget(), {
    locale: "en" as const,
    isConnected: true,
    requestUpdate: () => {},
  });
  const codes: string[] = [];
  host.addEventListener("viewer-error", (event) => {
    codes.push((event as CustomEvent<VellumError>).detail.code);
  });
  const openDocument = () => ({ title: "sample.hwp" }) as DocumentInfo;
  let document = openDocument();
  const engine = { getState: () => ({ document, loading: false }) } as unknown as VellumEngine;
  const interruption = new ViewportInterruption(host);
  // A stopped HWP Worker rejects every request with its own error object.
  const stopped = () => new VellumError("HWP_REOPEN_REQUIRED", "Reopen the HWP document.");
  return {
    codes,
    search: (error = stopped()) => interruption.report(engine, error, false),
    render: (error = stopped()) => interruption.report(engine, error),
    notice: () => interruption.notice(document),
    reopen: () => {
      interruption.reset();
      document = openDocument();
    },
  };
}

describe("a stopped HWP Worker (#4583)", () => {
  it("tells the app once when a search and the redraw after it both fail", () => {
    const { codes, search, render, notice } = setup();
    search();
    expect(notice()).toBeUndefined();
    render();
    expect(codes).toEqual(["HWP_REOPEN_REQUIRED"]);
    expect(notice()).toContain("Reopen the document");
  });

  it("reports each search the user runs", () => {
    const { codes, search, render } = setup();
    search();
    render();
    search();
    expect(codes).toEqual(["HWP_REOPEN_REQUIRED", "HWP_REOPEN_REQUIRED"]);
  });

  it("stays quiet when the redraw follows a search that timed out", () => {
    const { codes, search, render, notice } = setup();
    search(new VellumError("HWP_REQUEST_TIMEOUT", "Timed out"));
    render();
    expect(codes).toEqual(["HWP_REQUEST_TIMEOUT"]);
    expect(notice()).toContain("Reopen the document");
  });

  it("reports a redraw that fails on its own, also after the document is reopened", () => {
    const { codes, render, reopen } = setup();
    render();
    reopen();
    render();
    expect(codes).toEqual(["HWP_REOPEN_REQUIRED", "HWP_REOPEN_REQUIRED"]);
  });
});
