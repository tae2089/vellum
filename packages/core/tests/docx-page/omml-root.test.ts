import { describe, expect, it } from "vitest";
import { formatOmmlToPlainText, parseOmmlMath } from "../../src/adapters/office-omml.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const root = (degree: string) =>
  formatOmmlToPlainText(
    parseOmmlMath(
      `<m:oMath><m:rad><m:deg>${degree}</m:deg><m:e>${run("x")}</m:e></m:rad></m:oMath>`,
    ),
  );

describe("#2650 root degree", () => {
  it("writes the degree as a superscript", () => {
    expect(root(run("3"))).toBe("³√(x)");
    expect(root(run("12"))).toBe("¹²√(x)");
    expect(root(run("n+1"))).toBe("ⁿ⁺¹√(x)");
    expect(root("")).toBe("√(x)");
  });

  it("names the degree when it has no superscript form", () => {
    expect(root(run("π"))).toBe("root(π,x)");
  });
});
