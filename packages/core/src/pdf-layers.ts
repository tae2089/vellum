import { readPdfLayers, resolveOcContext } from "./pdf-layer-reader.js";
import {
  appendIncrementalObjectUpdate,
  rewriteLayerDefaultDict,
  rewriteOcPropertiesDict,
} from "./pdf-layer-writer.js";
import { indexPdfObjects, PdfToolObjects } from "./pdf-tool-objects.js";

export interface PdfLayer {
  id: string;
  name: string;
  visible: boolean;
  objNum: number;
}

export interface PdfLayerWarning {
  code: "PDF_LAYER_LIMIT_EXCEEDED";
  limit: number;
}

export interface PdfLayerState {
  layers: PdfLayer[];
}

export class PdfLayerController {
  private layers: PdfLayer[] = [];

  setLayers(layers: PdfLayer[]): void {
    this.layers = layers.map((l) => ({ ...l }));
  }

  getLayers(): PdfLayer[] {
    return this.layers.map((l) => ({ ...l }));
  }

  toggleLayer(id: string): boolean {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return false;
    layer.visible = !layer.visible;
    return true;
  }

  setLayerVisible(id: string, visible: boolean): boolean {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return false;
    layer.visible = visible;
    return true;
  }

  showAll(): void {
    for (const layer of this.layers) {
      layer.visible = true;
    }
  }

  hideAll(): void {
    for (const layer of this.layers) {
      layer.visible = false;
    }
  }

  getHiddenObjectNumbers(): number[] {
    return this.layers.filter((l) => !l.visible).map((l) => l.objNum);
  }
}

/**
 * Extracts OCG layers from the latest incremental Catalog/OCProperties/D/OCG objects,
 * resolving indirect `/D` (#501) and full escaped/long `/Name` strings (#502, #508).
 */
export function extractPdfLayers(
  bytes: Uint8Array,
  options?: { onWarning?: (warning: PdfLayerWarning) => void },
): PdfLayer[] {
  return readPdfLayers(new PdfToolObjects(bytes), options?.onWarning);
}

/**
 * Updates OCG layer visibility using a valid PDF incremental update so `startxref`
 * and object offsets remain exact (#500) and indirect `/D` is never duplicated (#501).
 */
export function applyPdfLayerVisibility(bytes: Uint8Array, hiddenObjNums: number[]): Uint8Array {
  const objMap = indexPdfObjects(bytes);
  const ctx = resolveOcContext(bytes, objMap);
  if (!ctx) return new Uint8Array(bytes);

  if (ctx.dObjNum !== null) {
    const updatedDDict = rewriteLayerDefaultDict(ctx.dDict, hiddenObjNums, objMap);
    return appendIncrementalObjectUpdate(
      bytes,
      ctx.dObjNum,
      ctx.dObjGen,
      updatedDDict,
      ctx.rootObjNum,
      objMap.get(ctx.rootObjNum)?.generationNumber,
    );
  }

  const updatedOc = rewriteOcPropertiesDict(ctx.ocDict, hiddenObjNums, objMap);
  const updatedBody = `${ctx.ocTargetBody.slice(0, ctx.ocDictRange.start)}${updatedOc}${ctx.ocTargetBody.slice(ctx.ocDictRange.end)}`;
  return appendIncrementalObjectUpdate(
    bytes,
    ctx.ocTargetObjNum,
    ctx.ocTargetGen,
    updatedBody,
    ctx.rootObjNum,
    objMap.get(ctx.rootObjNum)?.generationNumber,
  );
}
