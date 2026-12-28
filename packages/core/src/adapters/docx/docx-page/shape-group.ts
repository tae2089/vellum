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
  /** Points it is taller, to go on holding a grown box it was behind (#3551). */
  growPt?: number;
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
  const { flipH, flipV } = groupTransform(group);
  const members = matchBalancedTags(group, ["wps:wsp", "wpg:grpSp", "pic:pic"]).flatMap((child) => {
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
    const placed = groupMembers(child.body, readShape, readPicture).map((member) => ({
      shape: member.shape,
      left: box.left + member.left * box.width,
      top: box.top + member.top * box.height,
      width: member.width * box.width,
      height: member.height * box.height,
    }));
    const rot = groupTransform(child.body).rot;
    return rot ? placed.map((member) => turnedWithin(member, box, space, rot)) : placed;
  });
  return flipH || flipV ? members.map((member) => mirrored(member, flipH, flipV)) : members;
}

/** `rot` and the flips of a group's own `a:xfrm`. */
function groupTransform(group: string) {
  const props = matchTagBlocks(group, "wpg:grpSpPr")[0]?.body ?? "";
  return parseTransformMeta(props);
}

type Turns = { rot?: number; flipH?: boolean; flipV?: boolean };

/** The shape or picture with its own turn and flips changed by a group around it. */
function changed(shape: Member["shape"], change: (own: Turns) => Turns): Member["shape"] {
  if (shape.kind === "shape") return { ...shape, ...change(shape) };
  return { ...shape, pictureStyle: { ...shape.pictureStyle, ...change(shape.pictureStyle ?? {}) } };
}

/** `w:flipH`/`flipV` of a group mirrors where its members stand and how they look (#3547). */
function mirrored(member: Member, flipH = false, flipV = false): Member {
  const shape = changed(member.shape, (own) => ({
    // A mirrored turn goes the other way round.
    rot: flipH !== flipV ? -(own.rot ?? 0) || undefined : own.rot,
    flipH: Boolean(own.flipH) !== flipH,
    flipV: Boolean(own.flipV) !== flipV,
  }));
  const left = flipH ? 1 - member.left - member.width : member.left;
  const top = flipV ? 1 - member.top - member.height : member.top;
  return { ...member, shape, left, top };
}

/** A member of a turned inner group moves round that group's middle and turns with it (#3547). */
function turnedWithin(
  member: Member,
  box: Box,
  space: { cx: number; cy: number },
  degrees: number,
): Member {
  const radians = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  // In the group's own units, which are the same both ways.
  const dx = (member.left + member.width / 2 - box.left - box.width / 2) * space.cx;
  const dy = (member.top + member.height / 2 - box.top - box.height / 2) * space.cy;
  return {
    ...member,
    shape: changed(member.shape, (own) => ({ rot: (own.rot ?? 0) + degrees })),
    left: box.left + box.width / 2 + (dx * cos - dy * sin) / space.cx - member.width / 2,
    top: box.top + box.height / 2 + (dx * sin + dy * cos) / space.cy - member.height / 2,
  };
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
  needed = Math.max(needed, growBackgrounds(group.members ?? [], above, height));
  if (needed <= height) return;
  group.ownHeightPt = height;
  group.heightPt = needed;
  group.contentShare = height / needed;
}

/**
 * A shape that held a box before it grew grows with it. Gives the foot of the lowest one.
 */
function growBackgrounds(
  members: Member[],
  grown: Array<Member & { grow: number }>,
  height: number,
): number {
  let foot = 0;
  for (const member of members) {
    const grow = Math.max(0, ...grown.filter((box) => holds(member, box)).map((box) => box.grow));
    if (!grow) {
      delete member.growPt;
      continue;
    }
    member.growPt = grow;
    foot = Math.max(foot, (member.top + member.height) * height + (member.shiftPt ?? 0) + grow);
  }
  return foot;
}

/** Whether `back` surrounds `box`, and is not that box. */
function holds(back: Member, box: Member & { grow: number }): boolean {
  const slack = 1e-6;
  return (
    back.shape !== box.shape &&
    back.left <= box.left + slack &&
    back.top <= box.top + slack &&
    back.left + back.width >= box.left + box.width - slack &&
    back.top + back.height >= box.top + box.height - slack
  );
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
  return groupTransform(group).rot;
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
  return members.map((item) => {
    const { shape: member, left, top, width, height: share, shiftPt = 0, growPt = 0 } = item;
    const place: LayoutShape = {
      ...(member.kind === "shape" ? member : { kind: "shape", shapeType: "picture" }),
      ...(box.behind ? { behind: true } : {}),
      x: box.x + left * box.width,
      y: box.y + top * height + shiftPt,
      width: width * box.width,
      height: share * height + growPt,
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
