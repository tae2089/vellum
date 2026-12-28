import { matchBalancedTags } from "../../office-xml-balance.js";
import { parseTransformMeta } from "../../pptx/pptx-style-refs.js";
import type { LayoutShape } from "../docx-layout-types.js";
import type { DocxImageBlock, DocxShapeBlock } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";
import { autoFitHeight, type TextboxContent } from "./textbox.js";

/** A member's box as fractions of its group. */
interface Member {
  shape: DocxShapeBlock | DocxImageBlock;
  left: number;
  top: number;
  width: number;
  height: number;
  /** Points it moved down, out of the way of a grown box above it (#3495). */
  shiftPt?: number;
}

type Grouped = {
  members?: Member[];
  /** `rot` of the group's own transform, in degrees (#3431). */
  groupRot?: number;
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
  readPicture: (pic: string) => DocxImageBlock | null = () => null,
): Member[] {
  const space = childSpace(group);
  if (!space) return [];
  return matchBalancedTags(group, ["wps:wsp", "wpg:grpSp", "pic:pic"]).flatMap((child) => {
    if (child.tag !== "wpg:grpSp") {
      const shape = (child.tag === "pic:pic" ? readPicture : readShape)(child.full);
      const own = matchTagBlocks(child.body, "a:xfrm")[0]?.body ?? "";
      return shape ? [{ shape, ...within(own, space) }] : [];
    }
    const inner = childSpace(child.body);
    if (!inner) return [];
    const box = within(
      `<a:off x="${inner.off[0]}" y="${inner.off[1]}"/><a:ext cx="${inner.ext[0]}" cy="${inner.ext[1]}"/>`,
      space,
    );
    return groupMembers(child.body, readShape, readPicture).map((member) => ({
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
  const above: Array<Member & { grow: number }> = [];
  for (const member of [...(group.members ?? [])].sort((a, b) => a.top - b.top)) {
    const { textbox } = member.shape as DocxShapeBlock & { textbox?: TextboxContent };
    const own = member.height * height;
    const fitted = textbox?.autoFit ? autoFitHeight(textbox, member.width * group.widthPt) : 0;
    const shift = pushedBy(above, member);
    if (shift) member.shiftPt = shift;
    else delete member.shiftPt;
    above.push({ ...member, grow: Math.max(0, fitted - own) });
    if (fitted || shift)
      needed = Math.max(needed, member.top * height + shift + Math.max(own, fitted));
  }
  if (needed <= height) return;
  group.ownHeightPt = height;
  group.heightPt = needed;
  group.contentShare = height / needed;
}

/** How far the grown boxes that stood over this one push it down. */
function pushedBy(above: Array<Member & { grow: number }>, member: Member): number {
  let shift = 0;
  for (const other of above) {
    const below = member.top >= other.top + other.height - 1e-6;
    const beside =
      member.left >= other.left + other.width || other.left >= member.left + member.width;
    if (below && !beside) shift = Math.max(shift, (other.shiftPt ?? 0) + other.grow);
  }
  return shift;
}

/** `rot` of the group's transform in degrees, if it turns. */
export function groupRotation(group: string): number | undefined {
  const props = matchTagBlocks(group, "wpg:grpSpPr")[0]?.body ?? "";
  return parseTransformMeta(props).rot;
}

/** The box of a member after the group turned it around its own middle. */
function turnedMember(box: LayoutShape, group: LayoutShape, degrees: number) {
  const radians = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const cx = group.x + group.width / 2;
  const cy = group.y + group.height / 2;
  const dx = box.x + box.width / 2 - cx;
  const dy = box.y + box.height / 2 - cy;
  return {
    x: cx + dx * cos - dy * sin - box.width / 2,
    y: cy + dx * sin + dy * cos - box.height / 2,
  };
}

/**
 * A laid-out group becomes its members, each with its own box. A picture stays in the shape
 * list too, so that it is painted in the order of the group (#3431).
 */
export function expandGroup(shape: LayoutShape): LayoutShape[] {
  const { members, contentShare = 1, groupRot, ...box } = shape as LayoutShape & Grouped;
  if (!members) return [shape];
  const height = box.height * contentShare;
  return members.map(({ shape: member, left, top, width, height: share, shiftPt = 0 }) => {
    const place: LayoutShape = {
      ...(member.kind === "shape" ? member : { kind: "shape", shapeType: "picture" }),
      ...(box.behind ? { behind: true } : {}),
      x: box.x + left * box.width,
      y: box.y + top * height + shiftPt,
      width: width * box.width,
      height: share * height,
    };
    if (groupRot) Object.assign(place, turnedMember(place, box as LayoutShape, groupRot));
    if (member.kind === "shape") {
      if (groupRot) place.rot = (member.rot ?? 0) + groupRot;
      return place;
    }
    const style = member.pictureStyle;
    const { x, y, width: w, height: h } = place;
    place.picture = {
      mediaPath: member.mediaPath,
      pictureStyle: groupRot ? { ...style, rot: (style?.rot ?? 0) + groupRot } : style,
      grouped: true,
      x,
      y,
      width: w,
      height: h,
    };
    return place;
  });
}
