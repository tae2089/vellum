<script>
// biome-ignore lint/correctness/noUnusedImports: Used in the Svelte template.
import { VellumViewer } from "@vellum-sdk/svelte";

let { events } = $props();
// biome-ignore lint/correctness/noUnusedVariables: Spread in the Svelte template.
let props = $state.raw({});
let api;
// biome-ignore lint/correctness/noUnusedVariables: Bound in the Svelte template.
const record = (e) => events.push(e);
export function getHandle() {
  return api;
}
export function update(next) {
  props = next;
}
</script>
<VellumViewer bind:this={api} onPageChange={record} onExternalLink={e=>e.preventDefault()} {...props} />
