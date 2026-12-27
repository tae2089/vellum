import { readdirSync, readFileSync } from "node:fs";
import { type Annotation, enMessages, koMessages } from "@vellum/core";
import { describe, expect, it, vi } from "vitest";
import { renderAnnotationReviewPanel } from "../src/components/annotation-review-panel.js";
import { DEFAULT_FILE_ACCEPT } from "../src/components/viewer-toolbar.js";

function markup(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(markup).join("");
  if (!value || typeof value !== "object" || !("values" in value)) return "";
  const { values } = value as { values: unknown[] };
  if (!("strings" in value)) {
    const [items, , template] = values;
    return Array.isArray(items) && typeof template === "function"
      ? items.map((item, i) => markup(template(item, i))).join("")
      : values.map(markup).join("");
  }
  const strings = value.strings as string[];
  return strings.map((text, i) => text + markup(values[i])).join("");
}

function note(id: string, author: string | null, contents: string): Annotation {
  return {
    id,
    pageIndex: 0,
    rect: { x: 0.1, y: 0.1, width: 0.05, height: 0.05 },
    color: { r: 245, g: 158, b: 11, a: 255 },
    author,
    createdAt: null,
    inReplyTo: null,
    status: "none",
    kind: { type: "note", contents },
  };
}

function replyAuthor(author: string | null, maskAuthors: boolean): string | undefined {
  const parent = note("parent", "Alice", "Parent");
  const html = markup(
    renderAnnotationReviewPanel({
      annotations: [parent],
      repliesByParent: new Map([["parent", [note("reply", author, "Reply")]]]),
      selectedId: null,
      filterType: "all",
      filterStatus: "all",
      filterAuthor: "",
      maskAuthors,
      messages: enMessages.ui,
      onFilterTypeChange: vi.fn(),
      onFilterStatusChange: vi.fn(),
      onFilterAuthorChange: vi.fn(),
      onJumpToAnnotation: vi.fn(),
      onStatusChange: vi.fn(),
      onSubmitReply: vi.fn(),
    }),
  );
  return /review-reply-meta">\s*<strong>([^<]*)<\/strong>/.exec(html)?.[1];
}

describe("viewer UI feedback", () => {
  it("does not present the annotation type as the author of an anonymous reply (#2564)", () => {
    expect(replyAuthor("Bob", false)).toBe("Bob");
    expect(replyAuthor(null, false)).toBe("");
    expect(replyAuthor("  ", false)).toBe("");
    expect(replyAuthor(null, true)).toBe("Anonymous");
  });

  it("asks for a document password without calling every document a PDF (#2539)", () => {
    expect(enMessages.ui.passwordPrompt).toMatch(/^This document is password protected/);
    expect(koMessages.ui.passwordPrompt).toMatch(/^이 문서는 암호로 보호되어 있습니다/);
  });

  it("offers macro, template and slide show files in the file picker (#2684)", () => {
    const tokens = DEFAULT_FILE_ACCEPT.split(",");
    expect(tokens).toEqual(
      expect.arrayContaining([".docm", ".dotx", ".xlsm", ".xltx", ".pptm", ".ppsx", ".potx"]),
    );
  });

  it("gives every host page a mobile viewport (#2463)", () => {
    const hosts = new URL("../../../tests/hosts/", import.meta.url);
    const pages = readdirSync(hosts, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap(({ name }) => [`${name}/index.html`, `${name}/workspace.html`]);
    expect(pages.length).toBeGreaterThan(0);
    const missing = pages.filter(
      (page) =>
        !/<meta name="viewport" content="width=device-width, initial-scale=1"/.test(
          readFileSync(new URL(page, hosts), "utf8"),
        ),
    );
    expect(missing).toEqual([]);
  });
});
