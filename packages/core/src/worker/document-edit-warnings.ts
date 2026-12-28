/** What an edit warns of stays with the document, where viewers look for warnings (#2538). */
export function keepWarnings(
  info: { warnings?: string[] } | undefined,
  warnings: readonly string[] | undefined,
): void {
  if (info && warnings?.length)
    info.warnings = [...new Set([...(info.warnings ?? []), ...warnings])];
}
