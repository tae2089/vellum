import { DEFAULT_RUN_STYLE, type DocxRun } from "../docx-types.js";

const LIGHT_TEXT = "#ffffff";

function isDark(color: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16));
  return ((r ?? 255) * 0.299 + (g ?? 255) * 0.587 + (b ?? 255) * 0.114) / 255 < 0.4;
}

/**
 * Word draws "automatic" text white on a dark fill (#2570). Runs keep the default
 * colour until here, so a colour the author chose is never changed. The run's own
 * highlight or shading is what lies behind it; otherwise `background` does.
 */
export function contrastRuns(runs: DocxRun[], background: string | undefined): DocxRun[] {
  return runs.map((run) => {
    const behind = run.style.highlight ?? run.style.shading ?? background;
    if (run.style.color !== DEFAULT_RUN_STYLE.color || !behind || !isDark(behind)) return run;
    return { ...run, style: { ...run.style, color: LIGHT_TEXT } };
  });
}
