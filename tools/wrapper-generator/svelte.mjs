import { model } from "./framework.mjs";

export function svelte(c) {
  const { code, component, element, tag } = model(c);
  const path = c.name.toLowerCase();
  const runtime = `./${path}-runtime.js`;
  return {
    [`packages/svelte/src/${path}-runtime.ts`]: `${code}\nexport {applyInputs,listen,handle};`,
    [`packages/svelte/src/${path === "viewer" ? "index" : path}.ts`]: `
 import type {Component} from "svelte";
 import type {Inputs,Callbacks,${component}Handle} from "${runtime}";
 import view from "./${path}.svelte.js";
 export type * from "${runtime}";
 export type ${component}Props=Inputs&Callbacks;
 export const ${component}:Component<${component}Props,${component}Handle>=view;`,
    [`packages/svelte/src/${path}.svelte.d.ts`]: `
 import type {Component} from "svelte";
 import type {Inputs,Callbacks,${component}Handle} from "${runtime}";
 declare const view:Component<Inputs&Callbacks,${component}Handle>;
 export default view;`,
    [`packages/svelte/src/${path}.svelte`]: `
<script lang="ts">
 import {untrack} from "svelte";
 import {applyInputs,listen,handle,type Inputs,type Callbacks,type ${element}} from "${runtime}";
 let props:Inputs&Callbacks=$props();
 let el:${element}|null=$state.raw(null);
 export {el as element};
 export function getElement(){return el;}
 const api=handle(getElement${c.properties.locale ? ",()=>props.locale" : ""});
 ${Object.keys(c.methods)
   .map((k) => `export const ${k}=api.${k};`)
   .join("\n ")}
 let previous:Inputs={};
 $effect(()=>{
   const host=el;
   if(!host)return;
   const next={...props};
   return untrack(()=>{
     const dispose=listen(host,next);
     applyInputs(host,previous,next);
     previous=next;
     return dispose;
   });
 });
</script>
<${tag} bind:this={el}></${tag}>`,
  };
}
