import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import { sdkPackages, wrappers } from "./sdk-packages.mjs";

const dir = mkdtempSync(join(tmpdir(), "vellum-consumer-"));
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const write = (name, value) =>
  writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
const run = (command, args, cwd = dir) => execFileSync(command, args, { cwd, stdio: "inherit" });
function pack() {
  const deps = {};
  const entries = [];
  for (const name of sdkPackages) {
    const cwd = resolve("packages", name);
    const meta = json(join(cwd, "package.json"));
    run("pnpm", ["pack", "--pack-destination", dir, "--silent"], cwd);
    deps[meta.name] = `file:./vellum-${name}-${meta.version}.tgz`;
    for (const key of Object.keys(meta.exports)) entries.push(meta.name + key.slice(1));
  }
  write(
    "check.ts",
    entries.map((entry) => `export * as ns${entries.indexOf(entry)} from "${entry}";`).join("\n"),
  );
  return deps;
}
function install(packages) {
  const deps = { ...packages };
  for (const [folder, modules] of Object.entries({
    react: ["react", "@types/react"],
    vue: ["vue"],
    angular: ["@angular/core", "rxjs", "tslib"],
    svelte: ["svelte"],
    ui: ["lit"],
  }))
    for (const id of modules)
      deps[id] = json(resolve("packages", folder, "node_modules", id, "package.json")).version;
  write("package.json", {
    private: true,
    type: "module",
    dependencies: deps,
    pnpm: { overrides: packages },
  });
  write("pnpm-workspace.yaml", "minimumReleaseAge: 10080\nminimumReleaseAgeStrict: true\n");
  run("pnpm", [
    "install",
    "--ignore-scripts",
    "--strict-peer-dependencies",
    "--no-frozen-lockfile",
  ]);
  for (const name of sdkPackages) {
    const folder = join(dir, "node_modules/@vellum", name);
    const meta = json(join(folder, "package.json"));
    if (JSON.stringify(meta.dependencies).match(/viewer-contract|wrapper-generator|workspace:/))
      throw Error(name);
    for (const key of Object.values(meta.exports)) {
      for (const field of ["types", "import"])
        if (!readFileSync(join(folder, key[field])).length) throw Error(name);
    }
  }
  write("tsconfig.json", {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      skipLibCheck: false,
      strict: true,
      noEmit: true,
      types: [],
    },
    include: ["check.ts"],
  });
  run(resolve("node_modules/.bin/tsc"), ["-p", "."]);
}
async function bundle(workspace) {
  const input = workspace ? "workspaces.js" : "viewers.js";
  write(
    input,
    wrappers
      .map(
        (name) =>
          `export {Vellum${workspace ? "Workspace" : "Viewer"} as ${name}} from "@vellum/${name}${workspace ? "/workspace" : ""}";`,
      )
      .join("\n"),
  );
  const out = await build({
    root: dir,
    configFile: false,
    logLevel: "error",
    build: {
      write: false,
      minify: false,
      lib: { entry: join(dir, input), formats: ["es"], fileName: "sdk" },
    },
  });
  const ids = [out]
    .flat()
    .flatMap((result) => result.output.flatMap((chunk) => Object.keys(chunk.modules ?? {})));
  if (ids.some((id) => /viewer-contract|wrapper-generator/.test(id)))
    throw Error("Build-only package in runtime");
  if (ids.some((id) => id.endsWith("/components/vellum-workspace.js")) !== workspace)
    throw Error("Workspace registration mismatch");
  if (!ids.some((id) => id.endsWith("/vellum-viewer.js")))
    throw Error("Viewer registration missing");
  console.log(input, ids.length, "modules");
}
try {
  const packages = pack();
  console.log(readdirSync(dir).filter((name) => name.endsWith(".tgz")));
  install(packages);
  await bundle(false);
  await bundle(true);
  for (const [script, args] of [
    ["generate-sbom", ["--verify", "--out", join(dir, "sbom.json")]],
    ["generate-asset-manifest", ["--out", join(dir, "assets.json")]],
    [
      "verify-release-versions",
      ["--sbom", join(dir, "sbom.json"), "--manifest", join(dir, "assets.json")],
    ],
  ])
    run("node", [`scripts/${script}.mjs`, ...args], process.cwd());
} finally {
  rmSync(dir, { recursive: true, force: true });
}
