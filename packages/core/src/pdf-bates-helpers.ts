import type { EmbeddedTtfMetrics } from "./adapters/docx/docx-pdf-font.js";
import { VellumError } from "./errors.js";
import type { BatesStampOptions } from "./pdf-bates-stamp.js";
import { helveticaWidth1000 } from "./pdf-helvetica-width.js";

/** Formats a zero-padded Bates number label for a 0-based page offset (#737). */
export function formatBatesNumber(pageOffset: number, options: BatesStampOptions = {}): string {
  const start = options.startNumber ?? 1;
  const digits = Math.max(1, Math.min(16, Math.trunc(options.digits ?? 6)));
  const num = String(Math.max(0, Math.trunc(start + pageOffset))).padStart(digits, "0");
  return `${options.prefix ?? ""}${num}${options.suffix ?? ""}`;
}

/** Replaces `{page}`, `{total}`, and `{bates}` tokens literally (safe for `$&` / `$$`) (#737, #1316). */
export function interpolateStampTokens(
  template: string,
  pageNumber: number,
  totalPages: number,
  bates: string,
): string {
  return template
    .replaceAll("{page}", () => String(pageNumber))
    .replaceAll("{total}", () => String(totalPages))
    .replaceAll("{bates}", () => bates);
}

/** Returns true if any header/footer template embeds the `{bates}` token (#1316). */
function hasBatesTemplateToken(options: BatesStampOptions): boolean {
  return [
    options.headerLeft,
    options.headerCenter,
    options.headerRight,
    options.footerLeft,
    options.footerCenter,
    options.footerRight,
  ].some((tpl) => typeof tpl === "string" && tpl.includes("{bates}"));
}

/** Header-only jobs do not add a number unless a template asks for it. */
export function hasBatesNumbering(options: BatesStampOptions): boolean {
  return Boolean(
    options.prefix ||
      options.suffix ||
      options.startNumber !== undefined ||
      options.digits !== undefined ||
      hasBatesTemplateToken(options),
  );
}

/** Returns the raw header/footer template occupying the same corner as `pos` (#1314). */
export function getSlotTemplateForPosition(
  options: BatesStampOptions,
  pos: NonNullable<BatesStampOptions["position"]>,
): string | undefined {
  switch (pos) {
    case "top-left":
      return options.headerLeft;
    case "top-right":
      return options.headerRight;
    case "bottom-left":
      return options.footerLeft;
    default:
      return options.footerRight;
  }
}

/** Resolves non-overlapping standalone Bates position, or `null` if embedded in that slot (#1314). */
export function resolveBatesPosition(
  options: BatesStampOptions,
  topY: number,
  botY: number,
  fontSize: number,
): { align: "left" | "right"; y: number } | null {
  const pos = options.position ?? "bottom-right";
  const slotTpl = getSlotTemplateForPosition(options, pos);
  if (slotTpl?.includes("{bates}")) return null;
  const isTop = pos.startsWith("top");
  const baseY = isTop ? topY : botY;
  const offset = slotTpl?.trim() ? (isTop ? -(fontSize + 3) : fontSize + 3) : 0;
  return { align: pos.endsWith("left") ? "left" : "right", y: baseY + offset };
}

/** Measure and write the same one-byte text even for a missing TTF. */
export function helveticaStampText(text: string): string {
  return text.replace(/[^\x20-\xff]/gu, "?");
}

/** Match the advances actually used by Tj (no kerning or additional spacing). */
export function fitStampText(
  text: string,
  fontSize: number,
  available: number,
  metrics: EmbeddedTtfMetrics | null,
): { width: number; scale: number } {
  if (
    !Number.isFinite(available) ||
    available <= 0 ||
    !Number.isFinite(fontSize) ||
    fontSize <= 0
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "A stamp needs a positive font size and space between the margins.",
    );
  }
  let units = 0;
  if (metrics) {
    const fallback = metrics.cmap.get(0x3f);
    for (const char of text) {
      const gid = metrics.cmap.get(char.codePointAt(0) ?? 0x3f) ?? fallback;
      // The CID font declares /DW 1000 for unmapped glyphs.
      units += gid === undefined ? 1000 : metrics.getAdvanceWidth1000(gid);
    }
  } else {
    for (const ch of helveticaStampText(text)) units += helveticaWidth1000(ch.charCodeAt(0));
  }
  const width = (units * fontSize) / 1000;
  if (width > available) return { width: available, scale: available / width };
  return { width, scale: 1 };
}
