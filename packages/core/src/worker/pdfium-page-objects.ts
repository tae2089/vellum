import type { PdfiumModule } from "./pdfium-types.js";
export function collectPageObjects(
  pdfium: PdfiumModule,
  collect: (objects: number[]) => void,
): number[] {
  const objects: number[] = [];
  try {
    collect(objects);
    return objects;
  } catch (error) {
    for (const object of objects) pdfium._FPDFPageObj_Destroy?.(object);
    throw error;
  }
}
