import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import ts from "typescript";

export function repoPath(file) {
  return relative(process.cwd(), resolve(file)).split(sep).join("/");
}

export function selectLintFiles(paths, accepts) {
  return new Set(
    paths
      .map((file) => repoPath(isAbsolute(file) && existsSync(file) ? realpathSync(file) : file))
      .filter(accepts),
  );
}

export function createLintProgram(files, options = {}) {
  return ts.createProgram(
    [...files].filter((file) => existsSync(file)),
    {
      allowJs: true,
      noLib: true,
      noResolve: true,
      types: [],
      ...options,
    },
  );
}

export function unwrap(node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

export function literal(node) {
  if (!node) return undefined;
  const value = unwrap(node);
  return ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)
    ? value.text
    : undefined;
}

export function memberName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) return literal(node.argumentExpression);
}

export function constInitializer(identifier, checker, visited) {
  const declaration = checker.getSymbolAtLocation(identifier)?.valueDeclaration;
  if (
    !declaration ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.getSourceFile() !== identifier.getSourceFile() ||
    !(declaration.parent.flags & ts.NodeFlags.Const) ||
    visited.has(declaration)
  )
    return undefined;

  visited.add(declaration);
  return declaration.initializer;
}
