import { readFileSync } from "node:fs";
import ts from "typescript";
import { components } from "../../packages/viewer-contract/src/index.mjs";

export function pascal(value) {
  return value
    .split("-")
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join("");
}
export const callbackName = (name) =>
  `on${pascal(name.replace(/^vellum-/, "").replace(/^viewer-(error|diagnostic)$/, "$1"))}`;

// These names are resolved by the generated UI's type imports at compilation.
export const typeSources = {
  "@vellum-sdk/core": [
    "DocumentInfo",
    "DocumentSource",
    "LoadDocumentOptions",
    "PdfSignatureReport",
    "RedactionResult",
    "SaveDocumentOptions",
    "TrustedTypesPolicyLike",
    "VellumDiagnosticSummary",
    "VellumEngine",
    "VellumErrorCode",
    "VellumLocale",
  ],
  "../controllers/ui-customization.js": ["CustomHeaderItem", "CustomPanelDefinition"],
  "../components/link-layer.js": ["ExternalLinkClickDetail"],
  "../controllers/print-types.js": ["PrintResult"],
  "../controllers/viewer-commands.js": ["ViewerCommand", "ViewerControlState"],
  "../controllers/workspace-state.js": ["WorkspaceTab"],
  "../controllers/workspace-reset.js": ["WorkspaceResetOptions"],
  "../vellum-viewer.js": ["VellumViewerElement", "ViewerTheme"],
};
const types = new Set([
  ...Object.values(typeSources).flat(),
  "Record",
  "Readonly",
  "Promise",
  "Array",
  "Uint8Array",
  "Parameters",
]);
export function parseType(value, path) {
  const f = ts.createSourceFile("type.ts", `type T = ${value};`, ts.ScriptTarget.Latest, true);
  const decl = f.statements[0];
  if (f.parseDiagnostics.length || f.statements.length !== 1 || !decl?.type)
    throw Error(`${path}: invalid type ${value}`);
  function visit(node) {
    if (ts.isTypeReferenceNode(node) && !types.has(node.typeName.getText()))
      throw Error(`${path}: unknown type ${node.typeName.getText()}`);
    ts.forEachChild(node, visit);
  }
  visit(decl.type);
  return decl.type;
}
const unique = (items, value, path) => {
  if (items.has(value)) throw Error(`${path}: duplicate ${value}`);
  items.add(value);
};
export function validate(input, targets) {
  const ids = new Set();
  for (const { name, tag, properties, methods, events } of input) {
    if (!/^[A-Z][A-Za-z0-9]*$/.test(name) || !/^vellum-[a-z][a-z0-9-]*$/.test(tag))
      throw Error(`Invalid component ${name} ${tag}`);
    unique(ids, name, name);
    unique(ids, tag, name);
    validateMembers({ name, properties, methods, events }, targets);
  }
}
function validateMembers({ name, properties, methods, events }, targets) {
  const api = new Set(["getElement", "ref"]),
    attrs = new Set();
  for (const [key, field] of Object.entries(properties)) {
    const path = `${name}.${key}`;
    unique(api, key, path);
    if (field.attribute !== false) unique(attrs, field.attribute, path);
    parseType(field.type, path);
    if (field.input) parseType(field.input, path);
    if (!["options", "source"].includes(field.phase)) throw Error(`${path}: invalid phase`);
  }
  for (const [key, type] of Object.entries(methods)) {
    const path = `${name}.${key}`;
    unique(api, key, path);
    if (!ts.isFunctionTypeNode(parseType(type, path))) throw Error(`${path}: expected function`);
    if (!targets.get(name)?.has(key)) throw Error(`${path}: missing delegate`);
  }
  for (const [key, event] of Object.entries(events)) {
    const path = `${name}.${key}`;
    if (!/^[a-z]+(-[a-z]+)*$/.test(key)) throw Error(path);
    unique(api, callbackName(key), path);
    parseType(event.detail, path);
  }
}
export function implementationTargets() {
  const targets = new Map();
  for (const { name: key, module: file } of components) {
    const path = `packages/ui/src/${file}.ts`;
    const source = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const cls = source.statements.find(
      (node) => ts.isClassDeclaration(node) && node.name?.text === `Vellum${key}Element`,
    );
    targets.set(
      key,
      new Set(
        cls.members
          .filter(
            (m) =>
              ts.isMethodDeclaration(m) || (m.initializer && ts.isArrowFunction(m.initializer)),
          )
          .map((m) => m.name.getText())
          .filter((name) => /^impl[A-Z]/u.test(name))
          .map((name) => name[4].toLowerCase() + name.slice(5)),
      ),
    );
  }
  return targets;
}
export const validateContract = () => validate(components, implementationTargets());
