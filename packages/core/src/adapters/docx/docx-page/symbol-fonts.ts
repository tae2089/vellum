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

/** A run of characters from `first`, one code each; a space marks a code left out. */
function from(first: number, chars: string): Record<number, string> {
  return Object.fromEntries(
    Array.from(chars, (char, i) => [first + i, char]).filter(([, char]) => char !== " "),
  );
}

// Read off the glyphs of the fonts themselves (#3468). Plain shapes stand in where the exact
// Unicode character is missing from common fonts.
const WEBDINGS: Record<number, string> = {
  ...from(0x24, "🕶🏆🎖🔗"),
  ...from(0x33, "◀▶▲▼⏪⏩⏮⏭⏸■●"),
  ...from(0x4e, "👁👂"),
  ...from(0x59, "♥"),
  ...from(0x61, "✔🚲□"),
  ...from(0x67, "■🚑ℹ"),
  ...from(0x6e, "●"),
  ...from(0x72, "✖❓"),
  ...from(0x77, "⛳🚫⊖🚭"),
};
const WINGDINGS_2: Record<number, string> = {
  ...from(0x4f, "✕✓☒☑☒☒⊗⊗⦸⦸"),
  ...from(0x69, "⓪①②③④⑤⑥⑦⑧⑨⑩⓿❶❷❸❹❺❻❼❽❾❿"),
  ...from(0x97, "● ○"),
  ...from(0xa0, "▪■■□"),
};
const WINGDINGS_3: Record<number, string> = {
  ...from(0x21, "←→↑↓↖↗↙↘"),
  ...from(0x66, "←→↑↓↖↗↙↘↔↕"),
  ...from(0x70, "▲▼△▽◀▶◁▷◣◢◤◥"),
  ...from(0x81, "▴▾◂▸"),
  ...from(0xd1, "←→↑↓↖↗↙↘"),
};
// The rest of the two picture fonts, read off their glyphs the same way (#3550).
const WINGDINGS_REST: Record<number, string> = {
  ...from(0x23, "✁👓🔔📖🕯"),
  ...from(0x2b, "🖃📪📫📬📭📁📂📄🗏🗐🗄⌛🖮🖰🖲🖳🖴🖫🖬✇✍🖎✌👌👍👎☜☞☝☟🖐"),
  ...from(0x4d, "💣☠🏳🏱✈☼💧❄🕆✞🕈✠✡☪☯ॐ☸"),
  ...from(0x5e, "♈♉♊♋♌♍♎♏♐♑♒♓"),
  ...from(0x70, "◻ ❒⬧⧫  ⬥⌧⮹⌘🏵🏶"),
  ...from(0x80, "⓪①②③④⑤⑥⑦⑧⑨⑩⓿❶❷❸❹❺❻❼❽❾❿"),
  ...from(0x9e, "·"),
  ...from(0xa0, "▪○⭕◉◉◎"),
  ...from(0xb5, "✪✰🕐🕑🕒🕓🕔🕕🕖🕗🕘🕙🕚🕛"),
  ...from(0xd5, "⌫⌦⮘"),
  ...from(0xd9, "⮙⮛"),
  ...from(0xe3, "↖↗↙↘⬅"),
  ...from(0xe9, "⬆⬇↖↗↙↘⇦"),
  ...from(0xf1, "⇧⇩⬄⇳"),
};
const WEBDINGS_REST: Record<number, string> = {
  ...from(0x21, "🕷🕸🚯"),
  ...from(0x28, "🗨🗩🗯🗱🌶🎗"),
  ...from(0x80, "🚹🚺"),
  ...from(0xa0, "🕵🕰"),
  ...from(0xa4, "📋🗒🗓📖📚🗞"),
  ...from(0xae, "🎭🎵🎹🎙🎧💿🎞📷🎟🎬📽📹"),
  ...from(0xbb, "📻🎚🎛📺💻"),
  ...from(0xc3, "🕹🎮📞📟📱☎🖨🖩📁💾"),
  ...from(0xce, "🔒"),
  ...from(0xe0, "🌙🌡🛋🛏🍽🍸🛎🛍🅿♿"),
  ...from(0xeb, "📌🎓"),
  ...from(0xf1, "✈🐿🐦🐟🐕🐈"),
  ...from(0xfb, "🗺🌍🌎🌏🕊"),
};
const DINGBATS: Record<string, Record<number, string>> = {
  wingdings: { ...WINGDINGS_REST, ...WINGDINGS },
  "wingdings 2": WINGDINGS_2,
  "wingdings 3": WINGDINGS_3,
  webdings: { ...WEBDINGS_REST, ...WEBDINGS },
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
  const dingbats = DINGBATS[name];
  if (dingbats) return dingbats[byte];
  if (name !== "symbol") return undefined;
  const char = byte >= 0xa0 ? SYMBOL_HIGH[byte - 0xa0] : SYMBOL_LOW[byte - 0x20];
  return char === " " && byte !== 0x20 ? undefined : char;
}

/** Text typed in a symbol font, as Unicode that any font can show. */
export function symbolText(font: string, text: string): string | undefined {
  if (!/^(?:symbol|webdings|wingdings(?: [23])?)$/i.test(font)) return undefined;
  return Array.from(text, (char) => symbolChar(font, char.codePointAt(0) ?? 0) ?? char).join("");
}
