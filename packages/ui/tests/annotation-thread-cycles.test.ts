import type { Annotation } from "@vellum-sdk/core";
import { expect, it } from "vitest";
import {
  filterAnnotationsList,
  groupAnnotationReplies,
} from "../src/controllers/annotation-filter.js";

function note(id: string, inReplyTo?: string): Annotation {
  return {
    id,
    pageIndex: 0,
    rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
    createdAt: null,
    author: `Author ${id}`,
    color: { r: 0, g: 0, b: 0, a: 255 },
    kind: { type: "note", contents: id },
    inReplyTo,
  };
}

it("selects the same card and replies from every cyclic entry point #4254", () => {
  const first = note("a", "b");
  const second = note("b", "a");
  const attached = note("0", "b");
  const self = note("self", "self");
  for (const annotations of [
    [first, second, attached, self],
    [second, first, attached, self],
    [attached, second, first, self],
  ]) {
    expect(filterAnnotationsList(annotations, "all", "all", "")).toEqual([first, self]);
    expect(filterAnnotationsList(annotations, "all", "all", "Author a")).toEqual([first]);
    expect(filterAnnotationsList(annotations, "all", "all", "Author b")).toEqual([]);
    const replies = groupAnnotationReplies(annotations);
    expect([...replies.keys()]).toEqual(["a"]);
    expect(replies.get("a")).toEqual(
      annotations.filter((item) => item === second || item === attached),
    );
  }
});

it("preserves ordinary and detached threads when a descendant comes first", () => {
  const parent = note("root");
  const child = note("child", "root");
  const grandchild = note("grandchild", "child");
  const orphan = note("orphan", "missing");
  const annotations = [grandchild, child, parent, orphan];
  expect(filterAnnotationsList(annotations, "all", "all", "")).toEqual([parent, orphan]);
  expect(groupAnnotationReplies(annotations)).toEqual(new Map([["root", [grandchild, child]]]));
});
