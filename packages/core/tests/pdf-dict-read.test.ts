import { describe, expect, it } from "vitest";
import {
  getPdfDictArrayInner,
  getPdfDictInt,
  getPdfDictName,
  getPdfDictRef,
  getPdfDictRefString,
  getPdfDictSubdict,
  getPdfDictValue,
  hasTopLevelPdfDictKey,
  replaceTopLevelPdfDictEntry,
} from "../src/pdf-dict-read.js";

describe("pdf-dict-read structural helpers", () => {
  it("reads top-level entries while ignoring nested dicts, string literals, and comments", () => {
    const dict = [
      "<<",
      "  /Type /Annot",
      "  /Sub#74ype /Wid#67et",
      "  /Title (/Type /Page /Parent 9 0 R)",
      "  % /Parent 99 0 R /Count 77",
      "  /DecodeParms << /Predictor 12 /Type /FakeNested /Parent 88 0 R >>",
      "  /Rect [0 0 120 24]",
      "  /Parent 5 0 R",
      "  /Count 3",
      ">>",
    ].join("\n");

    expect(getPdfDictName(dict, "/Type")).toBe("/Annot");
    expect(getPdfDictName(dict, "/Subtype")).toBe("/Widget");
    expect(getPdfDictRef(dict, "/Parent")).toBe(5);
    expect(getPdfDictRefString(dict, "/Parent")).toBe("5 0 R");
    expect(getPdfDictInt(dict, "/Count")).toBe(3);
    expect(hasTopLevelPdfDictKey(dict, "/Predictor")).toBe(false);
    expect(getPdfDictArrayInner(dict, "/Rect")).toBe("0 0 120 24");
    expect(getPdfDictValue(dict, "/Title")).toBe("(/Type /Page /Parent 9 0 R)");

    const parms = getPdfDictSubdict(dict, "/DecodeParms");
    expect(parms).toBeTruthy();
    expect(getPdfDictInt(parms ?? "", "/Predictor")).toBe(12);
    expect(getPdfDictRef(parms ?? "", "/Parent")).toBe(88);
  });

  it("handles trailer and indirect object wrappers", () => {
    const trailer = "trailer << /Size 42 /Root 1 0 R /Info 2 0 R /ID [<AA11> <BB22>] >>";
    expect(getPdfDictInt(trailer, "/Size")).toBe(42);
    expect(getPdfDictRef(trailer, "/Root")).toBe(1);
    expect(getPdfDictRefString(trailer, "/Info")).toBe("2 0 R");
    expect(getPdfDictArrayInner(trailer, "/ID")).toBe("<AA11> <BB22>");

    const indirect = "12 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>";
    expect(getPdfDictName(indirect, "/Type")).toBe("/Pages");
    expect(getPdfDictArrayInner(indirect, "/Kids")).toBe("3 0 R 4 0 R");

    const fileTail =
      "11 0 obj << /Type /Annot /Root 99 0 R >> endobj\nxref\n0 12\ntrailer\n<< /Size 12 /Root 1 0 R >>\nstartxref\n100\n%%EOF";
    expect(getPdfDictRef(fileTail, "/Root")).toBe(1);
    expect(getPdfDictInt(fileTail, "/Size")).toBe(12);
  });

  it("replaces and strips top-level entries without corrupting nested dicts", () => {
    const dict =
      "10 0 obj << /Kids [1 0 R [2 0 R]] /Meta << /Kids [9 0 R] /Parent 99 0 R >> /Parent 4 0 R >>";
    const replaced = replaceTopLevelPdfDictEntry(dict, "/Kids", "/Kids [7 0 R 8 0 R]");
    expect(replaced.replaced).toBe(true);
    expect(replaced.text).toContain("/Kids [7 0 R 8 0 R]");
    expect(replaced.text).toContain("/Meta << /Kids [9 0 R] /Parent 99 0 R >>");

    const stripped = replaceTopLevelPdfDictEntry(replaced.text, "/Parent", "");
    expect(stripped.replaced).toBe(true);
    expect(hasTopLevelPdfDictKey(stripped.text, "/Parent")).toBe(false);
    expect(stripped.text).toContain("/Meta << /Kids [9 0 R] /Parent 99 0 R >>");
  });
});
