import { angular } from "./angular.mjs";
import { react } from "./framework.mjs";
import { svelte } from "./svelte.mjs";
import { vue } from "./vue.mjs";
export function wrappers(component) {
  const path = component.name === "Viewer" ? "index" : component.name.toLowerCase();
  return {
    [`packages/react/src/${path}.ts`]: react(component),
    ...vue(component),
    ...angular(component),
    ...svelte(component),
  };
}
