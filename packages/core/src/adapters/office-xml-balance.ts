export interface BalancedTagMatch {
  tag: string;
  attrs: string;
  body: string;
  full: string;
  start: number;
  end: number;
}

function stepOpenTag(
  xml: string,
  pos: number,
  tagLen: number,
): { nextCursor: number; depthDelta: number } | null {
  const afterName = xml[pos + tagLen] ?? "";
  if (afterName !== ">" && afterName !== "/" && !/\s/.test(afterName)) {
    return { nextCursor: pos + tagLen, depthDelta: 0 };
  }
  const gt = xml.indexOf(">", pos + tagLen);
  if (gt === -1) return null;
  return { nextCursor: gt + 1, depthDelta: xml[gt - 1] === "/" ? 0 : 1 };
}

/** Finds the matching closing tag index for an opening tag at `bodyStart`, handling nesting. */
function findBalancedClose(
  xml: string,
  tag: string,
  bodyStart: number,
): { bodyEnd: number; end: number } | null {
  const openToken = `<${tag}`;
  const closeToken = `</${tag}>`;
  let depth = 1;
  let cursor = bodyStart;
  while (cursor < xml.length && depth > 0) {
    const nextOpen = xml.indexOf(openToken, cursor);
    const nextClose = xml.indexOf(closeToken, cursor);
    if (nextClose === -1) return null;
    if (nextOpen !== -1 && nextOpen < nextClose) {
      const step = stepOpenTag(xml, nextOpen, openToken.length);
      if (!step) return null;
      depth += step.depthDelta;
      cursor = step.nextCursor;
      continue;
    }
    depth -= 1;
    if (depth === 0) return { bodyEnd: nextClose, end: nextClose + closeToken.length };
    cursor = nextClose + closeToken.length;
  }
  return null;
}

/** Finds all top-level balanced matches for any tag in `tagNames` inside `xml`. */
export function matchBalancedTags(xml: string, tagNames: readonly string[]): BalancedTagMatch[] {
  const results: BalancedTagMatch[] = [];
  const openPattern = new RegExp(`<(${tagNames.join("|")})(?=[\\s/>])([^>]*?)(\\/?)>`, "g");
  let cursor = 0;
  while (cursor < xml.length) {
    openPattern.lastIndex = cursor;
    const match = openPattern.exec(xml);
    if (!match) break;
    const tag = match[1] ?? "";
    const attrs = match[2] ?? "";
    const selfClose = match[3] === "/";
    const start = match.index;
    const afterOpen = start + match[0].length;
    if (selfClose) {
      results.push({ tag, attrs, body: "", full: match[0], start, end: afterOpen });
      cursor = afterOpen;
      continue;
    }
    const closed = findBalancedClose(xml, tag, afterOpen);
    if (!closed) {
      cursor = afterOpen;
      continue;
    }
    results.push({
      tag,
      attrs,
      body: xml.slice(afterOpen, closed.bodyEnd),
      full: xml.slice(start, closed.end),
      start,
      end: closed.end,
    });
    cursor = closed.end;
  }
  return results;
}

export function extractFirstBalancedBody(xml: string, tag: string): string | undefined {
  return matchBalancedTags(xml, [tag])[0]?.body;
}
