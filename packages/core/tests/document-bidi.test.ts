import { expect, it } from "vitest";
import { parseAlign, resolveToggle } from "../src/adapters/docx/docx-xml.js";

it("maps logical start/end according to paragraph direction without reversing physical alignment", () => {
  expect(parseAlign("start", true)).toBe("right");
  expect(parseAlign("end", true)).toBe("left");
  expect(parseAlign("left", true)).toBe("left");
  expect(parseAlign("right", true)).toBe("right");
  expect(parseAlign("start")).toBe("left");
  expect(resolveToggle('<w:bidi w:val="off"/>', "w:bidi")).toBe(false);
});
