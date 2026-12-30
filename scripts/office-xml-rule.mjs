import ts from "typescript";
import { exceptionLocation, indexLintExceptions } from "./lint-exceptions.mjs";
import {
  constInitializer,
  createLintProgram,
  literal,
  memberName,
  repoPath,
  selectLintFiles,
  unwrap,
} from "./lint-typescript.mjs";

const rule = "office-xml-regexp";
const officeAdapter = /^packages\/core\/src\/adapters\/(?:docx|office|pptx|xlsx)[/-]/;
const scannerFiles = new Set([
  "packages/core/src/adapters/office-xml-balance.ts",
  "packages/core/src/adapters/office-xml-normalize.ts",
]);
const testPath = /\.(?:test|spec|d)\.ts$|\/(?:__tests__|__fixtures__|tests|fixtures)\//;

function isOfficeSource(file) {
  return (
    officeAdapter.test(file) &&
    file.endsWith(".ts") &&
    !testPath.test(file) &&
    !scannerFiles.has(file)
  );
}

function staticString(node, checker, visited = new Set()) {
  const value = unwrap(node);
  if (ts.isIdentifier(value)) {
    const aliasPath = new Set(visited);
    const initializer = constInitializer(value, checker, aliasPath);
    return initializer && staticString(initializer, checker, aliasPath);
  }
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticString(value.left, checker, visited);
    const right = staticString(value.right, checker, visited);
    return left !== undefined && right !== undefined ? left + right : undefined;
  }
  if (ts.isTemplateExpression(value)) {
    let result = value.head.text;
    for (const { expression, literal: tail } of value.templateSpans) {
      const part = staticString(expression, checker, visited);
      if (part === undefined) return undefined;
      result += part + tail.text;
    }
    return result;
  }
  return literal(value);
}

function regexpSource(node, checker) {
  if (ts.isRegularExpressionLiteral(node)) {
    const delimiter = node.text.lastIndexOf("/");
    return { pattern: node.text.slice(1, delimiter), flags: node.text.slice(delimiter + 1) };
  }
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return undefined;
  const callee = unwrap(node.expression);
  const [argument, flags] = node.arguments ?? [];
  if (
    !argument ||
    !ts.isIdentifier(callee) ||
    callee.text !== "RegExp" ||
    checker.getSymbolAtLocation(callee)
  )
    return undefined;
  return {
    pattern: staticString(argument, checker),
    flags: flags ? staticString(flags, checker) : "",
  };
}

// Inspect the pattern source, never a document. Put escaped characters and
// character classes aside when looking for syntactic XML tag delimiters.
const regexpAtom = /\\[\s\S]|\[(?:\\[\s\S]|[^\\\]])*\]|[^\\[]/g;
const nameStart = /^(?:[\p{L}_]|\(\?:|\\[wp]|\[)/u;
const attributeValue =
  /(?:\\b|\\s[+*]?)[\p{L}_][\p{L}\p{N}_.:-]*(?:\\s[+*]?)?=(?:\\s[+*]?)?["'[(]/u;

function extractionForm(pattern) {
  let openTag = false;
  if (pattern.includes("<")) {
    for (const atom of pattern.matchAll(regexpAtom)) {
      if (atom[0] === "<" && nameStart.test(pattern.slice(atom.index + 1))) {
        openTag = true;
        break;
      }
    }
  }
  if (openTag) return "opening-tag";
  if (attributeValue.test(pattern)) return "attribute";
}

function isDirectPresenceTest(node) {
  return memberName(node.parent) === "test" && node.parent.expression === node;
}

export function diagnoseOfficeXml(
  paths,
  { reviewed = [], registry = "Office exceptions", allFiles = false } = {},
) {
  const exceptions = indexLintExceptions(reviewed, {
    file: registry,
    rule,
    acceptsPath: isOfficeSource,
    requirement:
      "an Office adapter path, positive line/column/issue, rule, reason, form, pattern, flags and expression",
    acceptsEntry: ({ form, pattern, flags, expression }) =>
      typeof pattern === "string" &&
      typeof flags === "string" &&
      typeof expression === "string" &&
      expression.trim() !== "" &&
      (form === "opening-tag" || form === "attribute") &&
      form === extractionForm(pattern),
  });
  const files = selectLintFiles(paths, isOfficeSource);
  const program = createLintProgram([...files].sort());
  const checker = program.getTypeChecker();
  const diagnostics = [];
  for (const source of program.getSourceFiles()) {
    const file = repoPath(source.fileName);
    if (!files.has(file)) continue;
    const visit = (node) => {
      const { pattern, flags } = regexpSource(node, checker) ?? {};
      const form = pattern === undefined ? undefined : extractionForm(pattern);
      if (form && !isDirectPresenceTest(node)) {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
        const key = exceptionLocation(file, line + 1, character + 1, rule);
        const reviewed = exceptions.get(key);
        if (
          reviewed?.form === form &&
          reviewed.pattern === pattern &&
          reviewed.flags === flags &&
          reviewed.expression === node.getText(source)
        ) {
          exceptions.delete(key);
        } else {
          diagnostics.push(`${key} ${form} ${JSON.stringify(pattern)}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  for (const [key, { path, issue }] of [...exceptions].sort(([a], [b]) =>
    a < b ? -1 : Number(a > b),
  )) {
    if (allFiles || files.has(path)) diagnostics.push(`${key} stale exception for #${issue}`);
  }
  return diagnostics;
}
