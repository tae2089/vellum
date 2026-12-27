import { expect, it } from "vitest";
import { readSlideComments } from "../src/adapters/pptx/pptx-comments.js";

it("keeps legacy slide comments when author details are missing #2443", async () => {
  const parts = new Map([["r1", "ppt/comments/comment9.xml"]]);
  const notes = await readSlideComments(
    async (path) => {
      expect(path).toBe("ppt/comments/comment9.xml");
      return '<p:cmLst><p:cm idx="1"><p:pos x="-10" y="160"/><p:text>Review &amp; check</p:text></p:cm><p:cm idx="2"><p:text> </p:text></p:cm></p:cmLst>';
    },
    '<Relationships><Relationship Id="r1" Target="../comments/comment9.xml"/></Relationships>',
    parts,
    new Map(),
    3,
    { width: 100, height: 100 },
  );
  expect(notes).toMatchObject([
    {
      author: null,
      pageIndex: 3,
      rect: { x: 0, y: 0.2 },
      kind: { type: "note", contents: "Review & check" },
    },
  ]);
});
