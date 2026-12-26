import type { TrustedTypesPolicyLike } from "@vellum/core";
import { LitElement } from "lit";
import { property } from "lit/decorators.js";

// Omission and an explicit empty allowlist have different meanings.
export function readOptionList(value: string | null): string[] | undefined {
  return value === null
    ? undefined
    : value
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
}

/** Host policy shared by document surfaces. Array properties also accept CSV attributes. */
export abstract class ViewerOptionsElement extends LitElement {
  @property({ attribute: false }) trustedTypesPolicy?: TrustedTypesPolicyLike;
  @property({ attribute: "trusted-root-fingerprints", converter: readOptionList })
  trustedRootFingerprints?: readonly string[];
  @property({ attribute: "allowed-asset-origins", converter: readOptionList })
  allowedAssetOrigins?: readonly string[];
  @property({ attribute: "allowed-adapters", converter: readOptionList })
  allowedAdapters?: readonly string[];
  private linkDomains?: readonly string[];
  private genericNames = false;
  private genericTitle = false;
  protected syncViewerOption?(update: (viewer: ViewerOptionsElement) => void): void;
  @property({ attribute: "allowed-link-domains", converter: readOptionList })
  get allowedLinkDomains(): readonly string[] | undefined {
    return this.linkDomains;
  }
  set allowedLinkDomains(value: readonly string[] | undefined) {
    this.linkDomains = value;
    this.syncViewerOption?.((viewer) => {
      viewer.allowedLinkDomains = value;
    });
  }
  @property({ type: Boolean, attribute: "generic-download-names" })
  get genericDownloadNames(): boolean {
    return this.genericNames;
  }
  set genericDownloadNames(value: boolean) {
    this.genericNames = value;
    this.syncViewerOption?.((viewer) => {
      viewer.genericDownloadNames = value;
    });
  }
  @property({ type: Boolean, attribute: "generic-print-title" })
  get genericPrintTitle(): boolean {
    return this.genericTitle;
  }
  set genericPrintTitle(value: boolean) {
    this.genericTitle = value;
    this.syncViewerOption?.((viewer) => {
      viewer.genericPrintTitle = value;
    });
  }
  @property({ attribute: "disabled-elements", converter: (value) => readOptionList(value) ?? [] })
  disabledElements: string[] = [];
  @property({ type: Boolean, attribute: "hide-address-headers" }) hideAddressHeaders = false;
  @property({ type: Boolean, attribute: "restrict-to-own-author" }) restrictToOwnAuthor = false;
  @property({ type: Number, attribute: "memory-budget-bytes" }) memoryBudgetBytes?: number;
  @property({ type: Number, attribute: "max-document-bytes" }) maxDocumentBytes?: number;
  @property({ type: String, attribute: "current-user" }) currentUser = "";
  @property({ type: Boolean, attribute: "respect-permissions" }) respectPermissions = false;
  @property({ type: Boolean, attribute: "read-only" }) readOnly = false;
  @property({ type: Boolean, attribute: "disable-forms" }) disableForms = false;
  @property({ type: Boolean, attribute: "disable-text-selection" }) disableTextSelection = false;
  @property({ type: Boolean, attribute: "keep-selected-tool" }) keepSelectedTool = false;
  @property({ type: Boolean, attribute: "disable-context-menu" }) disableContextMenu = false;
}
