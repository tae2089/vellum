import { enMessages, VellumError } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import type { AsyncDirective } from "lit/async-directive.js";
import { PartType } from "lit/directive.js";
import { getDirectiveClass, isTemplateResult } from "lit/directive-helpers.js";
import { describe, expect, it, vi } from "vitest";
import { viewerModule } from "../src/components/viewer-module.js";
import { renderViewerShell } from "../src/components/viewer-shell.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { SearchController } from "../src/controllers/search-controller.js";
import {
  buildViewerShellProps,
  type ViewerShellHost,
} from "../src/controllers/viewer-shell-props.js";

function fixture() {
  const close = vi.fn();
  const onModuleError = vi.fn();
  const content = html`<div></div>`;
  const Module = getDirectiveClass(viewerModule("layers", {}, content, close));
  if (!Module) throw new Error("Expected a child directive");
  const gate = new Module({ type: PartType.CHILD }) as AsyncDirective;
  gate.isConnected = true;
  const publish = vi.spyOn(gate, "setValue").mockImplementation(() => {});
  return { gate, content, close, onModuleError, publish };
}

function templates(value: unknown): TemplateResult[] {
  if (Array.isArray(value)) return value.flatMap(templates);
  if (!isTemplateResult(value)) return [];
  return [value, ...value.values.flatMap(templates)];
}

describe("optional viewer modules", () => {
  it("passes the engine policy and error callback through the toolbar to the tools hub", () => {
    const trustedTypesPolicy = { createScriptURL: (url: string) => url };
    const emitError = vi.fn();
    const props = buildViewerShellProps({
      engine: { trustedTypesPolicy },
      emitError,
      viewerState: { document: null, zoom: 1, currentPage: 1 },
      messages: enMessages.ui,
      annotations: new AnnotationController(),
      search: new SearchController(),
    } as unknown as ViewerShellHost);
    const hub = templates(renderViewerShell(props)).find((item) =>
      item.strings[0]?.includes("<vellum-tools-hub"),
    );
    expect(hub?.values).toContain(trustedTypesPolicy);
    expect(hub?.values).toContain(emitError);
  });

  it.each([
    ["signature", ["signature-modal.js"]],
    ["password", ["password-modal.js"]],
    ["layers", ["layer-panel.js"]],
    ["attachments", ["attachment-panel.js"]],
    ["measurements", ["measurement-layer.js"]],
    ["diff", ["vellum-diff-viewer.js"]],
    ["security", ["encryption-dialog.js", "signer-workflow-panel.js"]],
  ] as const)("keeps %s closed when the host declines its module", async (name, expected) => {
    const { gate, content, close, onModuleError, publish } = fixture();
    const createScriptURL = vi.fn((_url: string) => "");
    const options = { trustedTypesPolicy: { createScriptURL }, onModuleError };
    expect(gate.render(name, options, content, close)).toBe(nothing);
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(
      createScriptURL.mock.calls.map(([url]) => new URL(url).pathname.split("/").at(-1)),
    ).toEqual(expected);
    expect(publish).toHaveBeenCalledWith(nothing);
    expect(onModuleError).toHaveBeenCalledOnce();
    expect(onModuleError.mock.calls[0]?.[0]).toBeInstanceOf(VellumError);
    expect(onModuleError.mock.calls[0]?.[0]).toMatchObject({ code: "WASM_LOAD_FAILED" });
  });

  it("publishes only the latest approved template and ignores a superseded tab", async () => {
    const { gate, content, close, onModuleError, publish } = fixture();
    const createScriptURL = vi.fn((url: string) => url);
    const options = { trustedTypesPolicy: { createScriptURL }, onModuleError };
    const declined = { trustedTypesPolicy: { createScriptURL: () => "" }, onModuleError };
    const newer = html`<div>updated</div>`;
    expect(gate.render("password", declined, content, close)).toBe(nothing);
    expect(gate.render("layers", options, content, close)).toBe(nothing);
    expect(gate.render("layers", options, newer, close)).toBe(nothing);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    expect(publish.mock.calls[0]?.[0]).toBe(newer);
    expect(createScriptURL).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    expect(onModuleError).not.toHaveBeenCalled();
  });

  it("does not publish or report a late result after closing", async () => {
    const { gate, content, close, onModuleError, publish } = fixture();
    const trustedTypesPolicy = { createScriptURL: () => "" };
    gate.render("password", { trustedTypesPolicy, onModuleError }, content, close);
    gate.isConnected = false;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(close).not.toHaveBeenCalled();
    expect(onModuleError).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("retains immediate rendering without a host policy", async () => {
    const { gate, content, close, onModuleError } = fixture();
    expect(gate.render("layers", { onModuleError }, content, close)).toBe(content);
    await vi.dynamicImportSettled();
    expect(close).not.toHaveBeenCalled();
    expect(onModuleError).not.toHaveBeenCalled();
  });
});
