import { model } from "./framework.mjs";
export function vue(c) {
  const { code, callbacks, component, element, tag } = model(c);
  const path = c.name.toLowerCase();
  const props = Object.entries(c.properties)
    .map(([key, p]) => {
      return `${key}:{type:${propType(p)} as PropType<Inputs["${key}"]>,default:undefined},`;
    })
    .join("\n");
  const events = callbacks.map(([key, cb]) => ({
    key,
    cb,
    event: cb[2].toLowerCase() + cb.slice(3),
  }));
  return {
    [`packages/vue/src/${path}-runtime.ts`]: `${code}\nexport {applyInputs,listen,handle};`,
    [`packages/vue/src/${path === "viewer" ? "index" : path}.ts`]: `
 import {type DefineComponent,defineComponent,getCurrentInstance,h,onBeforeUnmount,onMounted,onUpdated,shallowRef,type PropType} from "vue";
 import {applyInputs,handle,listen,type Callbacks,type ${component}Handle,type Inputs,type ${element},type ${c.name}Events} from "./${path}-runtime.js";
 export type * from "./${path}-runtime.js";
 const implementation=defineComponent({
 name:"${component}",props:{${props}},
 emits:{${events.map(({ key, event }) => `${event}:(_e:${c.name}Events["${key}"])=>true,`).join("\n")}},
 setup(props,{emit,expose}){
 const el=shallowRef<${element}|null>(null);
 const vm=getCurrentInstance();
 const api=handle(()=>el.value${c.properties.locale ? ",()=>props.locale" : ""});
 expose(api);
 let previous:Inputs={};
 function sync(){
 if(!el.value)return;
 const next:Inputs={...props};
 applyInputs(el.value,previous,next);
 previous=next;
 }
 let dispose:(()=>void)|undefined;
 onMounted(()=>{
 if(!el.value)return;
 dispose=listen(el.value,{
 ${events
   .map(({ cb, event }) => {
     const kebab = event.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
     const kebabCb = `on${kebab[0].toUpperCase()}${kebab.slice(1)}`;
     const hasKebab = kebabCb !== cb;
     const check = hasKebab
       ? `listeners?.["${cb}"]||listeners?.["${cb}Once"]||listeners?.["${kebabCb}"]||listeners?.["${kebabCb}Once"]`
       : `listeners?.["${cb}"]||listeners?.["${cb}Once"]`;
     return `${cb}:(e)=>{const listeners=vm?.vnode.props;if(${check})emit("${event}",e);},`;
   })
   .join("\n")}
 });
 sync();
 });
 onUpdated(sync);
 onBeforeUnmount(()=>dispose?.());
 return ()=>h("${tag}",{ref:el,style:{width:"100%",height:"100%"}});
 }
 });
 // Keep the public declaration portable across Vue 3.4 and 3.5.
 export const ${component}=implementation as unknown as DefineComponent<Inputs&Callbacks,${component}Handle>;
 export type ${component}Props=InstanceType<typeof ${component}>["$props"];`,
  };
}

function propType(p) {
  if (p.type === "boolean") return "Boolean";
  if (p.type === "number") return "Number";
  if (p.input) return "[String,Object]";
  if (p.type.includes("[]")) return "Array";
  return p.attribute === false ? "Object" : "String";
}
