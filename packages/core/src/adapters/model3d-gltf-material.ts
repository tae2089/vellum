import { documentWarnings } from "../document-warnings.js";
import type { RgbColor } from "./model3d-adapter.js";

/** Warning emitted when a glTF asset uses material properties unsupported by the software renderer (#1697). */
export const GLTF_UNSUPPORTED_MATERIAL_WARNING =
  "Some glTF material properties (such as textures or shading maps) are unsupported and were ignored.";

export interface GltfPbrMetallicRoughness {
  baseColorFactor?: number[];
  baseColorTexture?: unknown;
  metallicFactor?: number;
  roughnessFactor?: number;
  metallicRoughnessTexture?: unknown;
}

export interface GltfMaterial {
  pbrMetallicRoughness?: GltfPbrMetallicRoughness;
  normalTexture?: unknown;
  occlusionTexture?: unknown;
  emissiveTexture?: unknown;
  emissiveFactor?: number[];
  alphaMode?: string;
  alphaCutoff?: number;
  doubleSided?: boolean;
  extensions?: Record<string, unknown>;
}

/** Converts a linear glTF color channel in `[0, 1]` to an sRGB byte in `[0, 255]`. */
export function linearToSrgbByte(value: number): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1));
  const srgb = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, srgb)) * 255);
}

function hasUnsupportedMaterialFeatures(mat: GltfMaterial): boolean {
  const pbr = mat.pbrMetallicRoughness;
  if (pbr?.baseColorTexture !== undefined || pbr?.metallicRoughnessTexture !== undefined) {
    return true;
  }
  if (
    mat.normalTexture !== undefined ||
    mat.occlusionTexture !== undefined ||
    mat.emissiveTexture !== undefined
  ) {
    return true;
  }
  if (mat.emissiveFactor?.some((c) => Number.isFinite(c) && c > 0)) return true;
  if (mat.alphaMode === "BLEND" || mat.alphaMode === "MASK") return true;
  const alpha = pbr?.baseColorFactor?.[3];
  if (alpha !== undefined && Number.isFinite(alpha) && alpha < 1) return true;
  return Boolean(mat.extensions && Object.keys(mat.extensions).length > 0);
}

/**
 * Resolves a glTF primitive's `baseColorFactor` to an sRGB byte tuple and records
 * a warning if the material uses unsupported textures or shading features (#1697).
 */
export function resolvePrimitiveMaterialColor(
  materialIndex: number | undefined,
  materials: readonly GltfMaterial[] | undefined,
  warnings: Set<string>,
): RgbColor | undefined {
  if (materialIndex === undefined) return undefined;
  const mat = materials?.[materialIndex];
  if (!mat || typeof mat !== "object") {
    warnings.add(documentWarnings.gltfGeometry);
    return undefined;
  }
  if (hasUnsupportedMaterialFeatures(mat)) {
    warnings.add(GLTF_UNSUPPORTED_MATERIAL_WARNING);
  }
  const factor = mat.pbrMetallicRoughness?.baseColorFactor;
  if (!Array.isArray(factor) || factor.length < 3) return undefined;
  const r = factor[0];
  const g = factor[1];
  const b = factor[2];
  if (r === undefined || g === undefined || b === undefined) return undefined;
  return [linearToSrgbByte(r), linearToSrgbByte(g), linearToSrgbByte(b)];
}
