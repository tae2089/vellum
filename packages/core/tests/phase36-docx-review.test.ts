import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import {
  acceptAllTrackedChanges,
  addDocxComment,
  applyTrackedChangeDecision,
  parseDocxComments,
  parseDocxTrackedChanges,
  readDocxReviewXml,
  rejectAllTrackedChanges,
  repackageDocxReview,
} from "../src/index.js";

const SAMPLE_DOC_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
  "<w:p><w:r><w:t>Hello </w:t></w:r>" +
  '<w:del w:id="1" w:author="Kim" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>old</w:delText></w:r></w:del>' +
  '<w:ins w:id="2" w:author="Lee" w:date="2026-01-02T00:00:00Z"><w:r><w:t>new</w:t></w:r></w:ins>' +
  "<w:r><w:t> world</w:t></w:r></w:p></w:body></w:document>";

describe("phase 36.1 DOCX tracked changes & Word comments", () => {
  it("parses and individually accepts/rejects tracked changes", () => {
    const changes = parseDocxTrackedChanges(SAMPLE_DOC_XML);
    expect(changes).toHaveLength(2);
    expect(changes[0]).toMatchObject({ id: "1", type: "delete", author: "Kim", text: "old" });
    expect(changes[1]).toMatchObject({ id: "2", type: "insert", author: "Lee", text: "new" });

    const accepted = acceptAllTrackedChanges(SAMPLE_DOC_XML);
    expect(accepted).toContain("<w:t>new</w:t>");
    expect(accepted).not.toContain("old");
    expect(accepted).not.toContain("<w:ins");
    expect(accepted).not.toContain("<w:del");

    const rejected = rejectAllTrackedChanges(SAMPLE_DOC_XML);
    expect(rejected).toContain("<w:t>old</w:t>");
    expect(rejected).not.toContain("new");

    const partial = applyTrackedChangeDecision(SAMPLE_DOC_XML, "1", "reject");
    expect(partial).toContain("<w:t>old</w:t>");
    expect(partial).toContain('<w:ins w:id="2"');
  });

  it("parses and appends Word comments", () => {
    const first = addDocxComment(null, {
      author: "Park",
      initials: "PK",
      date: "2026-01-03T10:00:00Z",
      text: "Check wording here",
    });
    expect(first.comment.id).toBe("0");
    const second = addDocxComment(first.xml, {
      author: "Choi",
      date: "2026-01-04T11:00:00Z",
      text: "Looks good",
      resolved: true,
    });
    const parsed = parseDocxComments(second.xml);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ id: "0", author: "Park", initials: "PK" });
    expect(parsed[1]).toMatchObject({ id: "1", author: "Choi", resolved: true });
  });

  it("repackages document.xml and comments.xml into a valid DOCX archive", async () => {
    const enc = new TextEncoder();
    const original = buildStoredZip([
      { name: "[Content_Types].xml", data: enc.encode("<Types/>") },
      { name: "word/document.xml", data: enc.encode(SAMPLE_DOC_XML) },
    ]);
    const nextDoc = acceptAllTrackedChanges(SAMPLE_DOC_XML);
    const nextComments = addDocxComment(null, {
      author: "Reviewer",
      date: "2026-01-05T00:00:00Z",
      text: "Approved all edits",
    }).xml;
    const repackaged = await repackageDocxReview(original, {
      documentXml: nextDoc,
      commentsXml: nextComments,
    });
    const roundtrip = await readDocxReviewXml(repackaged);
    expect(roundtrip.documentXml).toContain("<w:t>new</w:t>");
    expect(roundtrip.documentXml).not.toContain("<w:ins");
    expect(roundtrip.commentsXml).toContain("Approved all edits");
  });
});
