/** Adobe Symbol encoding from 0x20, and its upper half from 0xA0. */
const SYMBOL_LOW =
  " !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼";
const SYMBOL_HIGH =
  "€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪ 〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭";

/** The Wingdings characters documents commonly use. */
const WINGDINGS: Record<number, string> = {
  33: "✏",
  34: "✂",
  40: "☎",
  41: "✆",
  42: "✉",
  74: "☺",
  75: "😐",
  76: "☹",
  108: "●",
  109: "❍",
  110: "■",
  111: "□",
  113: "❑",
  117: "◆",
  118: "❖",
  159: "•",
  167: "▪",
  168: "◻",
  183: "•",
  216: "➢",
  223: "←",
  224: "→",
  225: "↑",
  226: "↓",
  232: "➔",
  240: "⇨",
  251: "✗",
  252: "✓",
  253: "☒",
  254: "☑",
};

/** Stand-ins for private use codes that no table above covers, whatever the font. */
const PRIVATE_USE: Record<number, string> = {
  252: "✓",
  251: "✗",
  254: "☑",
  168: "☐",
  167: "•",
  183: "•",
  110: "■",
  111: "□",
  216: "→",
  232: "→",
  223: "←",
  224: "→",
  225: "↑",
  226: "↓",
};

/** What a `w:sym` shows: its symbol font's character, else the stand-in used before. */
export function symbolFallback(font: string, code: number): string | undefined {
  const known = symbolChar(font, code);
  if (known !== undefined) return known;
  return code >= 0xf000 && code <= 0xf0ff ? PRIVATE_USE[code - 0xf000] : undefined;
}

/** The Unicode character of a code in a symbol font; `undefined` for other fonts and codes. */
export function symbolChar(font: string, code: number): string | undefined {
  // Word stores symbol codes in the private use area, `F0xx`.
  const byte = code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code;
  const name = font.toLowerCase();
  if (name === "wingdings") return WINGDINGS[byte];
  if (name !== "symbol") return undefined;
  const char = byte >= 0xa0 ? SYMBOL_HIGH[byte - 0xa0] : SYMBOL_LOW[byte - 0x20];
  return char === " " && byte !== 0x20 ? undefined : char;
}

/** Text typed in a symbol font, as Unicode that any font can show. */
export function symbolText(font: string, text: string): string | undefined {
  if (!/^(?:symbol|wingdings)$/i.test(font)) return undefined;
  return Array.from(text, (char) => symbolChar(font, char.codePointAt(0) ?? 0) ?? char).join("");
}
