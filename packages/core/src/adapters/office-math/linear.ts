import type { OmmlNode, OmmlRun } from "../office-omml.js";

export interface OmmlTextFragment {
  text: string;
  source?: OmmlRun;
}

const outputText = (parts: OmmlTextFragment[]): string => parts.map(({ text }) => text).join("");
const generated = (text: string): OmmlTextFragment => ({ text });

function surrounded(before: string, parts: OmmlTextFragment[], after: string): OmmlTextFragment[] {
  return [generated(before), ...parts, generated(after)];
}

export function trimOmmlText(parts: OmmlTextFragment[]): OmmlTextFragment[] {
  const first = parts.findIndex(({ text }) => text.trim());
  if (first < 0) return [];
  let last = parts.length - 1;
  while (last > first && !parts[last]?.text.trim()) last--;
  const kept = parts.slice(first, last + 1);
  const start = kept[0];
  if (start) kept[0] = { ...start, text: start.text.trimStart() };
  const end = kept.at(-1);
  if (end) kept[kept.length - 1] = { ...end, text: end.text.trimEnd() };
  return kept;
}

function formatNaryNode(node: Extract<OmmlNode, { kind: "nary" }>): OmmlTextFragment[] {
  const sub = formatOmmlText(node.subscript ?? []);
  const sup = formatOmmlText(node.superscript ?? []);
  const body = formatOmmlText(node.body);
  if (outputText(sub) && outputText(sup)) {
    return [
      generated(`${node.operator}(`),
      ...sub,
      generated("…"),
      ...sup,
      generated(") "),
      ...body,
    ];
  }
  if (outputText(sub)) return [generated(`${node.operator}_`), ...sub, generated(" "), ...body];
  if (outputText(sup)) return [generated(`${node.operator}^`), ...sup, generated(" "), ...body];
  return [generated(`${node.operator} `), ...body];
}

function formatDelimiterNode(node: Extract<OmmlNode, { kind: "delimiter" }>): OmmlTextFragment[] {
  const [first] = node.elements;
  const [only] = first ?? [];
  const binomial = node.begChr === "(" && node.endChr === ")" && node.elements.length === 1;
  if (binomial && first?.length === 1 && only?.kind === "fraction" && only.noBar) {
    return [
      generated("C("),
      ...formatOmmlText(only.numerator),
      generated(","),
      ...formatOmmlText(only.denominator),
      generated(")"),
    ];
  }
  const inner = node.elements.flatMap((elements, index) => [
    ...(index === 0 ? [] : [generated(node.sepChr)]),
    ...formatOmmlText(elements),
  ]);
  return surrounded(node.begChr, inner, node.endChr);
}

function formatScriptArg(nodes: OmmlNode[]): OmmlTextFragment[] {
  const parts = formatOmmlText(nodes);
  return outputText(parts).length > 1 ? surrounded("(", parts, ")") : parts;
}

const LINEAR_OPERATOR = /[+\-−–±∓×÷·∗*/=≠≈<>≤≥→∪∩∧∨⊕⊗]/;

function hasTopLevelOperator(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if ("([{".includes(ch)) depth += 1;
    else if (")]}".includes(ch)) depth -= 1;
    else if (depth <= 0 && LINEAR_OPERATOR.test(ch)) return true;
  }
  return false;
}

/** Wraps a fraction operand whenever `/` would otherwise bind to only part of it (#2647). */
function formatFractionOperand(nodes: OmmlNode[]): OmmlTextFragment[] {
  const parts = formatOmmlText(nodes);
  const [only] = nodes;
  if (nodes.length === 1 && (only?.kind === "fraction" || only?.kind === "delimiter")) return parts;
  return only?.kind === "nary" || hasTopLevelOperator(outputText(parts))
    ? surrounded("(", parts, ")")
    : parts;
}

const SUPERSCRIPT_FROM = "0123456789+-−=()abcdefghijklmnoprstuvwxyz";
const SUPERSCRIPT_TO = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ";

function raiseDegree(parts: OmmlTextFragment[]): OmmlTextFragment[] | undefined {
  const raised: OmmlTextFragment[] = [];
  for (const part of parts) {
    const chars: Array<string | undefined> = [...part.text].map(
      (char) => SUPERSCRIPT_TO[SUPERSCRIPT_FROM.indexOf(char)],
    );
    if (chars.includes(undefined)) return undefined;
    raised.push({ ...part, text: chars.join("") });
  }
  return raised;
}

/** A degree on the baseline reads as a factor (`3√x`), so raise it or name it (#2650). */
function formatRadicalNode(node: Extract<OmmlNode, { kind: "radical" }>): OmmlTextFragment[] {
  const body = formatOmmlText(node.body);
  const degree = trimOmmlText(formatOmmlText(node.degree ?? []));
  const raised = raiseDegree(degree);
  return raised
    ? [...raised, ...surrounded("√(", body, ")")]
    : [generated("root("), ...degree, generated(","), ...body, generated(")")];
}

function formatFragment(node: OmmlNode): OmmlTextFragment[] {
  switch (node.kind) {
    case "run":
      return [{ text: node.text, source: node }];
    case "fraction":
      // A bar-less fraction is a stack, not a division. UnicodeMath uses `¦` for atop (#2648).
      return surrounded(
        "(",
        [
          ...formatFractionOperand(node.numerator),
          generated(node.noBar ? "¦" : "/"),
          ...formatFractionOperand(node.denominator),
        ],
        ")",
      );
    case "sup":
      return [...formatOmmlText(node.base), generated("^"), ...formatScriptArg(node.exponent)];
    case "sub":
      return [...formatOmmlText(node.base), generated("_"), ...formatScriptArg(node.subscript)];
    case "subSup":
      return [
        ...formatOmmlText(node.base),
        generated("_"),
        ...formatScriptArg(node.subscript),
        generated("^"),
        ...formatScriptArg(node.exponent),
      ];
    case "radical":
      return formatRadicalNode(node);
    case "delimiter":
      return formatDelimiterNode(node);
    case "nary":
      return formatNaryNode(node);
    case "func":
      return [...formatOmmlText(node.name), ...surrounded("(", formatOmmlText(node.body), ")")];
    case "unsupported":
      return [
        generated(
          `[unsupported math: ${node.tag}${node.fallbackText ? `: ${node.fallbackText}` : ""}]`,
        ),
      ];
  }
}

/** Linearizes OMML while carrying the original run on fragments that came from one. */
export function formatOmmlText(nodes: OmmlNode[]): OmmlTextFragment[] {
  return nodes.flatMap(formatFragment);
}

export function formatOmmlToPlainText(nodes: OmmlNode[]): string {
  return outputText(formatOmmlText(nodes));
}
