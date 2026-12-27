import { callbackName } from "./validate.mjs";
// All three lists come from the contract. Expose a small subset for the smoke host.
export function binding({ properties, methods, events }) {
  return `export function bind(host:HTMLElement,props:Record<string,unknown>){
 const cleanup:Array<()=>void>=[];
 for(const [name,key] of Object.entries(${JSON.stringify(Object.fromEntries(Object.keys(events).map((n) => [n, callbackName(n)])))})){
 const fn=props[key];
 if(typeof fn!=="function") continue;
 const listener=(event:Event)=>fn(event);
 host.addEventListener(name,listener);
 cleanup.push(()=>host.removeEventListener(name,listener));
 }
 for(const key of ${JSON.stringify(Object.keys(properties))})if(key in props) Reflect.set(host,key,props[key]);
 return {dispose:()=>{for(const stop of cleanup)stop()},${Object.keys(methods)
   .map((n) => `${n}:(...args:unknown[])=>Reflect.apply(Reflect.get(host,"${n}"),host,args)`)
   .join(",")}};
 }`;
}
