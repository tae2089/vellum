import type { AnnotationRect, NormalizedRect } from "@vellum-sdk/core";
import { noChange } from "lit";
import { Directive, directive, type ElementPart } from "lit/directive.js";

type Properties = Readonly<Record<string, string | undefined>>;

// Lit's styleMap writes an attribute on its first render. Use individual CSSOM
// properties on every render so the viewer works under style-src 'self'.
class ElementStyle extends Directive {
  private previous?: Properties;

  render(_properties: Properties) {
    return noChange;
  }

  override update(part: ElementPart, [properties]: [Properties]) {
    const { style } = part.element as HTMLElement;
    const previous = this.previous;
    if (previous) {
      for (const name of Object.keys(previous)) {
        if (previous[name] !== undefined && properties[name] === undefined) {
          style.removeProperty(name);
        }
      }
    }
    for (const [name, value] of Object.entries(properties)) {
      if (value !== undefined && value !== previous?.[name]) style.setProperty(name, value);
    }
    this.previous = properties;
    return noChange;
  }
}

export const elementStyle = directive(ElementStyle);

/** Percentage geometry shared by the page's normalized overlays. */
export function rectStyle(rect: NormalizedRect | AnnotationRect) {
  const left = "x" in rect ? rect.x : rect.left;
  const top = "y" in rect ? rect.y : rect.top;
  return {
    left: `${(left * 100).toFixed(4)}%`,
    top: `${(top * 100).toFixed(4)}%`,
    width: `${(rect.width * 100).toFixed(4)}%`,
    height: `${(rect.height * 100).toFixed(4)}%`,
  };
}
