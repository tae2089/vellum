import { callbackName } from "./validate.mjs";

const code = (value) => `\`${String(value).replace(/\s+/g, " ").replaceAll("|", "\\|")}\``;
const output = (key) => callbackName(key)[2].toLowerCase() + callbackName(key).slice(3);
function section(c) {
  const rows = [
    `## ${c.name}`,
    "",
    `Web Component는 ${code(`@vellum-sdk/ui/${c.name.toLowerCase()}`)}에서 ${code(c.tag)}를 등록합니다.`,
    "",
    "### 속성",
    "",
    "| 이름 | DOM 속성 | 요소 타입 | 래퍼 입력 타입 | 초기값 |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const [key, p] of Object.entries(c.properties)) {
    const input = p.input ?? (p.type === "string[]" ? "readonly string[]" : p.type);
    rows.push(
      `| ${code(key)} | ${p.attribute === false ? "프로퍼티 전용" : code(p.attribute)} | ${code(p.type)} | ${code(input)} | ${code(JSON.stringify(p.initial) ?? "undefined")} |`,
    );
  }
  rows.push("", "### 메서드", "", "| 이름 | 매개변수와 반환값 |", "| --- | --- |");
  for (const [key, type] of Object.entries(c.methods))
    rows.push(`| ${code(key)} | ${code(type)} |`);
  rows.push(
    "",
    "### 이벤트",
    "",
    "| DOM | React · Svelte | Vue · Angular | 이벤트 타입 | 취소 가능 | 버블링 | Shadow 경계 통과 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const [key, e] of Object.entries(c.events))
    rows.push(
      `| ${code(key)} | ${code(callbackName(key))} | ${code(output(key))} | ${code(`CustomEvent<${e.detail}>`)} | ${e.cancelable ? "예" : "아니요"} | ${e.bubbles ? "예" : "아니요"} | ${e.composed ? "예" : "아니요"} |`,
    );
  const event = Object.hasOwn(c.events, "page-change") ? "page-change" : Object.keys(c.events)[0];
  const cb = callbackName(event);
  const name = `Vellum${c.name}`;
  const sub = c.name === "Viewer" ? "" : `/${c.name.toLowerCase()}`;
  rows.push(
    "",
    "### 프레임워크별 예시",
    "",
    `아래 표의 handle은 ${code(c.name === "Viewer" ? "event.detail.page" : "event.detail.code")}를 읽습니다. Vue에서는 SFC 템플릿을 사용합니다.`,
    "",
    "| 대상 | 가져올 경로 | 템플릿 |",
    "| --- | --- | --- |",
    `| React | ${code(`@vellum-sdk/react${sub}`)} | ${code(`<${name} ${cb}={handle} />`)} |`,
    `| Vue | ${code(`@vellum-sdk/vue${sub}`)} | ${code(`<${name} @${output(event)}="handle" />`)} |`,
    `| Angular | ${code(`@vellum-sdk/angular${sub}`)} | ${code(`<ng-${c.tag} (${output(event)})="handle($event)" />`)} |`,
    `| Svelte | ${code(`@vellum-sdk/svelte${sub}`)} | ${code(`<${name} ${cb}={handle} />`)} |`,
    "",
  );
  return rows;
}
export function reference(components) {
  return [
    "# Vellum 컴포넌트 API",
    "",
    "모든 콜백은 원본 `CustomEvent`를 받습니다. 링크 이동을 막으려면 콜백 안에서 즉시 `event.preventDefault()`를 호출하세요. `viewer-diagnostic`은 해당 요소에서만 수신합니다.",
    "",
    "배열 옵션은 프로퍼티로 전달합니다. 허용 목록을 생략하면 기본 정책을 사용하고 빈 배열은 명시적으로 아무 항목도 허용하지 않습니다. 문서 원본은 옵션 적용 후 전달합니다.",
    "",
    ...components.flatMap(section),
  ].join("\n");
}
export function examples(components) {
  return components
    .flatMap((c) => {
      const path = c.name === "Viewer" ? "index" : c.name.toLowerCase();
      const key = Object.hasOwn(c.events, "page-change") ? "page-change" : Object.keys(c.events)[0];
      const cb = callbackName(key);
      const type = `${c.name}Events`;
      const fn = `handle${c.name}`;
      return [
        `import type {${type}} from "../../../packages/ui/dist/${c.name.toLowerCase()}.js";`,
        `export function ${fn}(event:${type}["${key}"]){return event.detail.${c.name === "Viewer" ? "page" : "code"};}`,
        ...["react", "vue", "svelte"].map(
          (pkg) =>
            `export const ${pkg}${c.name}:import("../../../packages/${pkg}/dist/${path}.js").Vellum${c.name}Props={${cb}:${fn}};`,
        ),
        `export function angular${c.name}(instance:import("../../../packages/angular/dist/${path}.js").Vellum${c.name}):{unsubscribe():void}{return instance.${output(key)}.subscribe(${fn});}`,
      ];
    })
    .join("\n");
}
