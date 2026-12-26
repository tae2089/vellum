import { VellumError } from "../errors.js";

/** Keep the existing error code for hosts that handle failed document opens. */
export function incompleteDicomPixels(message = "DICOM pixel data is missing or truncated.") {
  return new VellumError("DOCUMENT_OPEN_FAILED", message, {
    details: { reason: "DICOM_PIXELS_INCOMPLETE" },
  });
}
