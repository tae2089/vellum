import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { sdkPackages } from "./sdk-packages.mjs";

const rule = "runtime-fixture-filename";
const equalities = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);
const normalizers = new Set(["toLowerCase", "toUpperCase", "trim", "normalize"]);
const testDirectories = new Set(["test", "tests", "__tests__", "fixtures", "__fixtures__"]);

function repoPath(file) {
  return relative(process.cwd(), resolve(file)).split(sep).join("/");
}

function isSdkSource(file) {
  const [directory, pkg, source, ...parts] = file.split("/");
  const name = parts.at(-1) ?? "";
  return (
    directory === "packages" &&
    sdkPackages.includes(pkg) &&
    source === "src" &&
    /\.[cm]?[jt]sx?$/.test(name) &&
    !/\.(?:test|spec|d)\.[cm]?[jt]sx?$/.test(name) &&
    !parts.some((part) => testDirectories.has(part))
  );
}

function unwrap(node) {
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

function literal(node) {
  if (!node) return undefined;
  const value = unwrap(node);
  return ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)
    ? value.text
    : undefined;
}

function memberName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) return literal(node.argumentExpression);
}

function constInitializer(identifier, checker, visited) {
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

function constantString(node, checker, visited = new Set()) {
  const value = unwrap(node);
  if (!ts.isIdentifier(value)) return literal(value);
  const initializer = constInitializer(value, checker, visited);
  return initializer && constantString(initializer, checker, visited);
}

function isFileName(node, checker, visited = new Set()) {
  const value = unwrap(node);
  if (ts.isIdentifier(value)) {
    if (/^(?:file|base)name$/i.test(value.text)) return true;
    const initializer = constInitializer(value, checker, visited);
    return Boolean(initializer && isFileName(initializer, checker, visited));
  }
  const property = memberName(value);
  if (property !== undefined) {
    if (/^(?:file|base)name$/i.test(property)) return true;
    return (
      property === "name" &&
      ts.isIdentifier(value.expression) &&
      /^(?:file|inputFile)$/i.test(value.expression.text)
    );
  }
  if (ts.isCallExpression(value)) {
    const callee = unwrap(value.expression);
    if (normalizers.has(memberName(callee))) return isFileName(callee.expression, checker, visited);
    if (
      (ts.isIdentifier(callee) && callee.text === "basename") ||
      memberName(callee) === "basename"
    ) {
      const [input] = value.arguments;
      return Boolean(input && isFileName(input, checker, visited));
    }
  }
  return false;
}

function basename(file) {
  return file.split(/[\\/]/).at(-1).toLowerCase();
}

function readExceptions() {
  const file = "scripts/custom-lint-exceptions.json";
  if (!existsSync(file)) return new Map();
  const entries = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(entries)) throw new Error(`${file} must contain an array`);
  const exceptions = new Map();
  for (const entry of entries) {
    const { path, line, column, issue, reason } = entry ?? {};
    if (
      typeof path !== "string" ||
      isAbsolute(path) ||
      repoPath(path) !== path ||
      !isSdkSource(path) ||
      ![line, column, issue].every((n) => Number.isSafeInteger(n) && n > 0) ||
      typeof reason !== "string" ||
      !reason.trim() ||
      entry.rule !== rule
    ) {
      throw new Error(`${file} requires an SDK path, positive line/column/issue, rule and reason`);
    }
    const key = location(path, line, column);
    if (exceptions.has(key)) throw new Error(`Duplicate custom-lint exception ${key}`);
    exceptions.set(key, entry);
  }
  return exceptions;
}

function location(file, line, column) {
  return `${file}:${line}:${column}: ${rule}`;
}

function visitComparisons(node, compare) {
  if (ts.isBinaryExpression(node) && equalities.has(node.operatorToken.kind)) {
    compare(node.left, node.right);
    compare(node.right, node.left);
  } else if (ts.isSwitchStatement(node)) {
    for (const clause of node.caseBlock.clauses) {
      if (ts.isCaseClause(clause)) compare(clause.expression, node.expression);
    }
  } else if (ts.isCallExpression(node) && node.arguments.length) {
    const callee = unwrap(node.expression);
    if (memberName(callee) === "endsWith") compare(node.arguments[0], callee.expression);
  }
  ts.forEachChild(node, (child) => visitComparisons(child, compare));
}

export function checkFixtureFileNames(paths, allFiles) {
  const selected = new Set(
    paths
      .map((file) => repoPath(isAbsolute(file) && existsSync(file) ? realpathSync(file) : file))
      .filter(isSdkSource),
  );
  const exceptions = readExceptions();
  const findings = [];
  if (selected.size) {
    const manifest = JSON.parse(readFileSync("tests/fixtures/MANIFEST.json", "utf8"));
    const fixtures = new Set(manifest.fixtures.map(({ file }) => basename(file)));
    const program = ts.createProgram(
      [...selected].filter((file) => existsSync(file)),
      {
        allowJs: true,
        noLib: true,
        noResolve: true,
        types: [],
      },
    );
    const checker = program.getTypeChecker();
    for (const source of program.getSourceFiles()) {
      const file = repoPath(source.fileName);
      if (!selected.has(file)) continue;
      const compare = (candidate, name) => {
        const value = constantString(candidate, checker);
        if (value === undefined || !fixtures.has(basename(value)) || !isFileName(name, checker))
          return;
        const { line, character } = source.getLineAndCharacterOfPosition(
          candidate.getStart(source),
        );
        const key = location(file, line + 1, character + 1);
        if (!exceptions.delete(key)) {
          findings.push(
            `${key} SDK behavior depends on fixture ${JSON.stringify(basename(value))}`,
          );
        }
      };
      visitComparisons(source, compare);
    }
  }
  for (const [key, { path, issue }] of exceptions) {
    if (allFiles || selected.has(path)) findings.push(`${key} stale exception for #${issue}`);
  }
  return findings;
}
