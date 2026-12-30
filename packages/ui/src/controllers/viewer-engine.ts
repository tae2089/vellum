import { type TrustedTypesPolicyLike, VellumEngine, type VellumLocale } from "@vellum-sdk/core";

interface ViewerEngineOptions {
  assetsPath: string;
  customFontUrl: string;
  fontIntegrity?: Readonly<Record<string, string>>;
  disableBrowserFontSubstitution: boolean;
  locale: VellumLocale;
  maxDocumentBytes?: number;
  trustedTypesPolicy?: TrustedTypesPolicyLike;
  trustedRootFingerprints?: readonly string[];
  allowedAdapters?: readonly string[];
  allowedAssetOrigins?: readonly string[];
  allowedLinkDomains?: readonly string[];
  hideAddressHeaders?: boolean;
}

/** The engine snapshots these values when loading begins, without replacing the active document. */
export function createViewerEngine(host: ViewerEngineOptions): VellumEngine {
  return new VellumEngine({
    get trustedTypesPolicy() {
      return host.trustedTypesPolicy;
    },
    get assetsPath() {
      return host.assetsPath;
    },
    get customFontUrl() {
      return host.customFontUrl || undefined;
    },
    get fontIntegrity() {
      return host.fontIntegrity;
    },
    get disableBrowserFontSubstitution() {
      return host.disableBrowserFontSubstitution;
    },
    get locale() {
      return host.locale;
    },
    get maxDocumentBytes() {
      return host.maxDocumentBytes ?? undefined;
    },
    get allowedAdapters() {
      return host.allowedAdapters;
    },
    get allowedAssetOrigins() {
      return host.allowedAssetOrigins;
    },
    get allowedLinkDomains() {
      return host.allowedLinkDomains?.slice();
    },
    get trustedRootFingerprints() {
      return host.trustedRootFingerprints;
    },
    get hideAddressHeaders() {
      return host.hideAddressHeaders || undefined;
    },
  });
}
