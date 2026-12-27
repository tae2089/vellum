// Deterministic Windows-style palette for DrawingML ST_SystemColorVal when a
// document omits lastClr. Do not depend on the viewer OS or its UI preferences.
const SYSTEM_COLORS: ReadonlyMap<string, string> = new Map([
  ["scrollbar", "#c8c8c8"],
  ["background", "#000000"],
  ["activeCaption", "#99b4d1"],
  ["inactiveCaption", "#bfcddb"],
  ["menu", "#f0f0f0"],
  ["window", "#ffffff"],
  ["windowFrame", "#646464"],
  ["menuText", "#000000"],
  ["windowText", "#000000"],
  ["captionText", "#000000"],
  ["activeBorder", "#b4b4b4"],
  ["inactiveBorder", "#f4f7fc"],
  ["appWorkspace", "#ababab"],
  ["highlight", "#0078d7"],
  ["highlightText", "#ffffff"],
  ["btnFace", "#f0f0f0"],
  ["btnShadow", "#a0a0a0"],
  ["grayText", "#6d6d6d"],
  ["btnText", "#000000"],
  ["inactiveCaptionText", "#434e54"],
  ["btnHighlight", "#ffffff"],
  ["3dDkShadow", "#696969"],
  ["3dLight", "#e3e3e3"],
  ["infoText", "#000000"],
  ["infoBk", "#ffffe1"],
  ["hotLight", "#0066cc"],
  ["gradientActiveCaption", "#b9d1ea"],
  ["gradientInactiveCaption", "#d7e4f2"],
  ["menuHighlight", "#3399ff"],
  ["menuBar", "#f0f0f0"],
]);

export function resolveSystemColor(name: string | null): string | null {
  return name === null ? null : (SYSTEM_COLORS.get(name) ?? null);
}
