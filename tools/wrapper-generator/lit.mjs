import { pascal, typeSources } from "./validate.mjs";

export function imports(body) {
  return Object.entries(typeSources)
    .map(([path, names]) => {
      const used = names.filter((name) => new RegExp(`\\b${name}\\b`).test(body));
      return used.length ? `import type {${used.join(",")}} from "${path}";` : "";
    })
    .join("\n");
}

function field([name, p]) {
  const type = p.type === "boolean" ? "Boolean" : p.type === "number" ? "Number" : "String";
  const converter =
    p.converter === "elements"
      ? "converter:(value)=>readOptionList(value)??[]"
      : p.converter
        ? "converter:readOptionList"
        : p.attribute === false
          ? ""
          : `type:${type}`;
  const decorator = `@property({attribute:${JSON.stringify(p.attribute)},reflect:${!!p.reflect},${converter}})`;
  const initial = p.initial === undefined ? "" : `=${JSON.stringify(p.initial)}`;
  const valueType = p.type + (initial ? "" : " | undefined");
  const declaration = `${name}${initial ? "" : "?"}:${p.type}${initial};`;
  if (!p.accessor) return `${decorator} ${declaration}`;
  const key = pascal(name);
  return `${
    p.shared
      ? `private stored${key}:${valueType}${initial};`
      : `protected abstract read${key}():${valueType};
 protected abstract write${key}(value:${valueType}):void;`
  }
 ${decorator}
 get ${name}():${valueType}{return this.${p.shared ? `stored${key}` : `read${key}()`};}
 set ${name}(value:${valueType}){${p.shared ? `this.stored${key}=value;this.syncViewerOption?.(viewer=>{viewer.${name}=value;});` : `this.write${key}(value);`}}`;
}
export function litProperties(components) {
  const shared = Object.entries(components[0].properties).filter(([, p]) => p.shared);
  const body = `export abstract class ViewerOptionsElement extends LitElement {
 protected syncViewerOption?(update:(viewer:ViewerOptionsElement)=>void):void;
 ${shared.map(field).join("\n")}
 }
 ${components
   .map(
     (c) => `export abstract class ${c.name}Properties extends ViewerOptionsElement{
 ${Object.entries(c.properties)
   .filter(([, p]) => !p.shared)
   .map(field)
   .join("\n")}
 }`,
   )
   .join("\n")}`;
  return `${imports(body)}
 import {LitElement} from "lit";
 import {property} from "lit/decorators.js";
 import {readOptionList} from "../components/option-list.js";
 ${body}`;
}

import { parseType } from "./validate.mjs";

export function litApi(c) {
  const methods = Object.entries(c.methods)
    .map(([key, type]) => {
      const node = parseType(type, key);
      const params = node.parameters.map((p) => p.getText()).join(",");
      const args = node.parameters.map((p) => p.name.getText()).join(",");
      const signature = `(${params}):${node.type.getText()}`;
      const name = `impl${pascal(key)}`;
      const call = `this.${name}(${args})`;
      return `protected abstract ${name}${signature};
 ${c.bound?.includes(key) ? `${key}=${signature}=>${call};` : `${key}${signature}{${node.type.getText() === "void" ? "" : "return "}${call};}`}`;
    })
    .join("\n");
  const body = `export interface ${c.name}Events{
 ${Object.entries(c.events)
   .map(([key, e]) => `"${key}":CustomEvent<${e.detail}>;`)
   .join("\n")}
 }
 export abstract class ${c.name}Api extends ${c.name}Properties{
 ${methods}
 }`;
  return `${imports(body)}\nimport {${c.name}Properties} from "./properties.js";\n${body}`;
}

export function litEntry({ name, module, register = [], isolateChildren }) {
  const related = {
    viewer:
      'export type {ExternalLinkClickDetail} from "./components/link-layer.js";export type {PrintResult} from "./controllers/print-types.js";export type {ViewerCommand,ViewerControlState,ViewerPanel} from "./controllers/viewer-commands.js";export type {DocumentInfo, DocumentSource, TrustedTypesPolicyLike, VellumDiagnosticSummary,VellumLocale} from "@vellum-sdk/core";export type {ViewerTheme} from "./vellum-viewer.js";',
    workspace: `export type { VellumLocale } from "@vellum-sdk/core";
 export { WorkspaceState,type WorkspaceTab } from "./components/vellum-workspace.js";
 export type { WorkspaceChange, WorkspaceResetOptions } from "./controllers/workspace-reset.js";
 export type { VellumViewerElement, ViewerTheme } from "./vellum-viewer.js";`,
  };
  return `export {VellumError,getMessages} from "@vellum-sdk/core";
 ${register.map((path) => `import "./${path}.js";`).join("\n")}
 export {Vellum${name}Element} from "./${module}.js";
 export type {${name}Events} from "./generated/${name.toLowerCase()}-api.js";
 ${
   isolateChildren
     ? `export function own${name}Listener(host:EventTarget,listener?:EventListener):EventListener|undefined{
 if(!listener)return undefined;
 return event=>{if(event.composedPath()[0]===host)listener(event);};
 }`
     : ""
 }
 ${related[name.toLowerCase()] ?? ""}`;
}
