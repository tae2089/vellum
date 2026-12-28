import { describe, expect, it } from "vitest";
import { threadComments } from "../../src/adapters/docx/docx-page/comment-threads.js";

const comments =
  '<w:comments><w:comment w:id="0"><w:p w14:paraId="0A"/></w:comment><w:comment w:id="1"><w:p w14:paraId="0B"/><w:p w14:paraId="0C"/></w:comment></w:comments>';
const extended =
  '<w15:commentsEx><w15:commentEx w15:paraId="0A" w15:done="1"/><w15:commentEx w15:paraId="0C" w15:paraIdParent="0A" w15:done="0"/></w15:commentsEx>';
const note = (id: string) => ({
  id: `docx-comment-${id}`,
  pageIndex: 0,
  rect: { x: 0, y: Number(id), width: 0, height: 0 },
  color: { r: 0, g: 0, b: 0, a: 0 },
  author: null,
  createdAt: null,
  kind: { type: "note" as const, contents: id },
});

describe("#2720 comment replies and resolved state", () => {
  it("links the reply to its comment and marks the resolved one", () => {
    const [root, reply] = threadComments([note("0"), note("1")], comments, extended);
    expect([root?.status, root?.inReplyTo]).toEqual(["completed", undefined]);
    expect([reply?.inReplyTo, reply?.status]).toEqual(["docx-comment-0", undefined]);
    expect(reply?.rect).toEqual(root?.rect);
  });
});
