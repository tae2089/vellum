import { describe, expect, it, vi } from "vitest";
import { makeTriangleGltf } from "../../../tests/fixtures/model3d-gltf-json-fixture.js";
import { Model3dDocumentAdapter } from "../src/adapters/model3d-adapter.js";
import { MAX_3D_BYTES } from "../src/adapters/model3d-transform.js";
import {
  createBlobRandomAccessSource,
  RANDOM_ACCESS_HEADER_BYTES,
} from "../src/random-access-source.js";

describe("JSON glTF random access (#4126)", () => {
  it.each([
    ["triangle.GLTF", "application/octet-stream"],
    ["triangle", "model/gltf+json"],
    ["triangle", "Model/gltf+JSON; charset=UTF-8"],
  ])(
    "renders the same geometry in buffered and random-access %s (%s)",
    async (fileName, mimeType) => {
      const bytes = new TextEncoder().encode(makeTriangleGltf(RANDOM_ACCESS_HEADER_BYTES));
      const headerBytes = bytes.subarray(0, RANDOM_ACCESS_HEADER_BYTES);
      const randomAccess = createBlobRandomAccessSource(new Blob([bytes]), headerBytes);
      const readAll = vi.spyOn(randomAccess, "readAll");
      const buffered = new Model3dDocumentAdapter({ preferWorker: false });
      const streamed = new Model3dDocumentAdapter({ preferWorker: false });

      expect(streamed.canHandle(mimeType, fileName)).toBe(true);
      await buffered.load({ bytes, fileName, mimeType }, {});
      const info = await streamed.load(
        { bytes: headerBytes, fileName, mimeType, randomAccess },
        {},
      );
      expect(readAll).toHaveBeenCalledOnce();
      expect(readAll).toHaveBeenCalledWith({ maxBytes: MAX_3D_BYTES });
      expect(info).toMatchObject({ pageCount: 1, mimeType });
      expect(streamed.getMesh()).toEqual(buffered.getMesh());
      expect(streamed.getMesh()).toMatchObject({
        vertices: [
          [0, 0, 0],
          [3, 0, 0],
          [0, 2, 0],
        ],
        faces: [[0, 1, 2]],
      });
    },
  );

  it("reports the JSON materialization budget before reading an oversized file", async () => {
    const headerBytes = new TextEncoder().encode(makeTriangleGltf());
    const randomAccess = {
      kind: "range" as const,
      size: MAX_3D_BYTES + 1,
      headerBytes,
      readSlice: vi.fn<() => Promise<Uint8Array>>(),
      readAll: vi.fn<() => Promise<Uint8Array>>(),
    };
    const adapter = new Model3dDocumentAdapter();

    await expect(
      adapter.load(
        {
          bytes: headerBytes,
          fileName: "large.gltf",
          mimeType: "model/gltf+json",
          randomAccess,
        },
        {},
      ),
    ).rejects.toMatchObject({
      code: "STREAMING_MEMORY_LIMIT_EXCEEDED",
      message: expect.stringMatching(/glTF JSON.*budget/),
      details: { sizeBytes: randomAccess.size, maxDocumentBytes: MAX_3D_BYTES },
    });
    expect(randomAccess.readAll).not.toHaveBeenCalled();
    expect(randomAccess.readSlice).not.toHaveBeenCalled();
  });
});
