import ts from "typescript";
import {
  createLintProgram,
  memberName,
  repoPath,
  selectLintFiles,
  unwrap,
} from "./lint-typescript.mjs";

const rule = "ui-fixed-coordinate";
const comparisons = new Set([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);
const pointerNames = new Set(["clientX", "clientY"]);
const rectEdges = new Set(["x", "y", "left", "right", "top", "bottom"]);

function isUiSource(file) {
  return (
    file.startsWith("packages/ui/src/") &&
    /\.tsx?$/.test(file) &&
    !/\.(?:test|spec|d)\.tsx?$|\/(?:__tests__|__fixtures__|tests|fixtures)\//.test(file)
  );
}

function enclosingFunction(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isFunctionLike(parent)) return parent;
  }
}

function mutation(node) {
  if (ts.isVariableDeclaration(node) && node.initializer) return [node.name, node.initializer];
  if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
    return [node.initializer, undefined];
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  ) {
    return [
      unwrap(node.left),
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken ? node.right : undefined,
    ];
  }
  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    return [unwrap(node.operand), undefined];
  }
}

function nestedTargets(target) {
  if (ts.isVariableDeclarationList(target)) return target.declarations;
  if (ts.isObjectLiteralExpression(target)) return target.properties;
  if (
    ts.isArrayLiteralExpression(target) ||
    ts.isArrayBindingPattern(target) ||
    ts.isObjectBindingPattern(target)
  ) {
    return target.elements;
  }
  if (ts.isPropertyAssignment(target)) return [target.initializer];
  if (ts.isBindingElement(target) || ts.isVariableDeclaration(target)) return [target.name];
  if (ts.isSpreadElement(target) || ts.isSpreadAssignment(target)) return [target.expression];
  if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return [target.left];
  }
  return [];
}

function writtenSymbol(target, checker) {
  if (ts.isIdentifier(target)) return checker.getSymbolAtLocation(target);
  if (ts.isShorthandPropertyAssignment(target)) {
    return checker.getShorthandAssignmentValueSymbol(target);
  }
}

function localAssignments(source, checker) {
  const writes = new Map();
  const record = (node, initializer) => {
    const target = unwrap(node);
    const symbol = writtenSymbol(target, checker);
    if (symbol) {
      writes.set(symbol, writes.has(symbol) ? undefined : initializer);
      return;
    }
    // A pattern can overwrite an alias without establishing a new coordinate origin.
    for (const child of nestedTargets(target)) record(child);
  };
  const visit = (node) => {
    const write = mutation(node);
    if (write) record(...write);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return (node) => {
    const value = unwrap(node);
    if (!ts.isIdentifier(value)) return value;
    const initializer = writes.get(checker.getSymbolAtLocation(value));
    const scope = enclosingFunction(value);
    if (
      scope &&
      initializer &&
      initializer.end <= value.getStart() &&
      enclosingFunction(initializer) === scope
    ) {
      return unwrap(initializer);
    }
    return value;
  };
}

function fixedNumber(node) {
  const value = unwrap(node);
  if (ts.isNumericLiteral(value)) return Number(value.text) !== 0;
  return (
    ts.isPrefixUnaryExpression(value) &&
    (value.operator === ts.SyntaxKind.PlusToken || value.operator === ts.SyntaxKind.MinusToken) &&
    ts.isNumericLiteral(value.operand) &&
    Number(value.operand.text) !== 0
  );
}

function coordinateKind(node, expression) {
  const value = expression(node);
  const name = ts.isIdentifier(value) ? value.text : memberName(value);
  if (pointerNames.has(name)) return "pointer coordinate";
  if (!rectEdges.has(memberName(value))) return undefined;
  const rect = expression(value.expression);
  if (ts.isCallExpression(rect) && memberName(rect.expression) === "getBoundingClientRect") {
    return "DOMRect edge";
  }
}

export function diagnoseUiCoordinates(paths) {
  const files = selectLintFiles(paths, isUiSource);
  const program = createLintProgram(files);
  const checker = program.getTypeChecker();
  const diagnostics = [];
  for (const source of program.getSourceFiles()) {
    const file = repoPath(source.fileName);
    if (!files.has(file)) continue;
    const expression = localAssignments(source, checker);
    const compare = (coordinate, number) => {
      if (!fixedNumber(number)) return;
      const kind = coordinateKind(coordinate, expression);
      if (!kind) return;
      const { line, character } = source.getLineAndCharacterOfPosition(number.getStart(source));
      diagnostics.push(
        `${file}:${line + 1}:${character + 1}: ${rule} ${kind} compared with ${number.getText(source)}. Compare measured geometry or record the location, reason and issue for review in #4315.`,
      );
    };
    const visit = (node) => {
      if (ts.isBinaryExpression(node) && comparisons.has(node.operatorToken.kind)) {
        compare(node.left, node.right);
        compare(node.right, node.left);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return diagnostics;
}
