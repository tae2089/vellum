/** Stable SDK messages for partial imports. Never interpolate text from the document. */
export const documentWarnings = {
  dicomMetadata: "Some DICOM metadata could not be read.",
  dicomFrameCount: "The number of DICOM frames differs from the declared count.",
  ifcEntity: "An IFC entity could not be read completely. Some model data may be missing.",
  emailDepth: "Some email parts were skipped because the MIME nesting limit was exceeded.",
  emailIncomplete: "Some email parts may be missing because the multipart message is incomplete.",
  tiffTiles: "Some TIFF tiles are missing or incomplete.",
  tiffPages: "Some TIFF pages may be missing because the page list is incomplete.",
  tiffJpeg: "Some TIFF pages use unsupported JPEG compression.",
  tiffCompression: "Some TIFF pages use unsupported compression.",
  gltfGeometry: "Some glTF geometry was skipped because the mesh data is incomplete.",
  gltfImages: "The glTF model references external images that are unavailable.",
} as const;
