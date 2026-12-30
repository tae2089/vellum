interface StepLexerCallbacks {
  onText: (text: string) => void;
  onStatementEnd?: () => void;
  onStep?: () => void;
}

/** Separates STEP comments and statement delimiters across decoded text chunks. */
export function createStepLexer({ onText, onStatementEnd, onStep }: StepLexerCallbacks) {
  let quoted = false;
  let comment = false;
  let carry = "";

  function findSyntax(text: string, start: number): number {
    for (let index = start; index < text.length; index++) {
      onStep?.();
      const char = text[index];
      // A doubled apostrophe toggles twice without consuming intervening syntax.
      if (char === "'") quoted = !quoted;
      if (quoted) continue;
      if (char === ";" && onStatementEnd) return index;
      if (char === "/" && (index + 1 === text.length || text[index + 1] === "*")) return index;
    }
    return text.length;
  }

  function skipComment(text: string, start: number): number {
    const end = text.indexOf("*/", start);
    if (end >= 0) {
      comment = false;
      return end + 2;
    }
    if (start < text.length && text.endsWith("*")) carry = "*";
    return text.length;
  }

  function consumeContent(text: string, start: number): number {
    const end = findSyntax(text, start);
    if (end > start) onText(text.slice(start, end));
    if (end === text.length) return end;
    if (text[end] === ";") {
      onText(";");
      onStatementEnd?.();
      return end + 1;
    }
    if (end + 1 === text.length) {
      carry = "/";
      return text.length;
    }
    onText(" ");
    comment = true;
    return end + 2;
  }

  function push(chunk: string): void {
    if (!chunk) return;
    const text = carry + chunk;
    carry = "";
    let index = 0;
    while (index < text.length) {
      index = comment ? skipComment(text, index) : consumeContent(text, index);
    }
  }

  function finish(): boolean {
    if (!comment && carry) onText(carry);
    carry = "";
    return !comment;
  }

  return { push, finish };
}
