import { VellumError } from "../errors.js";
import { fetchDicomWebBounded, unwrapMultipartBody } from "./dicomweb-transport.js";

export interface DicomWebClientOptions {
  baseUrl: string;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  /** Explicitly allow non-localhost `http://` endpoints (default: `false`, #906). */
  allowInsecureHttp?: boolean;
  /** Max response size in bytes (default: `100 MiB`, #906, #1298). */
  maxResponseBytes?: number;
  /** Optional request timeout in milliseconds, enforced through full body read (#906, #1298). */
  timeoutMs?: number;
  /** Optional AbortSignal for cancelling requests, enforced through full body read (#906, #1298). */
  signal?: AbortSignal;
}

/** Detailed QIDO-RS study summary including patient name (`0010,0010`). */
export interface DicomWebStudySummary {
  studyUid: string;
  patientName: string;
  studyDate: string;
  modality: string;
}

/**
 * Study list item excluding `patientName` (`0010,0010`) for study-selection UIs (#1198).
 *
 * **Scope limitation:** Excluding `patientName` only narrows the SDK return value and
 * serialized output. It does NOT modify server QIDO-RS responses, stop `0010,0010` from
 * traversing the network, or guarantee full anonymization/de-identification.
 */
export interface DicomWebStudyListItem {
  studyUid: string;
  studyDate: string;
  modality: string;
}

/** Options controlling fields returned by {@link DicomWebClient.searchStudies} (#1198). */
export interface DicomWebSearchStudiesOptions {
  /**
   * When `false`, omits `patientName` from each returned study item.
   * Defaults to `true` to preserve existing detailed query behavior.
   *
   * **Scope limitation (#1198):** This narrows SDK return scope only; it does NOT alter
   * server responses or guarantee full anonymization.
   */
  includePatientName?: boolean;
}

export interface DicomWebSeriesSummary {
  seriesUid: string;
  modality: string;
  description: string;
}

function readTagString(obj: Record<string, unknown>, tag: string): string {
  const entry = obj[tag];
  if (!entry || typeof entry !== "object") return "";
  const valArr = (entry as Record<string, unknown>)["Value"];
  const first = Array.isArray(valArr) ? valArr[0] : undefined;
  if (typeof first === "string") return first;
  if (first && typeof first === "object") {
    const alpha = (first as Record<string, unknown>)["Alphabetic"];
    if (alpha !== undefined) return String(alpha);
  }
  return "";
}

function toStudyListItem(item: Record<string, unknown>): DicomWebStudyListItem {
  return {
    studyUid: readTagString(item, "0020000D"),
    studyDate: readTagString(item, "00080020"),
    modality: readTagString(item, "00080061") || readTagString(item, "00080060"),
  };
}

function toStudySummary(item: Record<string, unknown>): DicomWebStudySummary {
  return {
    studyUid: readTagString(item, "0020000D"),
    patientName: readTagString(item, "00100010"),
    studyDate: readTagString(item, "00080020"),
    modality: readTagString(item, "00080061") || readTagString(item, "00080060"),
  };
}

/**
 * Lightweight QIDO-RS / WADO-RS DICOMweb client enforcing HTTPS, incremental body size cap,
 * timeout, and cancellation until the entire response body is consumed (#769, #906, #1198, #1298).
 */
export class DicomWebClient {
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;
  private readonly fetchImpl: typeof fetch;
  private readonly maxResponseBytes: number;
  private readonly timeoutMs?: number;
  private readonly signal?: AbortSignal;

  constructor(options: DicomWebClientOptions) {
    const trimmed = options.baseUrl.replace(/\/+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new VellumError("FETCH_FAILED", "Invalid DICOMweb baseUrl.");
    }
    const isLocal =
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "::1";
    const isHttp = parsed.protocol === "http:";
    const isHttps = parsed.protocol === "https:";
    if (!isHttps && !(isHttp && (isLocal || options.allowInsecureHttp))) {
      throw new VellumError("FETCH_FAILED", "DICOMweb baseUrl must use HTTPS.");
    }
    this.baseUrl = trimmed;
    this.headers = { ...(options.headers ?? {}) };
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.maxResponseBytes = options.maxResponseBytes ?? 100 * 1024 * 1024;
    if (options.timeoutMs !== undefined) this.timeoutMs = options.timeoutMs;
    if (options.signal) this.signal = options.signal;
  }

  private guardedFetch(url: string, accept: string, label: string) {
    return fetchDicomWebBounded({
      url,
      accept,
      label,
      headers: this.headers,
      fetchImpl: this.fetchImpl,
      maxResponseBytes: this.maxResponseBytes,
      ...(this.timeoutMs !== undefined ? { timeoutMs: this.timeoutMs } : {}),
      ...(this.signal ? { signal: this.signal } : {}),
    });
  }

  /**
   * Queries QIDO-RS studies. Returns {@link DicomWebStudySummary} items by default.
   * Pass `{ includePatientName: false }` to omit `patientName` from returned items.
   *
   * **Privacy / scope note (#1198):** Setting `includePatientName: false` only narrows the
   * SDK return value; it does NOT modify server responses or guarantee full anonymization.
   */
  async searchStudies(params?: Record<string, string>): Promise<DicomWebStudySummary[]>;
  async searchStudies(
    params: Record<string, string>,
    options: { includePatientName: false },
  ): Promise<DicomWebStudyListItem[]>;
  async searchStudies(
    params: Record<string, string>,
    options: { includePatientName?: true },
  ): Promise<DicomWebStudySummary[]>;
  async searchStudies(
    params: Record<string, string>,
    options?: DicomWebSearchStudiesOptions,
  ): Promise<DicomWebStudySummary[] | DicomWebStudyListItem[]>;
  async searchStudies(
    params: Record<string, string> = {},
    options?: DicomWebSearchStudiesOptions,
  ): Promise<DicomWebStudySummary[] | DicomWebStudyListItem[]> {
    const query = new URLSearchParams(params).toString();
    const url = `${this.baseUrl}/studies${query ? `?${query}` : ""}`;
    const { bytes } = await this.guardedFetch(
      url,
      "application/dicom+json",
      "QIDO-RS searchStudies",
    );
    const list = JSON.parse(new TextDecoder("utf-8").decode(bytes)) as Array<
      Record<string, unknown>
    >;
    return options?.includePatientName === false
      ? list.map(toStudyListItem)
      : list.map(toStudySummary);
  }

  /**
   * Queries QIDO-RS studies and returns {@link DicomWebStudyListItem} entries whose type
   * and serialized JSON omit `patientName`, preserving selection fields (`studyUid`,
   * `studyDate`, `modality`).
   *
   * **Privacy / scope note (#1198):** This narrows the SDK return scope only; it does NOT
   * modify remote server responses or guarantee full anonymization/de-identification.
   */
  async searchStudyList(params: Record<string, string> = {}): Promise<DicomWebStudyListItem[]> {
    return this.searchStudies(params, { includePatientName: false });
  }

  async searchSeries(studyUid: string): Promise<DicomWebSeriesSummary[]> {
    const url = `${this.baseUrl}/studies/${encodeURIComponent(studyUid)}/series`;
    const { bytes } = await this.guardedFetch(
      url,
      "application/dicom+json",
      "QIDO-RS searchSeries",
    );
    const list = JSON.parse(new TextDecoder("utf-8").decode(bytes)) as Array<
      Record<string, unknown>
    >;
    return list.map((item) => ({
      seriesUid: readTagString(item, "0020000E"),
      modality: readTagString(item, "00080060"),
      description: readTagString(item, "0008103E"),
    }));
  }

  async retrieveInstance(studyUid: string, seriesUid: string, sopUid: string): Promise<Uint8Array> {
    const url = `${this.baseUrl}/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}/instances/${encodeURIComponent(sopUid)}`;
    const { bytes, headers } = await this.guardedFetch(
      url,
      'multipart/related; type="application/dicom", application/dicom',
      "WADO-RS retrieveInstance",
    );
    const ct = headers.get("content-type") ?? "";
    return ct.toLowerCase().includes("multipart/related") ? unwrapMultipartBody(bytes, ct) : bytes;
  }

  async retrieveRenderedFrame(
    studyUid: string,
    seriesUid: string,
    sopUid: string,
    frameNumber = 1,
  ): Promise<Uint8Array> {
    const url = `${this.baseUrl}/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}/instances/${encodeURIComponent(sopUid)}/frames/${frameNumber}/rendered`;
    const { bytes } = await this.guardedFetch(
      url,
      "image/jpeg, image/png",
      "WADO-RS retrieveRenderedFrame",
    );
    return bytes;
  }
}
