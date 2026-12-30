import { callbackName } from "./validate.mjs";

export function model(c) {
  const { name, properties, events, methods, tag } = c;
  const component = `Vellum${name}`;
  const element = `${component}Element`;
  const path = `@vellum-sdk/ui/${name.toLowerCase()}`;
  const keys = Object.entries(properties);
  const callbacks = Object.keys(events).map((key) => [key, callbackName(key)]);
  const signatures = callbacks
    .map(([key, cb]) => `${cb}?:(event:${name}Events["${key}"])=>void;`)
    .join("\n");
  const inputs = keys
    .map(
      ([key, p]) =>
        `${key}?:${p.input ?? (p.type === "string[]" ? "readonly string[]" : `${element}["${key}"]`)};`,
    )
    .join("\n");
  const delegates = Object.keys(methods)
    .map((key) => `${key}:(...args)=>mounted().${key}(...args),`)
    .join("\n");
  const sync = keys
    .filter(([, p]) => p.phase === "options")
    .map(([key, p]) => {
      const val =
        p.type === "string[]"
          ? `[...(next.${key}??[])]`
          : `next.${key}${p.initial === undefined ? "" : `??${JSON.stringify(p.initial)}`}`;
      if (p.type === "boolean" && p.attribute && !p.reflect)
        return `${key}:(el,next)=>{el.toggleAttribute("${p.attribute}",${val});if(el.${key}!== (${val}))el.${key}=${val};},`;
      return `${key}:(el,next)=>{el.${key}=${val};},`;
    })
    .join("\n");
  const source = properties.src
    ? `if(previous.src!==next.src){
 const src=next.src;
 el.src=typeof src==="string"?src:"";
 if(src&&typeof src!=="string")void el.loadDocument(src);
 else if(!src&&previous.src&&typeof previous.src!=="string")el.clearDocument();
 }`
    : "";
  const code = `import {getMessages,VellumError${c.isolateChildren ? `,own${name}Listener` : ""}} from "${path}";
 import type {${element},${name}Events${properties.src ? ",DocumentSource" : ""}} from "${path}";
 export type * from "${path}";
 export type {TrustedTypesPolicyLike} from "@vellum-sdk/ui/viewer";
 export interface Inputs{${inputs}}
 export interface Callbacks{${signatures}}
 export type ${component}Handle=Pick<${element},${
   Object.keys(methods)
     .map((key) => JSON.stringify(key))
     .join("|") || "never"
 }>&{
 getElement():${element}|null;readonly element:${element}|null;
 };
 function handle(get:()=>${element}|null,getLocale?:()=>Parameters<typeof getMessages>[0]):${component}Handle{
 function mounted(){const el=get();if(!el)throw new VellumError("DOCUMENT_NOT_LOADED",getMessages(getLocale?.()??"en").errors.DOCUMENT_NOT_LOADED);return el;}
 return {getElement:get,get element(){return get();},${delegates}};
 }
 const setters:Partial<Record<keyof Inputs,(el:${element},next:Inputs)=>void>>={${sync}};
 function applyInputs(el:${element},previous:Inputs,next:Inputs){
 for(const key of Object.keys(setters) as (keyof Inputs)[])if(previous[key]!==next[key])setters[key]?.(el,next);
 ${source}
 }
 function listen(el:${element},callbacks:Callbacks){
 const listeners:Record<string,EventListener|undefined>={
 ${callbacks.map(([key, cb]) => `"${key}":${c.isolateChildren ? `own${name}Listener(el,` : ""}callbacks.${cb} as EventListener|undefined${c.isolateChildren ? ")" : ""},`).join("\n")}
 };
 for(const [key,listener] of Object.entries(listeners))if(listener)el.addEventListener(key,listener);
 return ()=>{for(const [key,listener] of Object.entries(listeners))if(listener)el.removeEventListener(key,listener);};
 }`;
  return { component, element, tag, callbacks, code };
}
export function react(c) {
  const { component, element, tag, code } = model(c);
  return `import React,{useLayoutEffect,useRef,useImperativeHandle} from "react";
 ${code}
 export interface ${component}Props extends Inputs,Callbacks {style?:React.CSSProperties;className?:string;}
 export const ${component}=React.forwardRef<${component}Handle,${component}Props>(function ${component}(props,ref){
 const current=useRef<${element}>(null);
 const previous=useRef<Inputs>({});
 ${c.properties.locale ? `const localeRef=useRef(props.locale);localeRef.current=props.locale;\n useImperativeHandle(ref,()=>handle(()=>current.current,()=>localeRef.current),[]);` : `useImperativeHandle(ref,()=>handle(()=>current.current),[]);`}
 useLayoutEffect(()=>{
 const el=current.current;
 if(!el)return;
 const dispose=listen(el,props);
 const before=previous.current;
 previous.current=props;
 applyInputs(el,before,props);
 return dispose;
 });
 return React.createElement("${tag}",{ref:current,class:props.className,style:{width:"100%",height:"100%",...props.style}});
 });`;
}
