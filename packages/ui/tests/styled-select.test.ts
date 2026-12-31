import { render } from "lit";
import { describe, expect, it } from "vitest";
import { renderStyledSelect } from "../src/components/styled-select.js";

describe("renderStyledSelect", () => {
  it("renders wrapper, label, single chevron, and accessible select overlay", () => {
    const htmlOut = renderStyledSelect({
      displayLabel: "AES-256",
      value: "aes-256",
      name: "algorithm",
      ariaLabel: "Encryption algorithm",
      wrapClass: "dialog-select-wrap",
      selectClass: "review-select",
      disabled: true,
      options: [
        { value: "aes-256", label: "AES-256" },
        { value: "aes-128", label: "AES-128" },
      ],
      onChange: () => {},
    });

    expect(htmlOut.strings.join("")).toContain("hwp-select-wrap");
    expect(htmlOut.strings.join("")).toContain("hwp-select-label");
    expect(htmlOut.strings.join("")).toContain("hwp-select-chevron");
    expect(htmlOut.strings.join("")).toContain("<select");
    expect(htmlOut.strings.join("")).toContain("name=");
    expect(htmlOut.strings.join("")).toContain("aria-label=");
    expect(htmlOut.strings.join("")).toContain("?disabled=");
    expect(htmlOut.values).toContain("dialog-select-wrap");
    expect(htmlOut.values).toContain("AES-256");
    expect(htmlOut.values).toContain("algorithm");
    expect(htmlOut.values).toContain("Encryption algorithm");
    expect(htmlOut.values).toContain(true);
    expect(render).toBeTypeOf("function");
  });
});
