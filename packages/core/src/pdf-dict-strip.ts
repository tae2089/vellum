function isPdfDelimiterOrSpace(ch: string | undefined): boolean {
  return ch === undefined || /[\s/<>[\]()]/.test(ch);
}

function skipBalancedParens(text: string, start: number): number {
  let i = start + 1;
  let depth = 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    i += 1;
  }
  return i;
}

function stepBalancedToken(
  text: string,
  i: number,
  state: { dictDepth: number; arrDepth: number },
): number {
  const ch = text[i];
  if (ch === "(") return skipBalancedParens(text, i);
  if (ch === "<" && text[i + 1] === "<") {
    state.dictDepth += 1;
    return i + 2;
  }
  if (ch === ">" && text[i + 1] === ">") {
    state.dictDepth -= 1;
    return i + 2;
  }
  if (ch === "<") {
    let j = i + 1;
    while (j < text.length && text[j] !== ">") j += 1;
    return j + 1;
  }
  if (ch === "[") state.arrDepth += 1;
  else if (ch === "]") state.arrDepth -= 1;
  return i + 1;
}

function skipBalancedDictOrArray(text: string, start: number): number {
  const state = { dictDepth: 0, arrDepth: 0 };
  let i = start;
  while (i < text.length) {
    i = stepBalancedToken(text, i, state);
    if (state.dictDepth === 0 && state.arrDepth === 0) return i;
  }
  return i;
}

function skipPdfValue(text: string, start: number): number {
  let i = start;
  while (i < text.length && /\s/.test(text[i] ?? "")) i += 1;
  if (i >= text.length) return i;
  const ch = text[i];
  if (ch === "(") return skipBalancedParens(text, i);
  if (ch === "[" || (ch === "<" && text[i + 1] === "<")) {
    return skipBalancedDictOrArray(text, i);
  }
  if (ch === "<") {
    i += 1;
    while (i < text.length && text[i] !== ">") i += 1;
    return i < text.length ? i + 1 : i;
  }
  const refMatch = /^\d+\s+\d+\s+R(?=$|[\s/<>[\]()])/.exec(text.slice(i));
  if (refMatch) return i + refMatch[0].length;
  if (ch === "/") i += 1;
  while (i < text.length && !isPdfDelimiterOrSpace(text[i])) i += 1;
  return i;
}

/**
 * Removes every occurrence of `key` and its full balanced PDF value (including nested
 * `<< ... >>`, `[ ... ]`, escaped `(...)`, `<...>`, `N G R`, or `/Name`) (#418).
 */
export function stripBalancedPdfDictEntry(
  dictText: string,
  key: string,
): { text: string; removed: number } {
  let out = "";
  let i = 0;
  let removed = 0;
  while (i < dictText.length) {
    const ch = dictText[i];
    if (ch === "(") {
      const end = skipBalancedParens(dictText, i);
      out += dictText.slice(i, end);
      i = end;
      continue;
    }
    if (
      dictText.startsWith(key, i) &&
      (i === 0 || isPdfDelimiterOrSpace(dictText[i - 1])) &&
      isPdfDelimiterOrSpace(dictText[i + key.length])
    ) {
      const valueEnd = skipPdfValue(dictText, i + key.length);
      removed += 1;
      i = valueEnd;
      continue;
    }
    out += ch ?? "";
    i += 1;
  }
  return { text: out, removed };
}
