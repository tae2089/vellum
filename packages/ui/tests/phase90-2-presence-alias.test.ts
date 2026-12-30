import { type Annotation, enMessages, koMessages, type PresenceUser } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  buildShellReviewPanelProps,
  renderAnnotationReviewPanel,
} from "../src/components/annotation-review-panel.js";
import {
  extractFirstGraphemeFallback,
  getPresenceInitial,
  renderPresencePills,
} from "../src/components/presence-bar.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import {
  buildXfdfExportScope,
  filterAnnotationsList,
} from "../src/controllers/annotation-filter.js";
import {
  AuthorAliasTracker,
  createViewerAliasBinding,
  syncAuthorAliasState,
} from "../src/controllers/author-alias.js";

function collectMarkupText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(collectMarkupText).join("");
  if (value && typeof value === "object" && "_$litDirective$" in value && "values" in value) {
    const dir = value as { values: unknown[] };
    const [items, , tplFn] = dir.values;
    if (Array.isArray(items) && typeof tplFn === "function") {
      return items.map((item, idx) => collectMarkupText(tplFn(item, idx))).join("");
    }
    return dir.values.map(collectMarkupText).join("");
  }
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const tpl = value as { strings: TemplateStringsArray; values: unknown[] };
    let out = "";
    for (let i = 0; i < tpl.strings.length; i++) {
      out += tpl.strings[i] ?? "";
      if (i < tpl.values.length) out += collectMarkupText(tpl.values[i]);
    }
    return out;
  }
  return "";
}

function makeAnnot(
  id: string,
  type: "note" | "rectangle" | "ink",
  author: string | null,
  contents: string,
  inReplyTo: string | null = null,
  status: Annotation["status"] = "none",
): Annotation {
  const base = {
    id,
    pageIndex: 0,
    rect: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 },
    color: { r: 37, g: 99, b: 235, a: 255 },
    author,
    createdAt: "2026-12-27T00:00:00.000Z",
    inReplyTo,
    status,
  };
  if (type === "note") return { ...base, kind: { type: "note", contents } };
  if (type === "ink") return { ...base, kind: { type: "ink", strokes: [], strokeWidth: 0.004 } };
  return { ...base, kind: { type: "rectangle", strokeWidth: 0.004, fill: null } };
}

describe("#1358 presence avatar grapheme extraction", () => {
  const cases: Array<[string, string]> = [
    ["😀 Kim", "😀"],
    ["🇰🇷 Lee", "🇰🇷"],
    ["👨‍👩‍👧‍👦 Family", "👨‍👩‍👧‍👦"],
    ["👍🏽 Park", "👍🏽"],
    ["❤️ Heart", "❤️"],
    ["e\u0301 Alice", "E\u0301"],
    ["a\u0308\u0304 Test", "A\u0308\u0304"],
    ["김철수", "김"],
    ["alice", "A"],
    ["  😀 Kim", "😀"],
    ["", "?"],
    ["   ", "?"],
  ];

  it("extracts full first grapheme cluster via getPresenceInitial", () => {
    for (const [name, expected] of cases) {
      expect(getPresenceInitial(name), JSON.stringify(name)).toBe(expected);
    }
  });

  it("extracts full first grapheme cluster via Unicode fallback without Intl.Segmenter", () => {
    for (const [name, expected] of cases) {
      const trimmed = name.trim();
      const got = trimmed ? extractFirstGraphemeFallback(trimmed).toUpperCase() : "?";
      expect(got, `fallback ${JSON.stringify(name)}`).toBe(expected);
    }
  });

  it("renders full emoji and combining avatars inside renderPresencePills", () => {
    const users: PresenceUser[] = [
      { userId: "u1", name: "😀 Kim", pageIndex: 0, color: "#2563eb", lastSeenMs: 1 },
      { userId: "u2", name: "🇰🇷 Lee", pageIndex: 1, color: "#059669", lastSeenMs: 2 },
      { userId: "u3", name: "e\u0301 Alice", pageIndex: 2, color: "#d97706", lastSeenMs: 3 },
      { userId: "u4", name: "   ", pageIndex: 3, color: "#64748b", lastSeenMs: 4 },
    ];
    const markup = collectMarkupText(renderPresencePills(users));
    expect(markup).toContain(">😀<");
    expect(markup).toContain(">🇰🇷<");
    expect(markup).toContain(">E\u0301<");
    expect(markup).toContain(">?<");
  });
});

describe("#1627 author alias tracking, filtering, and wrapper wiring", () => {
  it("keeps stable aliases across filters, locale switches, and resets on document swap", () => {
    const tracker = new AuthorAliasTracker();
    const doc1 = { title: "Doc 1" };
    const doc2 = { title: "Doc 2" };
    const items = [
      makeAnnot("a1", "note", "SYNTH_ALPHA", "Note 1", null, "accepted"),
      makeAnnot("a2", "rectangle", "SYNTH_BETA", "", null, "completed"),
      makeAnnot("a3", "ink", "SYNTH_GAMMA", "", null, "none"),
      makeAnnot("r1", "note", "SYNTH_ALPHA", "Reply", "a1"),
      makeAnnot("a4", "note", null, "Anonymous note", null, "none"),
    ];

    tracker.syncDocument(doc1);
    tracker.assign(items);

    const ctrl = new AnnotationController();
    ctrl.annotations = items;
    ctrl.filterType = "rectangle";
    const enFiltered = buildShellReviewPanelProps({
      annotations: ctrl,
      messages: enMessages.ui,
      maskAuthors: true,
      authorAliases: tracker.toMap(enMessages.ui.aliasReviewer),
      onReviewFilterTypeChange: vi.fn(),
      onReviewFilterStatusChange: vi.fn(),
      onReviewFilterAuthorChange: vi.fn(),
      onMaskAuthorsChange: vi.fn(),
      onJumpToAnnotation: vi.fn(),
      onSetAnnotationStatus: vi.fn(),
      onSubmitReply: vi.fn(),
    });
    expect(enFiltered.annotations.map((a) => a.id)).toEqual(["a2"]);
    expect(enFiltered.authorAliases?.get("SYNTH_BETA")).toBe("Reviewer 2");

    // Switching locale keeps ordinal 2 -> 검토자 2.
    expect(tracker.toMap(koMessages.ui.aliasReviewer).get("SYNTH_BETA")).toBe("검토자 2");

    // Source annotation objects stay completely untouched.
    expect(items[0]?.author).toBe("SYNTH_ALPHA");
    expect(items[1]?.author).toBe("SYNTH_BETA");

    // Switching document resets ordinals cleanly.
    tracker.syncDocument(doc2);
    tracker.assign([makeAnnot("b1", "note", "SYNTH_ZETA", "Doc 2 note")]);
    expect(tracker.toMap("Reviewer").get("SYNTH_ZETA")).toBe("Reviewer 1");
    expect(tracker.toMap("Reviewer").has("SYNTH_ALPHA")).toBe(false);
  });

  it("matches canonically equivalent authors and only displayed aliases #4253", () => {
    const nfc = "가";
    const nfd = nfc.normalize("NFD");
    const normalized = makeAnnot("nfc", "note", nfc, "NFC author");
    const decomposed = makeAnnot("nfd", "note", nfd, "NFD author");

    expect(filterAnnotationsList([normalized], "all", "all", ` ${nfd} `)).toEqual([normalized]);
    expect(filterAnnotationsList([decomposed], "all", "all", nfc)).toEqual([decomposed]);

    const alias = "검토자 É";
    const options = {
      maskAuthors: true,
      aliases: new Map([
        [nfc, alias],
        [nfd, "검토자 2"],
      ]),
    };
    expect(
      filterAnnotationsList(
        [normalized, decomposed],
        "all",
        "all",
        alias.toLowerCase().normalize("NFD"),
        options,
      ),
    ).toEqual([normalized]);
    expect(filterAnnotationsList([normalized, decomposed], "all", "all", nfc, options)).toEqual([]);
    expect(normalized.author).toBe(nfc);
    expect(decomposed.author).toBe(nfd);
  });

  it("filters strictly against displayed aliases when masked and never leaks raw names", () => {
    const items = [
      makeAnnot("a1", "note", "SYNTH_ALPHA", "alpha note"),
      makeAnnot("a2", "note", "SYNTH_BETA", "beta note"),
      makeAnnot("a3", "note", "   ", "blank author note"),
    ];
    const aliases = new Map([
      ["SYNTH_ALPHA", "Reviewer 1"],
      ["SYNTH_BETA", "Reviewer 2"],
    ]);
    const opts = { maskAuthors: true, aliases, unknownLabel: "Anonymous" };

    expect(filterAnnotationsList(items, "all", "all", "SYNTH_ALPHA", opts)).toEqual([]);
    expect(filterAnnotationsList(items, "all", "all", "reviewer 2", opts).map((a) => a.id)).toEqual(
      ["a2"],
    );
    expect(filterAnnotationsList(items, "all", "all", "anon", opts).map((a) => a.id)).toEqual([
      "a3",
    ]);

    const scope = buildXfdfExportScope(
      items,
      { filterType: "all", filterStatus: "all", filterAuthor: "reviewer 2" },
      undefined,
      opts,
    );
    expect(scope.visibleCount).toBe(1);
    expect(scope.exportCount).toBe(3);
  });

  it("clears previous author query when toggling maskAuthors either direction and emits event", () => {
    const tracker = new AuthorAliasTracker();
    const ctrl = new AnnotationController();
    ctrl.annotations = [makeAnnot("a1", "note", "SYNTH_ALPHA", "hello")];
    ctrl.filterAuthor = "SYNTH_ALPHA";

    // Unrelated change keeps query.
    syncAuthorAliasState(tracker, ctrl, { id: 1 }, false, new Map([["theme", "light"]]));
    expect(ctrl.filterAuthor).toBe("SYNTH_ALPHA");

    // false -> true clears query.
    syncAuthorAliasState(tracker, ctrl, { id: 1 }, true, new Map([["maskAuthors", false]]));
    expect(ctrl.filterAuthor).toBe("");

    // true -> false also clears query.
    ctrl.filterAuthor = "Reviewer 1";
    syncAuthorAliasState(tracker, ctrl, { id: 1 }, false, new Map([["maskAuthors", true]]));
    expect(ctrl.filterAuthor).toBe("");

    // Binding emits mask-authors-change and clears filterAuthor immediately.
    const host = Object.assign(new EventTarget(), {
      maskAuthors: false,
      viewerState: { document: { id: 1 } },
      requestUpdate: vi.fn(),
    });
    const binding = createViewerAliasBinding(host, ctrl);
    const events: boolean[] = [];
    host.addEventListener("mask-authors-change", (e) => {
      events.push((e as CustomEvent<{ maskAuthors: boolean }>).detail.maskAuthors);
    });
    ctrl.filterAuthor = "SYNTH_ALPHA";
    binding.props(enMessages.ui).onMaskAuthorsChange(true);
    expect(host.maskAuthors).toBe(true);
    expect(ctrl.filterAuthor).toBe("");
    expect(events).toEqual([true]);
    expect(host.requestUpdate).toHaveBeenCalledTimes(1);
  });

  it("renders alias toggle, hint, and localized labels in English and Korean", () => {
    const items = [
      makeAnnot("a1", "note", "SYNTH_ALPHA", "alpha"),
      makeAnnot("a2", "note", null, "anon"),
    ];
    const koHtml = collectMarkupText(
      renderAnnotationReviewPanel({
        annotations: items,
        repliesByParent: new Map(),
        selectedId: null,
        filterType: "all",
        filterStatus: "all",
        filterAuthor: "",
        maskAuthors: true,
        onMaskAuthorsChange: vi.fn(),
        messages: koMessages.ui,
        onFilterTypeChange: vi.fn(),
        onFilterStatusChange: vi.fn(),
        onFilterAuthorChange: vi.fn(),
        onJumpToAnnotation: vi.fn(),
        onStatusChange: vi.fn(),
        onSubmitReply: vi.fn(),
      }),
    );
    expect(koHtml).toContain("작성자 이름 숨기기");
    expect(koHtml).toContain("검토자 1");
    expect(koHtml).toContain("익명");
    expect(koHtml).toContain("본문에 직접 입력된 이름은 가리지 않습니다.");
    expect(koHtml).toContain("별칭 필터...");
    expect(koHtml).not.toContain("SYNTH_ALPHA");
  });
});
