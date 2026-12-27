export function classifyFieldInstr(instr: string): string | null {
  const style = /^\s*STYLEREF\s+(?:"([^"]+)"|(\S+))/i.exec(instr);
  if (style) return `\uE000STYLE:${style[1] ?? style[2]}\uE001`;
  const name = /^\s*(NUMPAGES|PAGE|SECTIONPAGES|SECTION)\b/i.exec(instr)?.[1].toUpperCase();
  if (!name) return null;
  const roman = /\\\*\s*(ROMAN|roman)\b/.exec(instr)?.[1];
  if ((name === "PAGE" || name === "NUMPAGES") && roman) {
    const total = name === "NUMPAGES" ? "TOTAL" : "";
    return `\uE000${total}${roman === "ROMAN" ? "UPPERROMAN" : "LOWERROMAN"}\uE001`;
  }
  return `\uE000${name}\uE001`;
}
