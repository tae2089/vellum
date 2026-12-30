import { model } from "./framework.mjs";

export function angular(c) {
  const { code, callbacks, component, element, tag } = model(c);
  const path = c.name.toLowerCase();
  const events = callbacks.map(([key, cb]) => ({
    key,
    cb,
    event: cb[2].toLowerCase() + cb.slice(3),
  }));
  return {
    [`packages/angular/src/${path}-runtime.ts`]: `${code}\nexport {applyInputs,listen,handle};`,
    [`packages/angular/src/${path === "viewer" ? "index" : path}.ts`]: `
 import {Component,Input,Output,EventEmitter,ViewChild,ElementRef,CUSTOM_ELEMENTS_SCHEMA,type OnChanges,type OnDestroy,type AfterViewInit} from "@angular/core";
 import {applyInputs,handle,listen,type Inputs,type ${element},type ${c.name}Events} from "./${path}-runtime.js";
 export type * from "./${path}-runtime.js";
 @Component({selector:"ng-${tag}",standalone:true,schemas:[CUSTOM_ELEMENTS_SCHEMA],template:'<${tag} #host></${tag}>',styles:[":host{display:block;width:100%;height:100%}"]})
 export class ${component} implements OnChanges,OnDestroy,AfterViewInit{
 @ViewChild("host",{static:true})private host?:ElementRef<${element}>;
 ${Object.keys(c.properties)
   .map((k) => `@Input() ${k}?:Inputs["${k}"];`)
   .join("\n")}
 ${events.map(({ key, event }) => `@Output() readonly ${event}:EventEmitter<${c.name}Events["${key}"]>=new EventEmitter<${c.name}Events["${key}"]>();`).join("\n")}
 private previous:Inputs={};
 private dispose?:()=>void;
 getElement(){return this.host?.nativeElement??null;}
 get element(){return this.getElement();}
 private readonly api=handle(()=>this.getElement()${c.properties.locale ? ",()=>this.locale" : ""});
 ${Object.keys(c.methods)
   .map((k) => `readonly ${k}:${element}["${k}"]=this.api.${k};`)
   .join("\n")}
 ngAfterViewInit(){
 const el=this.getElement();
 if(!el)return;
 this.dispose=listen(el,{
 ${events.map(({ cb, event }) => `${cb}:e=>{if(this.${event}.observed)this.${event}.emit(e);},`).join("\n")}
 });
 this.ngOnChanges();
 }
 ngOnChanges(){
 const el=this.getElement();
 if(!this.dispose||!el)return;
 const next:Inputs={${Object.keys(c.properties)
   .map((k) => `${k}:this.${k},`)
   .join("\n")}};
 applyInputs(el,this.previous,next);
 this.previous=next;
 }
 ngOnDestroy(){this.dispose?.();this.dispose=undefined;this.host=undefined;}
 }`,
  };
}
