import type { LayoutShape } from "../docx-layout-types.js";
import type { DocxShapeBlock } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

/** A member's box as fractions of its group. */
interface Member {
  shape: DocxShapeBlock;
  left: number;
  top: number;
  width: number;
  height: number;
}

type Grouped = { members?: Member[] };

function point(xfrm: string, tag: string, x: string, y: string): [number, number] {
  const header = matchTagBlocks(xfrm, tag)[0]?.header ?? "";
  return [Number(getXmlAttr(header, x)) || 0, Number(getXmlAttr(header, y)) || 0];
}

/** The members of a `wpg:wgp` with their places inside the group (#2475). */
export function groupMembers(
  group: string,
  readShape: (wsp: string) => DocxShapeBlock | null,
): Member[] {
  const xfrm = matchTagBlocks(matchTagBlocks(group, "wpg:grpSpPr")[0]?.body ?? "", "a:xfrm")[0];
  const [offX, offY] = point(xfrm?.body ?? "", "a:chOff", "x", "y");
  const [extX, extY] = point(xfrm?.body ?? "", "a:chExt", "cx", "cy");
  if (!extX || !extY) return [];
  return matchTagBlocks(group, "wps:wsp").flatMap((wsp) => {
    const shape = readShape(wsp.full);
    const own = matchTagBlocks(wsp.body, "a:xfrm")[0]?.body ?? "";
    const [x, y] = point(own, "a:off", "x", "y");
    const [cx, cy] = point(own, "a:ext", "cx", "cy");
    if (!shape) return [];
    return [
      {
        shape,
        left: (x - offX) / extX,
        top: (y - offY) / extY,
        width: cx / extX,
        height: cy / extY,
      },
    ];
  });
}

/** A laid-out group becomes its members, each with its own box. */
export function expandGroup(shape: LayoutShape): LayoutShape[] {
  const { members, ...box } = shape as LayoutShape & Grouped;
  if (!members) return [shape];
  return members.map((member) => ({
    ...member.shape,
    ...(box.behind ? { behind: true } : {}),
    x: box.x + member.left * box.width,
    y: box.y + member.top * box.height,
    width: member.width * box.width,
    height: member.height * box.height,
  }));
}
