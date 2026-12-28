/** DrawingML percentages can be thousandths of a percent or literal percentages. */
export function parseDrawingPercent(value: string | null | undefined): number | undefined {
  const token = value?.trim() ?? "";
  if (!/^[+-]?(?:\d+|(?:\d+(?:\.\d*)?|\.\d+)%)$/.test(token)) return undefined;
  const ratio = Number.parseFloat(token) / (token.endsWith("%") ? 100 : 100000);
  return Number.isFinite(ratio) ? ratio : undefined;
}
