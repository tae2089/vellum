import { assertOfficeXmlDepth } from "./office-limits.js";
import { type BalancedTagMatch, visitOfficeTags } from "./office-xml-balance.js";

interface ChildOpening {
  tag: string;
  attrs: string;
  start: number;
  openEnd: number;
}

function childSpan(
  xml: string,
  opening: ChildOpening,
  closeStart: number,
  end: number,
  selfClosing: boolean,
): BalancedTagMatch {
  return {
    ...opening,
    end,
    closeStart,
    selfClosing,
    body: xml.slice(opening.openEnd, closeStart),
    full: xml.slice(opening.start, end),
  };
}

/** Reads balanced, direct children of an element's XML body in document order. */
export function readOfficeDirectChildren(xml: string): BalancedTagMatch[] {
  const children: BalancedTagMatch[] = [];
  const stack: string[] = [];
  let opening: ChildOpening | undefined;
  let malformed = false;
  visitOfficeTags(xml, (tag, attrs, start, closing, selfClosing, end) => {
    if (malformed) return;
    if (closing) {
      if (stack.pop() !== tag) {
        malformed = true;
        return;
      }
      if (stack.length === 0 && opening) {
        children.push(childSpan(xml, opening, start, end, false));
        opening = undefined;
      }
      return;
    }
    assertOfficeXmlDepth(stack.length + 1);
    if (stack.length === 0) {
      const child = { tag, attrs, start, openEnd: end };
      if (selfClosing) children.push(childSpan(xml, child, end, end, true));
      else opening = child;
    }
    if (!selfClosing) stack.push(tag);
  });
  return children;
}
