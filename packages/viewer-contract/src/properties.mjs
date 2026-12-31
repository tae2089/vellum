// Defaults are fresh per element. "list" distinguishes omission from an empty allowlist.
const prop = (type, initial, extra = {}) => ({ type, initial, ...extra });
const flag = prop("boolean", false);
const list = prop("readonly string[]", undefined, { converter: "list" });
const size = prop("number", undefined);
const options = {
  trustedTypesPolicy: prop("TrustedTypesPolicyLike", undefined, { attribute: false }),
  trustedRootFingerprints: list,
  allowedAssetOrigins: list,
  allowedAdapters: list,
  allowedLinkDomains: { ...list, accessor: true },
  genericDownloadNames: { ...flag, accessor: true },
  genericPrintTitle: { ...flag, accessor: true },
  disabledElements: prop("string[]", [], { converter: "elements" }),
  hideAddressHeaders: flag,
  restrictToOwnAuthor: flag,
  memoryBudgetBytes: size,
  maxDocumentBytes: size,
  currentUser: prop("string", ""),
  respectPermissions: flag,
  readOnly: flag,
  disableForms: flag,
  disableTextSelection: flag,
  keepSelectedTool: flag,
  disableContextMenu: flag,
};
const common = {
  ...options,
  theme: prop("ViewerTheme", "light", { reflect: true }),
  locale: prop("VellumLocale", "en"),
  assetsPath: prop("string", "/vellum-assets"),
};
function properties(fields) {
  return Object.fromEntries(
    Object.entries(fields).map(([name, field]) => [
      name,
      {
        attribute: name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
        phase: name === "src" ? "source" : "options",
        shared: name in options,
        ...field,
      },
    ]),
  );
}
export const viewerProperties = properties({
  ...common,
  hideBars: flag,
  maskAuthors: { ...flag, reflect: true },
  maskFormValues: { ...flag, reflect: true },
  maxCachedPages: prop("number", 14),
  customFontUrl: prop("string", ""),
  fontIntegrity: prop("Readonly<Record<string, string>>", undefined, { attribute: false }),
  disableBrowserFontSubstitution: flag,
  fileAccept: prop("string", ""),
  redactionFillColor: prop("string", "#000000"),
  redactionOutlineColor: prop("string", "#ef4444"),
  minRsaKeyBits: size,
  minEcKeyBits: size,
  requireRevocationCheck: flag,
  warnOnUnload: prop("boolean", true),
  autoRecover: flag,
  src: prop("string", "", { input: "DocumentSource" }),
});
export const workspaceProperties = properties({
  ...common,
  maskTitles: flag,
  splitMode: { ...flag, accessor: true, reflect: true },
});
