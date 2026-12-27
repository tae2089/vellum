export const DEFAULT_MAX_DOCX_HYPERLINK_LENGTH = 2048;
export const DEFAULT_MAX_DOCX_RUN_COUNT = 100_000;
export const DEFAULT_MAX_DOCX_UNIQUE_LINKS = 4_096;
export const DEFAULT_MAX_DOCX_FIELD_INSTR_LENGTH = 4_096;

export interface DocxRunBudgetOptions {
  maxRuns?: number;
  maxHyperlinkLength?: number;
  maxUniqueLinks?: number;
  maxFieldInstrLength?: number;
  warnings?: string[];
}

export interface DocxRunBudget {
  readonly maxRuns: number;
  readonly maxHyperlinkLength: number;
  readonly maxUniqueLinks: number;
  readonly maxFieldInstrLength: number;
  runCount: number;
  droppedRuns: number;
  runsTruncated: boolean;
  oversizedLinkCount: number;
  droppedUniqueLinkCount: number;
  sharedLinkHits: number;
  readonly linkPool: Map<string, string>;
  readonly warnings: string[];
  internHyperlink(rawUrl: string | undefined): string | undefined;
  tryConsumeRun(): boolean;
  canConsumeRun(): boolean;
}

function pushOnce(warnings: string[], flag: { emitted: boolean }, message: string): void {
  if (flag.emitted) return;
  flag.emitted = true;
  if (!warnings.includes(message)) warnings.push(message);
}

/**
 * Creates a document-scoped hyperlink interning pool and text-run count budget (#1481).
 * Identical link URLs share a single canonical string instance instead of copying per run.
 */
export function createDocxRunBudget(options: DocxRunBudgetOptions = {}): DocxRunBudget {
  const maxRuns = options.maxRuns ?? DEFAULT_MAX_DOCX_RUN_COUNT;
  const maxHyperlinkLength = options.maxHyperlinkLength ?? DEFAULT_MAX_DOCX_HYPERLINK_LENGTH;
  const maxUniqueLinks = options.maxUniqueLinks ?? DEFAULT_MAX_DOCX_UNIQUE_LINKS;
  const maxFieldInstrLength = options.maxFieldInstrLength ?? DEFAULT_MAX_DOCX_FIELD_INSTR_LENGTH;
  const warnings = options.warnings ?? [];
  const linkPool = new Map<string, string>();
  const runFlag = { emitted: false };
  const linkLenFlag = { emitted: false };
  const uniqueLinkFlag = { emitted: false };

  const budget: DocxRunBudget = {
    maxRuns,
    maxHyperlinkLength,
    maxUniqueLinks,
    maxFieldInstrLength,
    runCount: 0,
    droppedRuns: 0,
    runsTruncated: false,
    oversizedLinkCount: 0,
    droppedUniqueLinkCount: 0,
    sharedLinkHits: 0,
    linkPool,
    warnings,
    internHyperlink(rawUrl: string | undefined): string | undefined {
      if (!rawUrl) return undefined;
      if (rawUrl.length > maxHyperlinkLength) {
        budget.oversizedLinkCount += 1;
        pushOnce(
          warnings,
          linkLenFlag,
          `DOCX hyperlink exceeded maximum length (${maxHyperlinkLength}) and was omitted.`,
        );
        return undefined;
      }
      const existing = linkPool.get(rawUrl);
      if (existing !== undefined) {
        budget.sharedLinkHits += 1;
        return existing;
      }
      if (linkPool.size >= maxUniqueLinks) {
        budget.droppedUniqueLinkCount += 1;
        pushOnce(
          warnings,
          uniqueLinkFlag,
          `DOCX unique hyperlink limit (${maxUniqueLinks}) reached — additional links were omitted.`,
        );
        return undefined;
      }
      // Store a single canonical copy shared by reference across all runs using this URL.
      linkPool.set(rawUrl, rawUrl);
      return rawUrl;
    },
    canConsumeRun(): boolean {
      return budget.runCount < maxRuns;
    },
    tryConsumeRun(): boolean {
      if (budget.runCount >= maxRuns) {
        budget.runsTruncated = true;
        budget.droppedRuns += 1;
        pushOnce(
          warnings,
          runFlag,
          `DOCX text run limit (${maxRuns}) reached — remaining runs were truncated.`,
        );
        return false;
      }
      budget.runCount += 1;
      return true;
    },
  };
  return budget;
}
