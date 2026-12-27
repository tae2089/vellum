export interface StripPhoneticResult {
  text: string;
  steps: number;
  strippedCount: number;
}

function isTagNameBoundary(code: number): boolean {
  return (
    code <= 32 ||
    code === 62 || // '>'
    code === 47 // '/'
  );
}

function matchesRphOpen(xml: string, pos: number): boolean {
  if (pos + 4 > xml.length || xml.charCodeAt(pos) !== 60) return false;
  const c1 = xml.charCodeAt(pos + 1);
  const c2 = xml.charCodeAt(pos + 2);
  const c3 = xml.charCodeAt(pos + 3);
  if ((c1 !== 114 && c1 !== 82) || (c2 !== 112 && c2 !== 80) || (c3 !== 104 && c3 !== 72)) {
    return false;
  }
  return pos + 4 === xml.length || isTagNameBoundary(xml.charCodeAt(pos + 4));
}

function matchesRphClose(xml: string, pos: number): boolean {
  if (pos + 6 > xml.length) return false;
  if (xml.charCodeAt(pos) !== 60 || xml.charCodeAt(pos + 1) !== 47) return false;
  const c2 = xml.charCodeAt(pos + 2);
  const c3 = xml.charCodeAt(pos + 3);
  const c4 = xml.charCodeAt(pos + 4);
  if ((c2 !== 114 && c2 !== 82) || (c3 !== 112 && c3 !== 80) || (c4 !== 104 && c4 !== 72)) {
    return false;
  }
  return xml.charCodeAt(pos + 5) === 62;
}

function findRphEnd(xml: string, openIdx: number, tick: () => void): number | "no-gt" | "no-close" {
  const len = xml.length;
  let gtIdx = openIdx + 4;
  while (gtIdx < len && xml.charCodeAt(gtIdx) !== 62) {
    tick();
    gtIdx += 1;
  }
  if (gtIdx >= len) return "no-gt";
  tick();
  let prev = gtIdx - 1;
  while (prev > openIdx + 3 && xml.charCodeAt(prev) <= 32) prev -= 1;
  if (xml.charCodeAt(prev) === 47) return gtIdx + 1;
  for (let closeIdx = gtIdx + 1; closeIdx + 5 < len; closeIdx++) {
    tick();
    if (matchesRphClose(xml, closeIdx)) return closeIdx + 6;
  }
  return "no-close";
}

/**
 * Strips Japanese phonetic guide `<rPh ...>...</rPh>` blocks in strict linear O(n) time,
 * avoiding quadratic regex backtracking on unclosed `<rPh>` tags (#485, #580, #1657).
 */
export function stripPhoneticRunsWithStats(xml: string, onStep?: () => void): StripPhoneticResult {
  const len = xml.length;
  let steps = 0;
  let strippedCount = 0;
  if (len === 0) return { text: xml, steps: 0, strippedCount: 0 };

  let out = "";
  let chunkStart = 0;
  let i = 0;
  const tick = () => {
    steps += 1;
    onStep?.();
  };

  while (i < len) {
    tick();
    if (!matchesRphOpen(xml, i)) {
      i += 1;
      continue;
    }
    const endIdx = findRphEnd(xml, i, tick);
    if (endIdx === "no-gt" || endIdx === "no-close") break;
    out += xml.slice(chunkStart, i);
    strippedCount += 1;
    i = endIdx;
    chunkStart = i;
  }

  if (chunkStart === 0) return { text: xml, steps, strippedCount };
  return {
    text: chunkStart < len ? out + xml.slice(chunkStart) : out,
    steps,
    strippedCount,
  };
}

/** Strips Japanese phonetic guide `<rPh>...</rPh>` blocks in strict O(n) time (#485, #580, #1657). */
export function stripPhoneticRuns(xml: string, onStep?: () => void): string {
  return stripPhoneticRunsWithStats(xml, onStep).text;
}
