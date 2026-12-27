import { decodeHtmlEntities, readTagAttribute } from "./email-html-entities.js";

const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));

const VOID_TAGS = words("area base br col embed hr img input link meta param source track wbr");
const CELL_TAGS = words("td th");
const ROW_TAGS = words("tr");
const SECTION_TAGS = words("tbody thead tfoot");
const TABLE_PART_TAGS = new Set([...CELL_TAGS, ...ROW_TAGS, ...SECTION_TAGS, "table"]);
const HEADING_TAGS = words("h1 h2 h3 h4 h5 h6");
const DEFINITION_TAGS = words("dd dt");
const FORMATTING_TAGS = words("a b big code em font i nobr s small strike strong tt u");
const BLOCK_TAGS = words(
  "address article aside blockquote center details dialog dir div dl fieldset figcaption figure " +
    "footer form header main menu nav ol pre section summary ul",
);

/** Block start tags that implicitly end an open `<p>` (HTML §13.2.6.4.7). */
const P_CLOSING_TAGS = new Set([
  ...BLOCK_TAGS,
  ...HEADING_TAGS,
  ...DEFINITION_TAGS,
  ...words("hr li p table"),
]);
/** Elements that end tags of enclosing elements cannot cross. */
const SCOPE_TAGS = words("applet body button caption html marquee object table td template th");
const LIST_SCOPE_TAGS = new Set([...SCOPE_TAGS, "ol", "ul"]);
const TABLE_SCOPE_TAGS = words("html table template");
const SPECIAL_TAGS = new Set([
  ...SCOPE_TAGS,
  ...BLOCK_TAGS,
  ...HEADING_TAGS,
  ...DEFINITION_TAGS,
  ...TABLE_PART_TAGS,
  ...words("li p"),
]);
/** An open list item is implicitly ended across these, but not across other special elements. */
const ITEM_BARRIER_TAGS = new Set([...SPECIAL_TAGS].filter((t) => !/^(?:address|div|p)$/.test(t)));

/** Bounds each ancestor search so unbalanced markup stays linear (#1290). */
const MAX_ANCESTOR_SCAN = 256;

/** Text that ends the string, bracketed group or comment opening at `i`, if one opens there. */
function cssGroupEnd(css: string, i: number): string | undefined {
  const ch = css[i];
  if (ch === '"' || ch === "'") return ch;
  if (ch === "(") return ")";
  return css.startsWith("/*", i) ? "*/" : undefined;
}

/** Splits at top-level semicolons and drops comments; an unclosed group runs to the end. */
function splitDeclarations(css: string, step: () => void): string[] {
  const out: string[] = [];
  let current = "";
  let i = 0;
  while (i < css.length) {
    step();
    const groupEnd = cssGroupEnd(css, i);
    if (groupEnd) {
      const end = css.indexOf(groupEnd, i + groupEnd.length);
      const next = end < 0 ? css.length : end + groupEnd.length;
      current += groupEnd === "*/" ? " " : css.slice(i, next);
      i = next;
      continue;
    }
    if (css[i] === ";") {
      out.push(current);
      current = "";
    } else current += css[i];
    i += 1;
  }
  out.push(current);
  return out;
}

/** Resolves the inline `display` value; only a whole `display` property counts. */
function inlineDisplay(style: string, step: () => void): string | undefined {
  let value: string | undefined;
  let important = false;
  for (const declaration of splitDeclarations(style, step)) {
    const colon = declaration.indexOf(":");
    if (colon < 0 || declaration.slice(0, colon).trim().toLowerCase() !== "display") continue;
    const raw = declaration
      .slice(colon + 1)
      .trim()
      .toLowerCase();
    const bang = raw.lastIndexOf("!");
    const isImportant = bang >= 0 && raw.slice(bang + 1).trim() === "important";
    if (important && !isImportant) continue;
    important = isImportant;
    value = isImportant ? raw.slice(0, bang).trim() : raw;
  }
  return value || undefined;
}

/** An inline `display` wins over the `hidden` attribute, as in browsers. */
function isHiddenElement(attrs: string, step: () => void): boolean {
  if (!attrs) return false;
  const style = readTagAttribute(attrs, "style", step);
  const display = style ? inlineDisplay(decodeHtmlEntities(style, step), step) : undefined;
  if (display !== undefined) return display === "none";
  return readTagAttribute(attrs, "hidden", step) !== undefined;
}

/**
 * Tracks open elements closely enough to know where a hidden element ends, including implied
 * and misnested end tags, so that content after it is never hidden by mistake (#2500).
 */
export class HiddenContentTracker {
  private readonly stack: string[] = [];
  private readonly openCounts = new Map<string, number>();
  private hiddenIndex = -1;

  constructor(private readonly step: () => void) {}

  get hidden(): boolean {
    return this.hiddenIndex >= 0;
  }

  /** Returns whether the start tag produces visible output. */
  open(name: string, attrs: string): boolean {
    this.closeImplied(name);
    if (this.hidden) {
      if (!VOID_TAGS.has(name)) this.push(name);
      return false;
    }
    const hides = isHiddenElement(attrs, this.step);
    if (VOID_TAGS.has(name)) return !hides;
    if (hides) this.hiddenIndex = this.stack.length;
    this.push(name);
    return !hides;
  }

  /** Returns whether the end tag belongs to visible content. */
  close(name: string): boolean {
    const hiddenIndex = this.hiddenIndex;
    const index = this.closeExplicit(name);
    return hiddenIndex < 0 || (!this.hidden && index !== hiddenIndex);
  }

  private push(name: string): void {
    this.stack.push(name);
    this.openCounts.set(name, (this.openCounts.get(name) ?? 0) + 1);
  }

  private find(names: ReadonlySet<string>, barriers: ReadonlySet<string>): number {
    let open = false;
    for (const name of names) open ||= (this.openCounts.get(name) ?? 0) > 0;
    if (!open) return -1;
    const lowest = Math.max(0, this.stack.length - MAX_ANCESTOR_SCAN);
    for (let i = this.stack.length - 1; i >= lowest; i--) {
      this.step();
      const name = this.stack[i] ?? "";
      if (names.has(name)) return i;
      if (barriers.has(name)) return -1;
    }
    return -1;
  }

  private forget(names: readonly string[]): void {
    for (const name of names) this.openCounts.set(name, (this.openCounts.get(name) ?? 1) - 1);
  }

  private popThrough(names: ReadonlySet<string>, barriers: ReadonlySet<string>): number {
    const index = this.find(names, barriers);
    if (index < 0) return -1;
    this.forget(this.stack.splice(index));
    if (this.hiddenIndex >= index) this.hiddenIndex = -1;
    return index;
  }

  /** A formatting end tag also ends its element across open blocks, which themselves stay open. */
  private removeFormatting(name: string): number {
    const index = this.find(new Set([name]), SCOPE_TAGS);
    if (index < 0) return -1;
    this.forget(this.stack.splice(index, 1));
    if (this.hiddenIndex === index) this.hiddenIndex = -1;
    else if (this.hiddenIndex > index) this.hiddenIndex -= 1;
    return index;
  }

  private closeImplied(name: string): void {
    if (name === "li") this.popThrough(new Set(["li"]), ITEM_BARRIER_TAGS);
    else if (DEFINITION_TAGS.has(name)) this.popThrough(DEFINITION_TAGS, ITEM_BARRIER_TAGS);
    else if (CELL_TAGS.has(name)) this.popThrough(CELL_TAGS, TABLE_SCOPE_TAGS);
    else if (ROW_TAGS.has(name) || SECTION_TAGS.has(name)) {
      this.popThrough(CELL_TAGS, TABLE_SCOPE_TAGS);
      this.popThrough(ROW_TAGS, TABLE_SCOPE_TAGS);
      if (SECTION_TAGS.has(name)) this.popThrough(SECTION_TAGS, TABLE_SCOPE_TAGS);
    }
    if (P_CLOSING_TAGS.has(name)) this.popThrough(new Set(["p"]), SCOPE_TAGS);
  }

  private closeExplicit(name: string): number {
    if (name === "body" || name === "html") return -1;
    if (FORMATTING_TAGS.has(name)) return this.removeFormatting(name);
    if (TABLE_PART_TAGS.has(name)) return this.popThrough(new Set([name]), TABLE_SCOPE_TAGS);
    if (HEADING_TAGS.has(name)) return this.popThrough(HEADING_TAGS, SCOPE_TAGS);
    if (name === "li") return this.popThrough(new Set([name]), LIST_SCOPE_TAGS);
    return this.popThrough(new Set([name]), SPECIAL_TAGS.has(name) ? SCOPE_TAGS : SPECIAL_TAGS);
  }
}
