import { VellumError } from "./errors.js";
import type { FormFieldDraft } from "./form-builder.js";
import { normalizedRectToPdfRect, resolvePageGeometry } from "./form-pdf-geometry.js";
import { encodePdfUnicodeString } from "./pdf-dict-strip.js";

function toPdfNameToken(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_.-]/g, "_");
  return cleaned || "Choice";
}

function isRadioChecked(draft: FormFieldDraft, rawExport: string): boolean {
  if (draft.defaultValue === undefined || draft.defaultValue === "") return false;
  if (draft.defaultValue === rawExport) return true;
  const norm = draft.defaultValue.trim().toLowerCase();
  return norm === "yes" || norm === "true" || norm === "1" || norm === "on";
}

/** Appends a grouped radio button parent field and its distinct-export-value widget kids (#931). */
export function appendRadioGroup(
  groupName: string,
  members: readonly FormFieldDraft[],
  pageObjNums: readonly number[],
  pageSizes: readonly { width: number; height: number }[],
  objMap: ReadonlyMap<number, string>,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
  buildAp: (
    width: number,
    height: number,
    isRadio: boolean,
    alloc: () => number,
    push: (n: number, b: string) => void,
  ) => { onObj: number; offObj: number },
  annotsByPage: Map<number, string[]>,
): string {
  const parentObjNum = allocObjNum();
  const kidRefs: string[] = [];
  let selectedExport = "Off";
  members.forEach((draft, idx) => {
    const pageObjNum = pageObjNums[draft.pageIndex];
    if (pageObjNum === undefined || !objMap.has(pageObjNum)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot locate page ${draft.pageIndex + 1} to add radio button.`,
      );
    }
    const rawExport = draft.exportValue ?? draft.options?.[0] ?? `Option${idx + 1}`;
    const exportName = toPdfNameToken(rawExport);
    const checked = isRadioChecked(draft, rawExport);
    if (checked && selectedExport === "Off") selectedExport = exportName;
    const geom = resolvePageGeometry(
      pageObjNum,
      objMap,
      pageSizes[draft.pageIndex] ?? { width: 612, height: 792 },
    );
    const [x1, y1, x2, y2] = normalizedRectToPdfRect(draft.rect, geom);
    const { onObj, offObj } = buildAp(x2 - x1, y2 - y1, true, allocObjNum, pushObj);
    const state = checked ? `/${exportName}` : "/Off";
    const kidObjNum = allocObjNum();
    pushObj(
      kidObjNum,
      `<< /Type /Annot /Subtype /Widget /Parent ${parentObjNum} 0 R /Rect [${x1} ${y1} ${x2} ${y2}] /P ${pageObjNum} 0 R /F 4 /AS ${state} /AP << /N << /${exportName} ${onObj} 0 R /Off ${offObj} 0 R >> >> >>`,
    );
    const ref = `${kidObjNum} 0 R`;
    kidRefs.push(ref);
    const list = annotsByPage.get(pageObjNum) ?? [];
    list.push(ref);
    annotsByPage.set(pageObjNum, list);
  });
  pushObj(
    parentObjNum,
    `<< /FT /Btn /Ff 49152 /T ${encodePdfUnicodeString(groupName)} /V /${selectedExport} /Kids [${kidRefs.join(" ")}] >>`,
  );
  return `${parentObjNum} 0 R`;
}
