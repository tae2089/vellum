import { describe, expect, it, vi } from "vitest";
import { VellumWorkspaceElement } from "../src/components/vellum-workspace.js";
import { renderWorkspaceViewer } from "../src/components/workspace-viewer.js";
import { VellumViewerElement } from "../src/vellum-viewer.js";

type Pane = "primary" | "secondary";

// Inspect Lit's live bindings in the Node test environment, preserving arrays and undefined.
function bindings(host: VellumWorkspaceElement, pane: Pane) {
  const onLoad = vi.fn();
  const { strings, values } = renderWorkspaceViewer(host, pane, onLoad);
  const props: Record<string, unknown> = {};
  const attrs: Record<string, unknown> = {};
  values.forEach((value, index) => {
    const key = strings[index].match(/([.@]?[\w-]+)\s*=\s*["']?$/)?.[1];
    if (key?.startsWith(".")) props[key.slice(1)] = value;
    else if (key) attrs[key] = value;
  });
  expect(attrs).toMatchObject({
    "data-pane": pane,
    theme: host.theme,
    locale: host.locale,
    "assets-path": host.assetsPath,
    "@document-load": onLoad,
  });
  return props;
}

describe.each(["primary", "secondary"] as const)("workspace %s viewer (#1535)", (pane) => {
  it("forwards each host option independently and keeps the standalone viewer defaults", () => {
    const host = new VellumWorkspaceElement();
    const viewer = new VellumViewerElement();
    host.theme = "dark";
    host.locale = "ko";
    host.assetsPath = "/workspace-assets";
    const options = {
      readOnly: true,
      maxDocumentBytes: 1024 * 1024,
      memoryBudgetBytes: 16 * 1024 * 1024,
      allowedLinkDomains: ["docs.example.test"],
      allowedAssetOrigins: ["https://assets.example.test"],
      trustedRootFingerprints: ["ab".repeat(32)],
      allowedAdapters: ["email", "pdf-wasm"],
      disabledElements: ["annotations", "sidebar"],
      hideAddressHeaders: true,
      genericDownloadNames: true,
      genericPrintTitle: true,
      currentUser: "Reviewer",
      restrictToOwnAuthor: true,
      disableForms: true,
      disableTextSelection: true,
      disableContextMenu: true,
      keepSelectedTool: true,
    } satisfies Partial<VellumWorkspaceElement>;
    const defaults = bindings(host, pane);
    expect(defaults.genericDownloadNames).toBe(false);
    expect(defaults.genericPrintTitle).toBe(false);
    for (const key of Object.keys(options) as (keyof typeof options)[]) {
      expect(defaults).toHaveProperty(key, viewer[key]);
      Object.assign(host, { [key]: options[key] });
      expect(bindings(host, pane)).toHaveProperty(key, options[key]);
      Object.assign(host, { [key]: viewer[key] });
    }
    expect(bindings(host, pane)).toStrictEqual(defaults);
  });

  it("distinguishes omitted and empty adapter lists on subsequent loads in the same engine", async () => {
    const host = new VellumWorkspaceElement();
    const viewer = new VellumViewerElement();
    const update = () => Object.assign(viewer, bindings(host, pane));
    const email = new File(
      ["From: sender@example.test\r\nSubject: Notice\r\n\r\nMessage body"],
      "notice.eml",
      { type: "message/rfc822" },
    );
    host.allowedAdapters = ["email"];
    host.hideAddressHeaders = true;
    update();
    viewer.initEngine();
    const engine = viewer.getEngine();
    try {
      await engine.load(email);
      expect((await engine.getPageText(0)).fullText).not.toContain("sender@example.test");
      host.allowedAdapters = [];
      host.hideAddressHeaders = false;
      update();
      await expect(engine.load(email)).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
      expect((await engine.getPageText(0)).fullText).toContain("Message body");
      host.allowedAdapters = undefined;
      update();
      await engine.load(email);
      expect((await engine.getPageText(0)).fullText).toContain("sender@example.test");
    } finally {
      engine.dispose();
    }
  });
});
