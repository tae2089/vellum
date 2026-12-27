import {
  enMessages,
  koMessages,
  resolveEffectiveUiPermissions,
  type ViewerState,
} from "@vellum/core";
import { nothing, type TemplateResult } from "lit";
import { isTemplateResult } from "lit/directive-helpers.js";
import { describe, expect, it, vi } from "vitest";
import { renderPermissionBadge } from "../src/components/permission-status.js";
import { renderViewerToolbar } from "../src/components/viewer-toolbar.js";
import {
  resolvePermissionAccessLevel,
  viewerPermissionAccessLevel,
  viewerPermissions,
} from "../src/controllers/viewer-permissions.js";

function serializeTemplate(value: unknown): string {
  if (value === null || value === undefined || value === nothing || typeof value === "boolean") {
    return "";
  }
  if (Array.isArray(value)) return value.map(serializeTemplate).join("");
  if (isTemplateResult(value)) {
    return value.strings
      .map(
        (chunk, idx) =>
          chunk + (idx < value.values.length ? serializeTemplate(value.values[idx]) : ""),
      )
      .join("");
  }
  if (typeof value === "function") return "";
  return String(value);
}

function collectTemplates(value: unknown): TemplateResult[] {
  if (Array.isArray(value)) return value.flatMap(collectTemplates);
  if (!isTemplateResult(value)) return [];
  return [value, ...value.values.flatMap(collectTemplates)];
}

function makeViewerState(
  docOverrides: Partial<NonNullable<ViewerState["document"]>> = {},
): ViewerState {
  return {
    document: {
      title: "synthetic.pdf",
      mimeType: "application/pdf",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: 612, height: 792, rotation: 0 }],
      outline: [],
      ...docOverrides,
    },
    loading: false,
    currentPage: 1,
    zoom: 1,
    rotation: 0,
    crossOriginIsolated: false,
    error: null,
    loadProgress: null,
  };
}

const RESTRICTED = { print: false, copy: false, modify: false, annotate: true };

describe("Permission status badge & 3-state UI rendering (#1331)", () => {
  it("omits the badge for unencrypted documents", () => {
    const doc = makeViewerState().document;
    expect(resolvePermissionAccessLevel(doc)).toBeNull();
    expect(renderPermissionBadge(doc, undefined, "en")).toBe(nothing);
  });

  it("renders owner, user, and unknown states distinctly with print/copy status (en & ko)", () => {
    const cases = [
      {
        level: "owner" as const,
        openedWithOwnerPassword: true,
        tone: "ok",
        enBadge: "Access: Owner",
        koBadge: "권한: 소유자",
        canPrint: true,
        canCopy: true,
        enPrint: "Allowed",
        koPrint: "허용",
      },
      {
        level: "user" as const,
        openedWithOwnerPassword: false,
        tone: "neutral",
        enBadge: "Access: User",
        koBadge: "권한: 일반 사용자",
        canPrint: false,
        canCopy: false,
        enPrint: "Restricted",
        koPrint: "제한",
      },
      {
        level: "unknown" as const,
        openedWithOwnerPassword: false,
        tone: "warn",
        enBadge: "Access: Unknown",
        koBadge: "권한: 확인 불가",
        canPrint: false,
        canCopy: false,
        enPrint: "Kept restricted",
        koPrint: "제한 유지",
      },
    ];

    for (const c of cases) {
      const state = makeViewerState({
        permissions: RESTRICTED,
        openedWithOwnerPassword: c.openedWithOwnerPassword,
        permissionAccessLevel: c.level,
      });
      expect(viewerPermissionAccessLevel({ viewerState: state })).toBe(c.level);
      const effective = viewerPermissions({ viewerState: state, respectPermissions: true });
      expect(effective.canPrint).toBe(c.canPrint);
      expect(effective.canCopy).toBe(c.canCopy);

      const enMarkup = serializeTemplate(renderPermissionBadge(state.document, effective, "en"));
      expect(enMarkup).toContain(`data-permission-access=${c.level}`);
      expect(enMarkup).toContain(`permission-badge ${c.tone}`);
      expect(enMarkup).toContain(`data-can-print=${c.canPrint}`);
      expect(enMarkup).toContain(`data-can-copy=${c.canCopy}`);
      expect(enMarkup).toContain(c.enBadge);
      expect(enMarkup).toContain(c.enPrint);

      const koMarkup = serializeTemplate(renderPermissionBadge(state.document, effective, "ko"));
      expect(koMarkup).toContain(c.koBadge);
      expect(koMarkup).toContain(c.koPrint);
    }
  });

  it("disables print button in toolbar for both user and unknown when respectPermissions=true", () => {
    const baseActions = {
      sidebarOpen: false,
      searchOpen: false,
      viewMode: "continuous" as const,
      theme: "light" as const,
      signatureReport: null,
      signaturePanelOpen: false,
      onToggleSignaturePanel: vi.fn(),
      onToggleSidebar: vi.fn(),
      onToggleSearch: vi.fn(),
      onOpenFileClick: vi.fn(),
      onFileInputChange: vi.fn(),
      onMergePdfClick: vi.fn(),
      onMergePdfFile: vi.fn(),
      onSavePdf: vi.fn(),
      onFlattenPdf: vi.fn(),
      onGoToPage: vi.fn(),
      onZoomChange: vi.fn(),
      onFitWidth: vi.fn(),
      onFitPage: vi.fn(),
      onViewModeChange: vi.fn(),
      onRotate: vi.fn(),
      onPrint: vi.fn(),
      onToggleTheme: vi.fn(),
    };

    for (const [level, expectedDisabled] of [
      ["owner", false],
      ["user", true],
      ["unknown", true],
    ] as const) {
      const state = makeViewerState({
        permissions: RESTRICTED,
        openedWithOwnerPassword: level === "owner",
        permissionAccessLevel: level,
      });
      const permissions = resolveEffectiveUiPermissions(state.document, true);
      const toolbarTpl = renderViewerToolbar({
        ...baseActions,
        viewerState: state,
        permissions,
        locale: "ko",
        messages: koMessages.ui,
      });
      const templates = collectTemplates(toolbarTpl);
      const printTpl = templates.find((t) => t.strings[0]?.includes('<button data-action="print"'));
      expect(printTpl, `${level} print button template`).toBeDefined();
      expect(printTpl?.values[0], `${level} print disabled`).toBe(expectedDisabled);
      const markup = serializeTemplate(toolbarTpl);
      expect(markup).toContain(`data-permission-access=${level}`);
    }

    // When respectPermissions is false, note explains restrictions are not blocked.
    const unknownState = makeViewerState({
      permissions: RESTRICTED,
      permissionAccessLevel: "unknown",
    });
    const markup = serializeTemplate(
      renderPermissionBadge(
        unknownState.document,
        resolveEffectiveUiPermissions(unknownState.document, false),
        "en",
      ),
    );
    expect(markup).toContain("respectPermissions is off");
    expect(enMessages.ui.print).toBe("Print");
  });
});
