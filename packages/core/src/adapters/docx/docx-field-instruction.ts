/** `\*` general format switches that change how a page number is written (#2992). */
const PAGE_FORMATS: Record<string, string> = {
  arabic: "decimal",
  arabicdash: "numberInDash",
  circlenum: "decimalEnclosedCircle",
  ganada: "ganada",
  chosung: "chosung",
  dbchar: "decimalFullWidth",
  ordinal: "ordinal",
  cardtext: "cardtext",
  ordtext: "ordtext",
  hex: "hex",
  dbnum1: "dbnum1",
  dbnum2: "dbnum2",
  dbnum3: "decimalFullWidth",
};

function switchFormat(instr: string): string | undefined {
  for (const [, name] of instr.matchAll(/\\\*\s*([A-Za-z]+\d*)/g)) {
    const key = name.toLowerCase();
    // The capitalisation of `roman` and `alphabetic` picks the letter case.
    const letterCase = /^[A-Z]/.test(name) ? "upper" : "lower";
    if (key === "roman") return `${letterCase}Roman`;
    if (key === "alphabetic") return `${letterCase}Letter`;
    if (PAGE_FORMATS[key]) return PAGE_FORMATS[key];
  }
  return undefined;
}

export function classifyFieldInstr(instr: string): string | null {
  const style = /^\s*STYLEREF\s+(?:"([^"]+)"|(\S+))/i.exec(instr);
  if (style) return `\uE000STYLE:${style[1] ?? style[2]}\uE001`;
  const name = /^\s*(NUMPAGES|PAGE|SECTIONPAGES|SECTION)\b/i.exec(instr)?.[1].toUpperCase();
  if (!name) return null;
  const format = name === "PAGE" || name === "NUMPAGES" ? switchFormat(instr) : undefined;
  return `\uE000${name}${format ? `:${format}` : ""}\uE001`;
}
