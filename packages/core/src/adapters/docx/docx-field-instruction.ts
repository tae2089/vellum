export function classifyFieldInstr(instr: string): string | null {
  const style = /^\s*STYLEREF\s+(?:"([^"]+)"|(\S+))/i.exec(instr);
  if (style) return `\uE000STYLE:${style[1] ?? style[2]}\uE001`;
  const name = /^\s*(NUMPAGES|PAGE|SECTIONPAGES|SECTION)\b/i.exec(instr)?.[1].toUpperCase();
  if (!name) return null;
  const roman = /\\\*\s*(ROMAN|roman)\b/.exec(instr)?.[1];
  if (name === "PAGE" && roman)
    return roman === "ROMAN" ? "\uE000UPPERROMAN\uE001" : "\uE000LOWERROMAN\uE001";
  return `\uE000${name}\uE001`;
}
