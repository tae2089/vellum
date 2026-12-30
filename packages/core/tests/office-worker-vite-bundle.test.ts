import { posix, resolve } from "node:path";
import ts from "typescript";
import { build } from "vite";
import { expect, it } from "vitest";

it("emits the Office Worker with resolvable module dependencies in a Vite production build", async () => {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      lib: {
        entry: resolve("packages/core/src/worker/office-worker-client.ts"),
        formats: ["es"],
        fileName: "office-client",
      },
    },
  });
  if ("close" in result) throw new Error("Expected a completed Vite build");
  const output = [result].flat().flatMap((item) => item.output);
  const worker = output.find(
    (entry) => entry.type === "asset" && /(?:^|\/)office-worker-[^/]+\.js$/.test(entry.fileName),
  );
  if (worker?.type !== "asset") throw new Error("Expected a separate Office Worker asset");

  const text =
    typeof worker.source === "string" ? worker.source : new TextDecoder().decode(worker.source);
  const script = ts.createSourceFile(
    worker.fileName,
    text,
    ts.ScriptTarget.ESNext,
    false,
    ts.ScriptKind.JS,
  );
  const available = new Set(output.map(({ fileName }) => fileName));
  const missing = script.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const path = statement.moduleSpecifier;
    if (!path || !ts.isStringLiteral(path) || !path.text.startsWith(".")) return [];
    return available.has(posix.join(posix.dirname(worker.fileName), path.text)) ? [] : [path.text];
  });
  expect(missing, "Office Worker imports must resolve inside the Vite output").toEqual([]);
}, 30_000);
