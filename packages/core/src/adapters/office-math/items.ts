import { formatNaryNode, formatOmmlToPlainText, type OmmlNode } from "../office-omml.js";

/** What stands on one baseline: text, or a numerator over a denominator. */
export type MathItem = string | { num: MathItem[]; den: MathItem[]; bar: boolean };

/** Nesting beyond this is written on one line. */
const MAX_DEPTH = 6;

export function hasFraction(nodes: readonly OmmlNode[]): boolean {
  return nodes.some((node) => {
    if (node.kind === "fraction") return true;
    if (node.kind === "delimiter") return node.elements.some(hasFraction);
    if (node.kind === "nary" || node.kind === "func" || node.kind === "radical")
      return hasFraction(node.body);
    return "base" in node && hasFraction(node.base);
  });
}

function delimited(node: Extract<OmmlNode, { kind: "delimiter" }>, depth: number): MathItem[] {
  const inner = node.elements.flatMap((element, i) => [
    ...(i > 0 ? [node.sepChr] : []),
    ...items(element, depth + 1),
  ]);
  return [node.begChr, ...inner, node.endChr];
}

/** The linear text around the body of `node`, so that both read alike. */
function around(node: OmmlNode, body: OmmlNode[], depth: number): MathItem[] {
  const marker = "\u0000";
  const shell =
    node.kind === "nary"
      ? formatNaryNode(node, marker)
      : formatOmmlToPlainText([{ ...node, body: [{ kind: "run", text: marker }] } as OmmlNode]);
  const [before = "", after = ""] = shell.split(marker);
  return [before, ...items(body, depth + 1), after];
}

function item(node: OmmlNode, depth: number): MathItem[] {
  if (depth > MAX_DEPTH || !hasFraction([node])) return [formatOmmlToPlainText([node])];
  if (node.kind === "fraction") {
    const num = items(node.numerator, depth + 1);
    const den = items(node.denominator, depth + 1);
    return [{ num, den, bar: !node.noBar }];
  }
  if (node.kind === "delimiter") return delimited(node, depth);
  if (node.kind === "nary" || node.kind === "func" || node.kind === "radical")
    return around(node, node.body, depth);
  // Scripts of a fraction stay on one line.
  return [formatOmmlToPlainText([node])];
}

/** The pieces that lay `nodes` out with their fractions stacked (#3406). */
export function items(nodes: readonly OmmlNode[], depth = 0): MathItem[] {
  const out: MathItem[] = [];
  for (const piece of nodes.flatMap((node) => item(node, depth))) {
    const last = out.length - 1;
    if (typeof piece === "string" && typeof out[last] === "string") out[last] += piece;
    else if (piece !== "") out.push(piece);
  }
  return out;
}

const isItem = (value: unknown, depth: number): value is MathItem => {
  if (typeof value === "string") return true;
  if (depth > MAX_DEPTH * 2 || !value || typeof value !== "object") return false;
  const { num, den } = value as { num?: unknown; den?: unknown };
  return [num, den].every(
    (row) => Array.isArray(row) && row.every((part) => isItem(part, depth + 1)),
  );
};

/** Items written into markup, safe inside an attribute. */
export const encodeItems = (value: MathItem[]) => encodeURIComponent(JSON.stringify(value));

export function decodeItems(value: string): MathItem[] | undefined {
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(value));
    if (Array.isArray(parsed) && parsed.every((part) => isItem(part, 0))) return parsed;
  } catch {
    // Not ours: the run keeps its linear text.
  }
}
