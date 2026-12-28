import { matchBalancedTags } from "../../office-xml-balance.js";
import type { LayoutShape } from "../docx-layout-types.js";
import type { DocxShapeBlock } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";
import { autoFitHeight, type TextboxContent } from "./textbox.js";

/** A member's box as fractions of its group. */
interface Member {
  shape: DocxShapeBlock;
  left: number;
  top: number;
  width: number;
  height: number;
}

type Grouped = {
  members?: Member[];
  /** The part of a grown group's height that its members were placed against. */
  contentShare?: number;
};

function point(xfrm: string, tag: string, x: string, y: string): [number, number] {
  const header = matchTagBlocks(xfrm, tag)[0]?.header ?? "";
  return [Number(getXmlAttr(header, x)) || 0, Number(getXmlAttr(header, y)) || 0];
}

type Box = Omit<Member, "shape">;

/** The offset, size and child coordinate space of a group, or nothing if it states none. */
function childSpace(group: string) {
  const xfrm = matchTagBlocks(matchTagBlocks(group, "wpg:grpSpPr")[0]?.body ?? "", "a:xfrm")[0];
  const body = xfrm?.body ?? "";
  const [x, y] = point(body, "a:chOff", "x", "y");
  const [cx, cy] = point(body, "a:chExt", "cx", "cy");
  const off = point(body, "a:off", "x", "y");
  const ext = point(body, "a:ext", "cx", "cy");
  return cx && cy ? { x, y, cx, cy, off, ext } : undefined;
}

/** A box stated in a group's child coordinates, as fractions of that group. */
function within(xfrm: string, space: { x: number; y: number; cx: number; cy: number }): Box {
  const [x, y] = point(xfrm, "a:off", "x", "y");
  const [cx, cy] = point(xfrm, "a:ext", "cx", "cy");
  return {
    left: (x - space.x) / space.cx,
    top: (y - space.y) / space.cy,
    width: cx / space.cx,
    height: cy / space.cy,
  };
}

/**
 * The members of a `wpg:wgp` with their places inside the group (#2475). An inner group maps
 * its own coordinates into the box it takes in the outer one.
 */
export function groupMembers(
  group: string,
  readShape: (wsp: string) => DocxShapeBlock | null,
): Member[] {
  const space = childSpace(group);
  if (!space) return [];
  return matchBalancedTags(group, ["wps:wsp", "wpg:grpSp"]).flatMap((child) => {
    if (child.tag === "wps:wsp") {
      const shape = readShape(child.full);
      const own = matchTagBlocks(child.body, "a:xfrm")[0]?.body ?? "";
      return shape ? [{ shape, ...within(own, space) }] : [];
    }
    const inner = childSpace(child.body);
    if (!inner) return [];
    const box = within(
      `<a:off x="${inner.off[0]}" y="${inner.off[1]}"/><a:ext cx="${inner.ext[0]}" cy="${inner.ext[1]}"/>`,
      space,
    );
    return groupMembers(child.body, readShape).map((member) => ({
      shape: member.shape,
      left: box.left + member.left * box.width,
      top: box.top + member.top * box.height,
      width: member.width * box.width,
      height: member.height * box.height,
    }));
  });
}

/** A group block whose height may grow below its members. */
export type GroupBlock = Grouped & { widthPt: number; heightPt: number; ownHeightPt?: number };

/**
 * An auto-fit box that grows past its group makes the group take that much more room. The
 * other members keep their size (#2594).
 */
export function fitGroup(group: GroupBlock): void {
  const height = group.ownHeightPt ?? group.heightPt;
  let needed = height;
  for (const member of group.members ?? []) {
    const { textbox } = member.shape as DocxShapeBlock & { textbox?: TextboxContent };
    if (!textbox?.autoFit) continue;
    const fitted = autoFitHeight(textbox, member.width * group.widthPt);
    needed = Math.max(needed, member.top * height + fitted);
  }
  if (needed <= height) return;
  group.ownHeightPt = height;
  group.heightPt = needed;
  group.contentShare = height / needed;
}

/** A laid-out group becomes its members, each with its own box. */
export function expandGroup(shape: LayoutShape): LayoutShape[] {
  const { members, contentShare = 1, ...box } = shape as LayoutShape & Grouped;
  if (!members) return [shape];
  const height = box.height * contentShare;
  return members.map((member) => ({
    ...member.shape,
    ...(box.behind ? { behind: true } : {}),
    x: box.x + member.left * box.width,
    y: box.y + member.top * height,
    width: member.width * box.width,
    height: member.height * height,
  }));
}
