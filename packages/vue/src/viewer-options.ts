import type { TrustedTypesPolicyLike, VellumLocale, ViewerTheme } from "@vellum/ui/viewer";
import type { ExtractPropTypes, PropType } from "vue";

const list = { type: Array as PropType<readonly string[] | undefined>, default: undefined };

export const viewerProps = {
  assetsPath: { type: String, default: "/vellum-assets" },
  trustedTypesPolicy: { type: Object as PropType<TrustedTypesPolicyLike>, default: undefined },
  trustedRootFingerprints: list,
  allowedAdapters: list,
  allowedAssetOrigins: list,
  allowedLinkDomains: list,
  disabledElements: list,
  restrictToOwnAuthor: { type: Boolean, default: false },
  hideAddressHeaders: { type: Boolean, default: false },
  genericDownloadNames: { type: Boolean, default: false },
  genericPrintTitle: { type: Boolean, default: false },
  readOnly: { type: Boolean, default: false },
  respectPermissions: { type: Boolean, default: false },
  currentUser: { type: String, default: undefined },
  memoryBudgetBytes: { type: Number, default: undefined },
  theme: { type: String as PropType<ViewerTheme>, default: "light" },
  locale: { type: String as PropType<VellumLocale>, default: "en" },
  disableForms: { type: Boolean, default: false },
  disableTextSelection: { type: Boolean, default: false },
  keepSelectedTool: { type: Boolean, default: false },
  disableContextMenu: { type: Boolean, default: false },
  maxDocumentBytes: { type: Number, default: undefined },
};

export function viewerAttributes(props: ExtractPropTypes<typeof viewerProps>) {
  return {
    "assets-path": props.assetsPath,
    ".trustedTypesPolicy": props.trustedTypesPolicy,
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
    theme: props.theme,
    locale: props.locale,
    style: { width: "100%", height: "100%" },
  };
}
