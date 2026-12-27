import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  DicomWebClient,
  type DicomWebStudyListItem,
  type DicomWebStudySummary,
} from "../src/adapters/dicomweb-client.js";
import { VellumError } from "../src/errors.js";

function makeStudyJson(entries: Array<{ uid: string; name?: string; date: string; mod: string }>) {
  return JSON.stringify(
    entries.map((entry) => ({
      "0020000D": { ["Value"]: [entry.uid] },
      ...(entry.name !== undefined
        ? { "00100010": { ["Value"]: [{ ["Alphabetic"]: entry.name }] } }
        : {}),
      "00080020": { ["Value"]: [entry.date] },
      "00080061": { ["Value"]: [entry.mod] },
    })),
  );
}

describe("Phase 105-1 (#1198): DICOMweb patient-name-free study list", () => {
  it("preserves default searchStudies and omits patientName in searchStudyList / includePatientName:false", async () => {
    const body = makeStudyJson([
      { uid: "1.2.840.10008.1", name: "SYNTH^ALPHA", date: "20260101", mod: "CT" },
      { uid: "1.2.840.10008.2", name: "SYNTH^BETA", date: "20260102", mod: "MR" },
    ]);
    const fetchImpl: typeof fetch = async () =>
      new Response(body, { headers: { "content-type": "application/dicom+json" } });
    const client = new DicomWebClient({
      baseUrl: "https://pacs.example.com/dicom-web",
      fetchImpl,
    });

    const full = await client.searchStudies({ ["Modality"]: "CT" });
    expectTypeOf(full).toEqualTypeOf<DicomWebStudySummary[]>();
    expect(full).toEqual([
      {
        studyUid: "1.2.840.10008.1",
        patientName: "SYNTH^ALPHA",
        studyDate: "20260101",
        modality: "CT",
      },
      {
        studyUid: "1.2.840.10008.2",
        patientName: "SYNTH^BETA",
        studyDate: "20260102",
        modality: "MR",
      },
    ]);

    const viaHelper = await client.searchStudyList({ ["Modality"]: "CT" });
    expectTypeOf(viaHelper).toEqualTypeOf<DicomWebStudyListItem[]>();
    expect(viaHelper).toEqual([
      { studyUid: "1.2.840.10008.1", studyDate: "20260101", modality: "CT" },
      { studyUid: "1.2.840.10008.2", studyDate: "20260102", modality: "MR" },
    ]);
    for (const item of viaHelper) {
      expect("patientName" in item).toBe(false);
      expect(Object.keys(item).sort()).toEqual(["modality", "studyDate", "studyUid"]);
    }
    const serialized = JSON.stringify(viaHelper);
    expect(serialized).not.toContain("patientName");
    expect(serialized).not.toContain("SYNTH^ALPHA");
    expect(serialized).not.toContain("SYNTH^BETA");
    expect(serialized).toContain("1.2.840.10008.1");
    expect(serialized).toContain("1.2.840.10008.2");

    const viaOption = await client.searchStudies(
      { ["Modality"]: "CT" },
      { includePatientName: false },
    );
    expectTypeOf(viaOption).toEqualTypeOf<DicomWebStudyListItem[]>();
    expect(viaOption).toEqual(viaHelper);
    expect(JSON.stringify(viaOption)).not.toContain("SYNTH^ALPHA");
  });

  it("keeps studies distinct when patient names are missing or duplicated", async () => {
    const body = makeStudyJson([
      { uid: "1.2.840.100.10", date: "20260301", mod: "CT" },
      { uid: "1.2.840.100.20", name: "SYNTH^SAME", date: "20260302", mod: "MR" },
      { uid: "1.2.840.100.30", name: "SYNTH^SAME", date: "20260303", mod: "DX" },
    ]);
    const requestedUrls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/series")) {
        const uid = url.split("/studies/")[1]?.split("/series")[0] ?? "";
        return new Response(
          JSON.stringify([
            {
              "0020000E": { ["Value"]: [`${decodeURIComponent(uid)}.1`] },
              "00080060": { ["Value"]: ["MR"] },
              "0008103E": { ["Value"]: [`Series for ${decodeURIComponent(uid)}`] },
            },
          ]),
          { headers: { "content-type": "application/dicom+json" } },
        );
      }
      return new Response(body, { headers: { "content-type": "application/dicom+json" } });
    };

    const client = new DicomWebClient({
      baseUrl: "https://pacs.example.com/dicom-web",
      fetchImpl,
    });

    const list = await client.searchStudyList();
    expect(list).toHaveLength(3);
    expect(JSON.stringify(list)).not.toContain("SYNTH^SAME");

    // Select the second duplicate-name study by studyUid and verify the exact series returned.
    const selected = list[2];
    expect(selected?.studyUid).toBe("1.2.840.100.30");
    const series = await client.searchSeries(selected?.studyUid ?? "");
    expect(series[0]?.seriesUid).toBe("1.2.840.100.30.1");
    expect(series[0]?.description).toBe("Series for 1.2.840.100.30");
    expect(requestedUrls[1]).toContain("/studies/1.2.840.100.30/series");

    // Missing-name study remains independently selectable.
    const missingName = list[0];
    expect(missingName?.studyUid).toBe("1.2.840.100.10");
    const series0 = await client.searchSeries(missingName?.studyUid ?? "");
    expect(series0[0]?.seriesUid).toBe("1.2.840.100.10.1");
  });
});

describe("Phase 105-1 (#1298): DICOMweb streaming body timeout, abort, and size cap", () => {
  it("times out during slow response body streaming after headers arrive", async () => {
    let cancelled = false;
    let receivedSignal: AbortSignal | null | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      receivedSignal = init?.signal;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4]));
          // Never close or send next chunk until timeout fires.
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/dicom" },
      });
    };

    const client = new DicomWebClient({
      baseUrl: "https://pacs.example.com/dicom-web",
      headers: { authorization: "Bearer TOP_SECRET_TOKEN" },
      timeoutMs: 40,
      fetchImpl,
    });

    await expect(client.retrieveInstance("1.2", "1.2.1", "1.2.1.1")).rejects.toSatisfy(
      (err: unknown) => {
        if (!(err instanceof VellumError)) return false;
        expect(err.code).toBe("FETCH_FAILED");
        expect(err.message).toMatch(/timed out/i);
        expect(err.message).not.toContain("TOP_SECRET_TOKEN");
        return true;
      },
    );
    expect(receivedSignal?.aborted).toBe(true);
    expect(cancelled).toBe(true);
  });

  it("aborts immediately when oversized response declares Content-Length", async () => {
    let pulls = 0;
    let cancelled = false;
    let receivedSignal: AbortSignal | null | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      receivedSignal = init?.signal;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1;
          controller.enqueue(new Uint8Array(16));
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-length": "50", "content-type": "application/dicom" },
      });
    };

    const client = new DicomWebClient({
      baseUrl: "https://pacs.example.com/dicom-web",
      maxResponseBytes: 10,
      fetchImpl,
    });

    await expect(client.retrieveRenderedFrame("1.2", "1.2.1", "1.2.1.1", 1)).rejects.toThrow(
      /maxResponseBytes/,
    );
    expect(pulls).toBeLessThanOrEqual(1);
    expect(cancelled).toBe(true);
    expect(receivedSignal?.aborted).toBe(true);
  });

  it("aborts mid-stream without Content-Length as soon as cumulative bytes exceed the cap", async () => {
    let pulls = 0;
    let cancelled = false;
    let receivedSignal: AbortSignal | null | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      receivedSignal = init?.signal;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulls += 1;
            if (pulls > 10) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array([pulls, pulls, pulls, pulls]));
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/dicom" },
      });
    };

    const client = new DicomWebClient({
      baseUrl: "https://pacs.example.com/dicom-web",
      maxResponseBytes: 10,
      fetchImpl,
    });

    await expect(client.retrieveInstance("1.2", "1.2.1", "1.2.1.1")).rejects.toThrow(
      /maxResponseBytes/,
    );
    // Chunk 1 = 4B, chunk 2 = 8B, chunk 3 = 12B (> 10B) -> stopped at chunk 3.
    expect(pulls).toBe(3);
    expect(cancelled).toBe(true);
    expect(receivedSignal?.aborted).toBe(true);
  });

  it("enforces the byte cap even when Content-Length under-reports the real body size", async () => {
    let pulls = 0;
    let cancelled = false;
    let receivedSignal: AbortSignal | null | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      receivedSignal = init?.signal;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulls += 1;
            if (pulls > 10) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(6));
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(stream, {
        status: 200,
        headers: { "content-length": "4", "content-type": "application/dicom" },
      });
    };

    const client = new DicomWebClient({
      baseUrl: "https://pacs.example.com/dicom-web",
      maxResponseBytes: 10,
      fetchImpl,
    });

    await expect(client.retrieveInstance("1.2", "1.2.1", "1.2.1.1")).rejects.toThrow(
      /maxResponseBytes/,
    );
    expect(pulls).toBe(2);
    expect(cancelled).toBe(true);
    expect(receivedSignal?.aborted).toBe(true);
  });

  it("aborts mid-body when caller AbortSignal fires after headers arrive without leaking reason", async () => {
    const userCtrl = new AbortController();
    let cancelled = false;
    let receivedSignal: AbortSignal | null | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      receivedSignal = init?.signal;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([9, 8, 7]));
          setTimeout(() => {
            userCtrl.abort(new Error("SENSITIVE_ABORT_REASON"));
          }, 15);
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/dicom" },
      });
    };

    const client = new DicomWebClient({
      baseUrl: "https://pacs.example.com/dicom-web",
      signal: userCtrl.signal,
      fetchImpl,
    });

    await expect(client.searchStudyList()).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof VellumError)) return false;
      expect(err.code).toBe("FETCH_FAILED");
      expect(err.message).toMatch(/aborted/i);
      expect(err.message).not.toContain("SENSITIVE_ABORT_REASON");
      return true;
    });
    expect(receivedSignal?.aborted).toBe(true);
    expect(cancelled).toBe(true);
  });

  it("rejects pre-aborted signal without calling fetchImpl and allows exact maxResponseBytes body", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const fetchSpy = vi.fn<typeof fetch>();
    const abortedClient = new DicomWebClient({
      baseUrl: "https://pacs.example.com/dicom-web",
      signal: preAborted.signal,
      fetchImpl: fetchSpy,
    });
    await expect(abortedClient.searchStudies()).rejects.toThrow(/aborted/i);
    expect(fetchSpy).not.toHaveBeenCalled();

    const exactClient = new DicomWebClient({
      baseUrl: "https://pacs.example.com/dicom-web",
      maxResponseBytes: 8,
      fetchImpl: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2, 3, 4]));
              controller.enqueue(new Uint8Array([5, 6, 7, 8]));
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "application/dicom" } },
        ),
    });
    const out = await exactClient.retrieveInstance("1.2", "1.2.1", "1.2.1.1");
    expect([...out]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
