import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";

const read = (path) => readFileSync(path, "utf8");
const lifecycle = new Set(["render", "connectedCallback", "disconnectedCallback"]);
const api = new Map();
const excluded = new Map();
for (const [group, file, name] of [
  ["Shared", "components/viewer-options", "ViewerOptionsElement"],
  ["Viewer", "vellum-viewer", "VellumViewerElement"],
  ["Workspace", "components/vellum-workspace", "VellumWorkspaceElement"],
]) {
  const path = `packages/ui/dist/${file}.d.ts`;
  const src = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
  const cls = src.statements.find((s) => ts.isClassDeclaration(s) && s.name?.text === name);
  assert(cls, name);
  const base = cls.heritageClauses[0].types[0].expression.getText();
  assert.equal(base, group === "Shared" ? "LitElement" : "ViewerOptionsElement");
  const rows = [];
  for (const m of cls.members) {
    const key = m.name?.getText() ?? "constructor";
    const why =
      ts
        .getModifiers(m)
        ?.find((mod) => ["static", "private", "protected"].includes(mod.getText()))
        ?.getText() ??
      (ts.getJSDocTags(m).some((tag) => tag.tagName.text === "internal")
        ? "@internal"
        : lifecycle.has(key)
          ? "Lit"
          : undefined);
    if (why) {
      const list = excluded.get(why) ?? [];
      list.push(`${group}.${key}`);
      excluded.set(why, list);
      continue;
    }
    const kind = ts.isMethodDeclaration(m)
      ? "method"
      : ts.isGetAccessor(m)
        ? "get"
        : ts.isSetAccessor(m)
          ? "set"
          : ts.isPropertyDeclaration(m)
            ? m.type && ts.isFunctionTypeNode(m.type)
              ? "function"
              : "property"
            : null;
    assert(kind, `Unclassified: ${name}.${key}`);
    rows.push([kind, m.getText().replace(/\s+/g, " ")]);
  }
  api.set(group, rows);
}
const events = {
  "document-load": "vellum-viewer",
  "document-close": "controllers/viewer-connect",
  "page-change": "vellum-viewer",
  "mask-authors-change": "controllers/author-alias",
  "mask-form-values-change": "components/form-layer-options",
  "vellum-pdf-save": "controllers/document-io",
  "vellum-xfdf-export": "controllers/document-io",
  "vellum-print-result": "controllers/print-interactive",
  "vellum-external-link": "components/link-layer",
  "viewer-error": "controllers/load-failure",
  "viewer-diagnostic": "controllers/load-failure",
};
const lines = [
  "# Vellum 공개 API 전환 기준",
  "",
  "기준 커밋 1b51c81 · S1.1 · #2273. 이전 선언은 #2273 브랜치에서 UI 빌드 후 node tools/wrapper-generator/inventory.mjs 로 대조한다. 현재 선언은 pnpm verify:api 로 검사한다. 이 목록은 이전 버전의 동작을 비교하기 위한 기록이다.",
  "",
  "## 공개 경로",
  "",
];
for (const pkg of ["ui", "react", "vue"]) {
  const manifest = JSON.parse(read(`packages/${pkg}/package.json`));
  for (const [entry, target] of Object.entries(manifest.exports)) {
    lines.push(`- ${manifest.name}${entry.slice(1)} → ${target.import} / ${target.types}`);
  }
}
for (const [group, rows] of api) {
  lines.push("", `## ${group}`, "");
  if (group !== "Shared") lines.push("Shared의 모든 속성과 접근자를 상속한다.", "");
  for (const [kind, signature] of rows) lines.push(`- ${kind} \`${signature}\``);
}
lines.push(
  "",
  "## Viewer 공개 이벤트",
  "",
  "Workspace 자체 이벤트는 viewer-error와 viewer-diagnostic이다. 자식 패널에서 버블링한 이벤트와 구별한다. viewer-diagnostic은 발행 요소에 머무르며 외부 링크는 취소할 수 있다. 저장 및 내보내기는 다운로드 직전 알림이다.",
  "",
);
for (const [name, path] of Object.entries(events)) {
  assert(read(`packages/ui/src/${path}.ts`).includes(`"${name}"`), name);
  lines.push(`- \`${name}\` · ${path}.ts`);
}
lines.push(
  "",
  "## 범위에서 제외한 항목",
  "",
  "DOM과 Lit에서 상속한 기본 멤버 및 렌더링 훅은 플랫폼 책임이다. 정적 멤버는 인스턴스 API가 아니다. 접근 제한 또는 @internal 표시는 구현 세부 사항이다. 독립 패널의 자체 이벤트와 로컬 입력 이벤트(password-submit, vellum-encrypt-save, hwp-export)는 호스트의 공개 이벤트로 승격하지 않는다.",
);
for (const [reason, names] of excluded)
  lines.push("", `### ${reason}`, "", names.map((n) => `- ${n}`).join("\n"));
const result = `${lines.join("\n")}\n`;
const dest = "docs/viewer-api-baseline.md";
if (process.argv.includes("--write")) writeFileSync(dest, result);
else assert.equal(result, read(dest), "API inventory differs from reviewed declarations");
console.log([...api].map(([group, rows]) => [group, rows.length]));
