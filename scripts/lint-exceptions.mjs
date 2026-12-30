import { isAbsolute } from "node:path";
import { repoPath } from "./lint-typescript.mjs";

export function exceptionLocation(path, line, column, rule) {
  return `${path}:${line}:${column}: ${rule}`;
}

export function indexLintExceptions(
  entries,
  { file, rule, acceptsPath, requirement, acceptsEntry = () => true },
) {
  if (!Array.isArray(entries)) throw new Error(`${file} must contain an array`);
  const exceptions = new Map();
  for (const entry of entries) {
    const { path, line, column, issue, reason } = entry ?? {};
    if (
      typeof path !== "string" ||
      isAbsolute(path) ||
      repoPath(path) !== path ||
      !acceptsPath(path) ||
      ![line, column, issue].every((n) => Number.isSafeInteger(n) && n > 0) ||
      typeof reason !== "string" ||
      !reason.trim() ||
      entry.rule !== rule ||
      !acceptsEntry(entry)
    ) {
      throw new Error(`${file} requires ${requirement}`);
    }
    const key = exceptionLocation(path, line, column, rule);
    if (exceptions.has(key)) throw new Error(`Duplicate custom-lint exception ${key}`);
    exceptions.set(key, entry);
  }
  return exceptions;
}
