import type { PageLink } from "@vellum-sdk/core";
import { nothing, type TemplateResult } from "lit";
import { describe, expect, it, vi } from "vitest";
import {
  type LinkLayerOptions,
  renderLinkLayer,
  viewerLinkOptions,
} from "../src/components/link-layer.js";
import { VellumViewerElement } from "../src/vellum-viewer.js";

const docs = "https://docs.example.test/guide";
const archive = "http://archive.docs.example.test/guide";
const other = "https://news.example.test/guide";
const mail = "mailto:review@example.test";
const phone = "tel:+12025550123";

function link(uri: string | null, destPageIndex: number | null = null): PageLink {
  return {
    id: uri ?? "internal",
    pageIndex: 2,
    rect: { left: 0.1, top: 0.2, width: 0.3, height: 0.1 },
    uri,
    destPageIndex,
  };
}

function rendered(links: PageLink[], options?: LinkLayerOptions, goToPage = vi.fn()) {
  const layer = renderLinkLayer(links, 90, goToPage, options);
  if (layer === nothing) return [];
  const items = layer.values.find(Array.isArray);
  if (!items) throw new Error("Missing link templates");
  return items.filter((item): item is TemplateResult => item !== nothing);
}

function binding(template: TemplateResult, name: string) {
  const index = template.strings.findIndex((part) => part.trimEnd().endsWith(` ${name}=`));
  return template.values[index];
}

// Use real event dispatch so the Lit handler sees currentTarget and cancelable events.
function activate(template: TemplateResult, target: EventTarget) {
  const handler = binding(template, "@click");
  if (typeof handler !== "function") throw new Error("Missing link click handler");
  target.addEventListener("click", (event) => handler(event), { once: true });
  return target.dispatchEvent(new Event("click", { cancelable: true }));
}

describe("viewer link domains (#1624)", () => {
  const links = [docs, archive, other, mail, phone, "ftp://docs.example.test/"].map((uri) =>
    link(uri),
  );

  it("renders matching hosts and subdomains without filtering mail or telephone links", () => {
    const items = rendered(
      links,
      viewerLinkOptions({ allowedLinkDomains: [" DOCS.example.test "] }),
    );
    expect(items.map((item) => binding(item, "href"))).toEqual([docs, archive, mail, phone]);
    for (const item of items.slice(0, 2)) {
      expect(binding(item, "target")).toBe("_blank");
      expect(binding(item, "rel")).toBe("noopener noreferrer");
    }
  });

  it.each([
    { mode: "omitted", host: {} },
    { mode: "empty", host: { allowedLinkDomains: [] } },
  ])("keeps the safe schemes with an $mode allowlist", ({ host }) => {
    const items = rendered(links, viewerLinkOptions(host));
    expect(items.map((item) => binding(item, "href"))).toEqual([docs, archive, other, mail, phone]);
  });

  it("keeps internal page navigation independent of external link events", () => {
    const goToPage = vi.fn();
    const [button] = rendered([link(null, 3)], { allowedDomains: ["docs.example.test"] }, goToPage);
    const target = new EventTarget();
    const external = vi.fn();
    target.addEventListener("vellum-external-link", external);
    expect(binding(button, "data-dest-page")).toBe(3);
    expect(binding(button, "href")).toBeUndefined();
    activate(button, target);
    expect(goToPage).toHaveBeenCalledExactlyOnceWith(4);
    expect(external).not.toHaveBeenCalled();
  });

  it("rechecks the current domains before activating a previously rendered link", () => {
    const viewer = new VellumViewerElement();
    viewer.allowedLinkDomains = ["docs.example.test"];
    const options = viewerLinkOptions(viewer);
    options.onExternalLinkClick = vi.fn();
    const [anchor] = rendered(links, options);
    expect(binding(anchor, "href")).toBe(docs);
    const target = new EventTarget();
    const external = vi.fn();
    target.addEventListener("vellum-external-link", external);
    viewer.allowedLinkDomains = ["news.example.test"];
    expect(activate(anchor, target)).toBe(false);
    expect(external).not.toHaveBeenCalled();
    expect(options.onExternalLinkClick).not.toHaveBeenCalled();
    expect(rendered(links, options).map((item) => binding(item, "href"))).toEqual([
      other,
      mail,
      phone,
    ]);
  });

  it("honors a domain change made by a listener during the external link event", () => {
    const viewer = new VellumViewerElement();
    viewer.allowedLinkDomains = ["docs.example.test"];
    const [anchor] = rendered([link(docs)], viewerLinkOptions(viewer));
    const target = new EventTarget();
    target.addEventListener("vellum-external-link", () => {
      viewer.allowedLinkDomains = ["news.example.test"];
    });
    expect(activate(anchor, target)).toBe(false);
    expect(viewer.allowedLinkDomains).toEqual(["news.example.test"]);
  });

  it("lets a composed external event or the host callback cancel navigation", () => {
    const onExternalLinkClick = vi.fn();
    const [anchor] = rendered([link(docs)], {
      allowedDomains: ["docs.example.test"],
      onExternalLinkClick,
    });
    const target = new EventTarget();
    const cancel = vi.fn((event: Event) => event.preventDefault());
    target.addEventListener("vellum-external-link", cancel, { once: true });
    expect(activate(anchor, target)).toBe(false);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        bubbles: true,
        composed: true,
        cancelable: true,
        detail: { uri: docs, pageIndex: 2 },
      }),
    );
    expect(onExternalLinkClick).not.toHaveBeenCalled();
    onExternalLinkClick.mockReturnValueOnce(false);
    expect(activate(anchor, target)).toBe(false);
    expect(onExternalLinkClick).toHaveBeenCalledExactlyOnceWith(
      { uri: docs, pageIndex: 2 },
      expect.any(Event),
    );
    expect(activate(anchor, target)).toBe(true);
  });
});
