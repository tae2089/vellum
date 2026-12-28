import { formatOmmlToPlainText, parseOmmlMath } from "../../office-omml.js";

/** Splits `a,b` at commas or semicolons outside parentheses. */
function parts(list: string): string[] {
  const out = [""];
  let depth = 0;
  for (const ch of list) {
    depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
    if (!depth && (ch === "," || ch === ";")) out.push("");
    else out[out.length - 1] += ch;
  }
  return out;
}

const run = (text: string) => `<m:r><m:t>${text.replaceAll("<", "&lt;")}</m:t></m:r>`;

/** Writes a fraction or root the way Office equations are written here. */
function linear(xml: string): string {
  return formatOmmlToPlainText(parseOmmlMath(`<m:oMath>${xml}</m:oMath>`)).replace(
    /^\(([\s\S]*)\)$/,
    "$1",
  );
}

function equation(instr: string): string {
  const call = /\\([a-z])[^(]*\(([\s\S]*)\)\s*$/i.exec(instr);
  if (!call) return "";
  const [, kind, list = ""] = call;
  const [first = "", second] = parts(list);
  if (kind === "f" && second !== undefined)
    return linear(`<m:f><m:num>${run(first)}</m:num><m:den>${run(second)}</m:den></m:f>`);
  if (kind === "r") {
    const degree = second === undefined ? "" : run(first);
    return linear(`<m:rad><m:deg>${degree}</m:deg><m:e>${run(second ?? first)}</m:e></m:rad>`);
  }
  // Overstrikes (`\o`) and the other layouts keep their characters side by side.
  return parts(list).join("");
}

/** Text of fields whose instruction is what the reader sees (#2709). */
export function displayFieldText(instr: string): string {
  const button = /^\s*MACROBUTTON\s+\S+\s+([\s\S]*?)\s*$/i.exec(instr)?.[1];
  if (button !== undefined) return button;
  return /^\s*EQ\b/i.test(instr) ? equation(instr) : "";
}
