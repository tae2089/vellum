import type { TrustedTypesPolicyLike, VellumLocale, ViewerTheme } from "@vellum/ui/viewer";
import type { CSSProperties } from "react";

export interface ViewerOptions {
  assetsPath?: string;
  trustedTypesPolicy?: TrustedTypesPolicyLike;
  trustedRootFingerprints?: readonly string[];
  allowedAdapters?: readonly string[];
  allowedAssetOrigins?: readonly string[];
  allowedLinkDomains?: readonly string[];
  disabledElements?: readonly string[];
  restrictToOwnAuthor?: boolean;
  hideAddressHeaders?: boolean;
  genericDownloadNames?: boolean;
  genericPrintTitle?: boolean;
  readOnly?: boolean;
  respectPermissions?: boolean;
  currentUser?: string;
  memoryBudgetBytes?: number;
  theme?: ViewerTheme;
  locale?: VellumLocale;
  disableForms?: boolean;
  disableTextSelection?: boolean;
  keepSelectedTool?: boolean;
  disableContextMenu?: boolean;
  maxDocumentBytes?: number;
  className?: string;
  style?: CSSProperties;
}

export function viewerAttributes(props: ViewerOptions) {
  const style: CSSProperties = { width: "100%", height: "100%", ...props.style };
  return {
    "assets-path": props.assetsPath ?? "/vellum-assets",
    "trusted-root-fingerprints": props.trustedRootFingerprints?.join(","),
    "allowed-adapters": props.allowedAdapters?.join(","),
    "allowed-asset-origins": props.allowedAssetOrigins?.join(","),
    "allowed-link-domains": props.allowedLinkDomains?.join(","),
    "disabled-elements": props.disabledElements?.join(","),
    "restrict-to-own-author": props.restrictToOwnAuthor ? "" : undefined,
    "hide-address-headers": props.hideAddressHeaders ? "" : undefined,
    "generic-download-names": props.genericDownloadNames ? "" : undefined,
    "generic-print-title": props.genericPrintTitle ? "" : undefined,
    "respect-permissions": props.respectPermissions ? "" : undefined,
    "read-only": props.readOnly ? "" : undefined,
    "current-user": props.currentUser,
    "memory-budget-bytes": props.memoryBudgetBytes?.toString(),
    "disable-forms": props.disableForms ? "" : undefined,
    "disable-text-selection": props.disableTextSelection ? "" : undefined,
    "keep-selected-tool": props.keepSelectedTool ? "" : undefined,
    "disable-context-menu": props.disableContextMenu ? "" : undefined,
    "max-document-bytes": props.maxDocumentBytes?.toString(),
    theme: props.theme ?? "light",
    locale: props.locale ?? "en",
    class: props.className,
    style,
  };
}
