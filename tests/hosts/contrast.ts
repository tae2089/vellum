import type { Page } from "@playwright/test";

/** Text contrast against the nearest painted background, across shadow roots. */
export const lowContrast = (p: Page, selector: string, dark = true) =>
  p
    .locator(selector)
    .first()
    .evaluate((root, dark) => {
      type Rgba = [number, number, number, number];
      const parse = (value: string): Rgba => {
        const [r = 0, g = 0, b = 0, a = 1] = (value.match(/[\d.]+/g) ?? []).map(Number);
        return [r, g, b, a];
      };
      const luminance = (color: Rgba) => {
        const [r, g, b] = color.slice(0, 3).map((v) => {
          const c = v / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const parent = (el: Element) =>
        el.assignedSlot ?? el.parentElement ?? (el.getRootNode() as ShadowRoot).host ?? null;
      const background = (el: Element | null): Rgba => {
        for (let at = el; at; at = parent(at)) {
          const color = parse(getComputedStyle(at).backgroundColor);
          if (color[3] > 0.5) return color;
        }
        return [255, 255, 255, 1];
      };
      const problems: string[] = [];
      const visit = (el: Element) => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        // A fully transparent control, such as a native select under its styled label, shows nothing.
        const painted = [
          box.width > 0,
          box.height > 0,
          style.visibility !== "hidden",
          Number(style.opacity) > 0,
        ].every(Boolean);
        const hasText =
          el.matches("input:not([type=checkbox]):not([type=radio]), select, textarea") ||
          [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
        if (painted && hasText && !el.matches(":disabled, style, option")) {
          const back = luminance(background(el));
          const text = luminance(parse(style.color));
          const ratio = (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05);
          const name = `${el.localName}.${el.className} "${el.textContent?.trim().slice(0, 30)}"`;
          if (dark && back > 0.5) problems.push(`light background: ${name}`);
          else if (ratio < 4.5) problems.push(`contrast ${ratio.toFixed(2)}: ${name}`);
        }
        for (const child of [...(el.shadowRoot?.children ?? []), ...el.children]) visit(child);
      };
      visit(root);
      return problems;
    }, dark);
