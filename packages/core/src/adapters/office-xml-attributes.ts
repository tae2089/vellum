import { decodeXmlEntities } from "../xml-entities.js";

export interface OfficeXmlAttribute {
  name: string;
  value: string;
  start: number;
}

function isXmlSpace(char: string | undefined): boolean {
  return char === " " || char === "\t" || char === "\r" || char === "\n";
}

function isNameDelimiter(char: string | undefined): boolean {
  return (
    char === undefined ||
    isXmlSpace(char) ||
    char === "=" ||
    char === "/" ||
    char === "<" ||
    char === ">" ||
    char === '"' ||
    char === "'"
  );
}

function skipSpace(header: string, index: number): number {
  while (isXmlSpace(header[index])) index++;
  return index;
}

/** Tokenize attributes of one opening element or its attribute fragment. */
export function* scanOfficeXmlAttributes(header: string): Generator<OfficeXmlAttribute> {
  let index = skipSpace(header, 0);
  if (header[index] === "<") {
    index++;
    while (!isNameDelimiter(header[index])) index++;
  }

  while (index < header.length) {
    const start = skipSpace(header, index);
    let end = start;
    while (!isNameDelimiter(header[end])) end++;
    if (end === start) return;

    const assignment = skipSpace(header, end);
    if (header[assignment] !== "=") return;
    const openingQuote = skipSpace(header, assignment + 1);
    const quote = header[openingQuote];
    if (quote !== '"' && quote !== "'") return;
    const closingQuote = header.indexOf(quote, openingQuote + 1);
    if (closingQuote < 0) return;

    yield {
      name: header.slice(start, end),
      value: header.slice(openingQuote + 1, closingQuote),
      start,
    };
    index = closingQuote + 1;
    if (!isXmlSpace(header[index])) return;
  }
}

export function getXmlAttr(header: string, name: string): string | null {
  for (const attribute of scanOfficeXmlAttributes(header)) {
    if (attribute.name === name) return decodeXmlEntities(attribute.value);
  }
  return null;
}
