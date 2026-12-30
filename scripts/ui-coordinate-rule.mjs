import { dirname, join } from "node:path";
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
const pointerInterfaces = new Set(["MouseEvent", "PointerEvent", "Touch"]);
const rectInterfaces = new Set(["DOMRect", "DOMRectReadOnly"]);
const nativeRectSources = new Set(["Element", "Range"]);

function createCoordinateProgram(files) {
  const config = ts.getParsedCommandLineOfConfigFile(
    "packages/ui/tsconfig.json",
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => {},
    },
  );
  // Include the project roots even for an explicit file list so ambient types are the same.
  return createLintProgram(new Set([...(config?.fileNames ?? []), ...files]), {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    strict: true,
    skipLibCheck: true,
    ...config?.options,
    noLib: false,
    noResolve: false,
    libReplacement: false,
  });
}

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

function pointerBinding(node) {
  let target;
  let name;
  if (
    ts.isBindingElement(node) &&
    ts.isIdentifier(node.name) &&
    !node.dotDotDotToken &&
    !node.initializer
  ) {
    target = node.name;
    name = node.propertyName ?? node.name;
  } else if (ts.isShorthandPropertyAssignment(node) && !node.objectAssignmentInitializer) {
    target = node;
    name = node.name;
  } else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.initializer)) {
    target = node.initializer;
    name = node.name;
  }
  if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) && pointerNames.has(name.text)) {
    return { target, property: name.text };
  }
}

function objectMembers(node) {
  if (ts.isObjectBindingPattern(node)) return node.elements;
  if (ts.isObjectLiteralExpression(node)) return node.properties;
}

function localAssignments(source, checker) {
  const writes = new Map();
  const record = (node, initializer, property) => {
    const target = unwrap(node);
    const symbol = writtenSymbol(target, checker);
    if (symbol) {
      writes.set(
        symbol,
        !writes.has(symbol) && initializer ? { initializer, property } : undefined,
      );
      return;
    }
    const members = initializer && objectMembers(target);
    if (members) {
      for (const member of members) {
        const binding = pointerBinding(member);
        if (binding) record(binding.target, initializer, binding.property);
        else record(member);
      }
      return;
    }
    // Other patterns can overwrite an alias without establishing a new coordinate origin.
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
    if (!ts.isIdentifier(value)) return { value };
    const write = writes.get(checker.getSymbolAtLocation(value));
    const initializer = write?.initializer;
    const scope = enclosingFunction(value);
    if (
      scope &&
      initializer &&
      initializer.end <= value.getStart() &&
      enclosingFunction(initializer) === scope
    ) {
      return { value: unwrap(initializer), property: write.property };
    }
    return { value };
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

function isDeclaredDomMember(symbol, domLibrary, interfaces) {
  const declarations = symbol?.getDeclarations();
  return (
    declarations?.length > 0 &&
    declarations.every(
      (member) =>
        ts.isInterfaceDeclaration(member.parent) &&
        interfaces.has(member.parent.name.text) &&
        member.getSourceFile() === domLibrary,
    )
  );
}

function domMember(access, checker, domLibrary, interfaces) {
  const location = ts.isPropertyAccessExpression(access) ? access.name : access.argumentExpression;
  return (
    location && isDeclaredDomMember(checker.getSymbolAtLocation(location), domLibrary, interfaces)
  );
}

function coordinateKind(node, expression, checker, domLibrary) {
  const { value, property } = expression(node);
  if (property) {
    const symbol = checker.getPropertyOfType(checker.getTypeAtLocation(value), property);
    return isDeclaredDomMember(symbol, domLibrary, pointerInterfaces)
      ? "pointer coordinate"
      : undefined;
  }
  const name = memberName(value);
  if (pointerNames.has(name) && domMember(value, checker, domLibrary, pointerInterfaces)) {
    return "pointer coordinate";
  }
  if (!rectEdges.has(name) || !domMember(value, checker, domLibrary, rectInterfaces))
    return undefined;
  const { value: rect, property: binding } = expression(value.expression);
  if (
    !binding &&
    ts.isCallExpression(rect) &&
    memberName(rect.expression) === "getBoundingClientRect" &&
    domMember(rect.expression, checker, domLibrary, nativeRectSources)
  ) {
    return "DOMRect edge";
  }
}

export function diagnoseUiCoordinates(paths) {
  const files = selectLintFiles(paths, isUiSource);
  const program = createCoordinateProgram(files);
  const checker = program.getTypeChecker();
  const libDirectory = dirname(ts.getDefaultLibFilePath(program.getCompilerOptions()));
  const domLibrary = program.getSourceFile(join(libDirectory, "lib.dom.d.ts"));
  const diagnostics = [];
  for (const source of program.getSourceFiles()) {
    const file = repoPath(source.fileName);
    if (!files.has(file)) continue;
    const expression = localAssignments(source, checker);
    const compare = (coordinate, number) => {
      if (!fixedNumber(number)) return;
      const kind = coordinateKind(coordinate, expression, checker, domLibrary);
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
