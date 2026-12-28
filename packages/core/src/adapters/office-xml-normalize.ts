import { decodeXmlEntities } from "../xml-entities.js";
import { assertOfficeXmlDepth } from "./office-limits.js";
import { visitOfficeTags } from "./office-xml-balance.js";
import { officeNamespacePrefix } from "./office-xml-namespaces.js";

type Bindings = Map<string, string>;
interface Undo {
  bindings: Bindings;
  prefix: string;
  previous: string | undefined;
}
interface Frame {
  tag: string;
  undo: Undo[];
}
interface Attribute {
  name: string;
  value: string;
  start: number;
}

function attributes(attrs: string): Attribute[] {
  // Consume whole quoted values before looking for the next attribute. In particular a
  // literal `xmlns:foo='…'` inside another attribute must never create an XML scope.
  return Array.from(
    attrs.matchAll(/(?:^|\s)([^\s=<>/"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g),
    (match) => ({
      name: match[1],
      value: match[2] ?? match[3] ?? "",
      start: match.index + match[0].indexOf(match[1]),
    }),
  );
}

function hasAlias(xml: string): boolean {
  // Most Office files already use canonical names. Native indexOf + a sticky check at
  // namespace declarations avoids tokenizing every row/run of large ordinary parts.
  const declaration = /xmlns(?::([^\s=<>/"']+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  for (let at = xml.indexOf("xmlns"); at >= 0; at = xml.indexOf("xmlns", at + 5)) {
    declaration.lastIndex = at;
    const match = declaration.exec(xml);
    if (!match) continue;
    const prefix = officeNamespacePrefix(decodeXmlEntities(match[2] ?? match[3] ?? ""));
    if (prefix && prefix !== (match[1] ?? "")) return true;
  }
  return false;
}

function writeBinding(bindings: Bindings, prefix: string, uri: string, undo: Undo[]): void {
  const previous = bindings.get(prefix);
  if (previous === uri) return;
  undo.push({ bindings, prefix, previous });
  bindings.set(prefix, uri);
}

function leaveScope(undo: Undo[]): void {
  for (let index = undo.length - 1; index >= 0; index--) {
    const { bindings, prefix, previous } = undo[index];
    if (previous === undefined) bindings.delete(prefix);
    else bindings.set(prefix, previous);
  }
}

function declarations(attrs: readonly Attribute[]): Array<[string, string]> {
  return attrs.flatMap(({ name, value }) => {
    if (name === "xmlns") return [["", decodeXmlEntities(value)]];
    return name.startsWith("xmlns:") ? [[name.slice(6), decodeXmlEntities(value)]] : [];
  });
}

function namesInScope(input: Bindings, output: Bindings) {
  return (name: string, attr: boolean): string => {
    const colon = name.indexOf(":");
    if ((attr && colon < 0) || name.startsWith("xmlns:")) return name;
    const original = colon < 0 ? "" : name.slice(0, colon);
    const uri = input.get(original);
    const prefix = uri && officeNamespacePrefix(uri);
    if (!prefix || prefix === original || output.get(prefix) !== uri) return name;
    return `${prefix}:${name.slice(colon + 1)}`;
  };
}

function enterScope(
  declared: Array<[string, string]>,
  input: Bindings,
  output: Bindings,
  undo: Undo[],
): string {
  for (const [prefix, uri] of declared) {
    writeBinding(input, prefix, uri, undo);
    writeBinding(output, prefix, uri, undo);
  }
  let extras = "";
  for (const [prefix, uri] of declared) {
    const canonical = officeNamespacePrefix(uri);
    if (!canonical || canonical === prefix || output.has(canonical)) continue;
    writeBinding(output, canonical, uri, undo);
    extras += ` xmlns:${canonical}="${uri}"`;
  }
  return extras;
}

type Patch = (start: number, end: number, text: string) => void;
type QName = (name: string, attr: boolean) => string;

function closeElement(
  stack: Frame[],
  tag: string,
  start: number,
  nameInScope: QName,
  replace: Patch,
): boolean {
  const frame = stack.pop();
  if (frame?.tag !== tag) return false;
  const name = nameInScope(tag, false);
  if (name !== tag) replace(start, start + tag.length, name);
  leaveScope(frame.undo);
  return true;
}

function rewriteAttributes(
  parsed: readonly Attribute[],
  base: number,
  nameInScope: QName,
  replace: Patch,
): void {
  for (const attr of parsed) {
    const canonical = nameInScope(attr.name, true);
    const start = base + attr.start;
    if (canonical !== attr.name) replace(start, start + attr.name.length, canonical);
  }
}

/** Resolve actual XML QNames at the OPC boundary without altering data or ordinary parts. */
export function normalizeOfficeXmlPrefixes(xml: string): string {
  if (!hasAlias(xml) || xml.includes("<!DOCTYPE")) return xml;
  const input: Bindings = new Map();
  const output: Bindings = new Map();
  const nameInScope = namesInScope(input, output);
  const stack: Frame[] = [];
  const patches: string[] = [];
  let cursor = 0;
  let mismatched = false;
  const replace = (start: number, end: number, text: string) => {
    patches.push(xml.slice(cursor, start), text);
    cursor = end;
  };
  visitOfficeTags(xml, (tag, attrs, start, closing, selfClosing) => {
    if (mismatched) return;
    const tagStart = start + (closing ? 2 : 1);
    const tagEnd = tagStart + tag.length;
    if (closing) {
      mismatched = !closeElement(stack, tag, tagStart, nameInScope, replace);
      return;
    }
    assertOfficeXmlDepth(stack.length + 1);
    const parsed = attrs.includes(":") || attrs.includes("xmlns") ? attributes(attrs) : [];
    const frame: Frame = { tag, undo: [] };
    const extras = enterScope(declarations(parsed), input, output, frame.undo);
    const name = nameInScope(tag, false);
    if (name !== tag || extras) replace(tagStart, tagEnd, name + extras);
    rewriteAttributes(parsed, tagEnd, nameInScope, replace);
    if (selfClosing) leaveScope(frame.undo);
    else stack.push(frame);
  });
  return mismatched || stack.length || !patches.length ? xml : patches.join("") + xml.slice(cursor);
}
