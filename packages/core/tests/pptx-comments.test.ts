import { expect, it } from "vitest";
import { readSlideComments } from "../src/adapters/pptx/pptx-comments.js";
import type { AnnotationRect } from "../src/annotation-types.js";
import {
  commentsPath,
  commentsRelationship,
  commentsXml,
  positionlessCommentDeck,
} from "./pptx-positionless-comments-fixture.js";
import { parsePptxArchive } from "./pptx-test-parse.js";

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

const size = { width: 720, height: 405 };
const legacy = (xml: string) =>
  readSlideComments(
    async () => xml,
    commentsRelationship,
    new Map([["comments", commentsPath]]),
    new Map(),
    0,
    size,
  );

function expectNoOverlap(rects: readonly AnnotationRect[]) {
  for (const [i, a] of rects.entries()) {
    for (const b of rects.slice(i + 1)) {
      expect(
        a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y,
      ).toBe(true);
    }
  }
}

it.each([
  { name: "TypeScript", parse: legacy },
  {
    name: "real Rust WASM",
    parse: async (xml: string) =>
      (await parsePptxArchive(positionlessCommentDeck(xml), "review.pptx")).slides[0]?.comments ??
      [],
  },
])("#4106 $name places all 18 unpositioned comments without overlap", async ({ parse }) => {
  const notes = await parse(commentsXml(18));
  expect(notes.map((note) => note.kind)).toEqual(
    Array.from({ length: 18 }, (_, i) => ({ type: "note", contents: `Review note ${i + 1}` })),
  );
  expectNoOverlap(notes.map(({ rect }) => rect));
});

it("#4106 reserves later authored positions and keeps valid partial coordinates", async () => {
  const xml = commentsXml(
    18,
    [
      '<p:cm idx="19"><p:pos x="5184" y="259"/><p:text>Reserved position</p:text></p:cm>',
      '<p:cm idx="20"><p:pos x="864" y="648"/><p:text>Authored position</p:text></p:cm>',
      '<p:cm idx="21"><p:pos x="2880"/><p:text>Missing Y</p:text></p:cm>',
      '<p:cm idx="22"><p:pos y="972"/><p:text>Missing X</p:text></p:cm>',
    ].join(""),
  );
  const positioned = await legacy(xml);
  const wasm = await parsePptxArchive(positionlessCommentDeck(xml), "review.pptx");
  expect(wasm.slides[0]?.comments?.map(({ rect }) => rect)).toEqual(
    positioned.map(({ rect }) => rect),
  );
  expect(positioned[18]?.rect).toMatchObject({ x: 0.9, y: 259 / 8 / size.height });
  expect(positioned[19]?.rect).toMatchObject({ x: 0.15, y: 0.2 });
  expect(positioned[20]?.rect.x).toBe(0.5);
  expect(positioned[21]?.rect.y).toBe(0.3);
  expectNoOverlap(positioned.map(({ rect }) => rect));
});
