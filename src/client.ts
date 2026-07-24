import { isTerminalBatchStatus, uploadBatchFiles } from "./batches";
import {
  DEFAULT_BASE_URL,
  DEFAULT_MAX_POLL_INTERVAL_MS,
  DEFAULT_MAX_RETRIES,
  DEFAULT_POLL_GROWTH,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_WAIT_TIMEOUT_MS,
  ENV_API_KEY,
  ENV_BASE_URL,
} from "./constants";
import { TinifyError, TinifyTimeoutError } from "./errors";
import { asTimeoutError, fetchWithTimeout, HttpClient, sleep, throwApiError } from "./http";
import { normalizeInput, type TinifyInput } from "./inputs";
import type {
  Batch,
  BatchUploadSession,
  CommitBatchResult,
  CompressOptions,
  ConvertOptions,
  CreateBatchParams,
  CropOptions,
  FetchFunction,
  ImageResultData,
  RequestOptions,
  ResizeOptions,
  TinifyClientOptions,
  TinifyResponse,
  UploadBatchFilesOptions,
  Usage,
  WaitForBatchOptions,
} from "./types";

interface ImageEnvelope {
  data: ImageResultData;
  request_id?: string;
}

/**
 * Client for the Tinify.dev image API (https://tinify.dev/developers).
 *
 * Zero runtime dependencies; uses the platform `fetch`, `FormData`, and
 * `Blob`. Works in Node.js >= 20. Browser use is limited to trusted origins:
 * the API rejects untrusted browser origins, so call it server-side.
 */
export class TinifyClient {
  private readonly http: HttpClient;

  constructor(options: TinifyClientOptions = {}) {
    const env =
      typeof process !== "undefined" && process.env !== undefined ? process.env : {};
    const apiKey = options.apiKey ?? env[ENV_API_KEY];
    if (apiKey === undefined || apiKey === "") {
      throw new TinifyError(
        `Missing API key. Pass { apiKey } or set ${ENV_API_KEY}. ` +
          "Keys are created at https://tinify.dev/developers.",
      );
    }
    const baseUrl = (options.baseUrl ?? env[ENV_BASE_URL] ?? DEFAULT_BASE_URL).replace(
      /\/+$/,
      "",
    );
    const fetchImpl: FetchFunction =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.http = new HttpClient({
      apiKey,
      baseUrl,
      maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      fetchImpl,
    });
  }

  // -------------------------------------------------------------------------
  // Synchronous image operations
  // -------------------------------------------------------------------------

  /** Compresses an image. Never returns more bytes than the input. */
  compress(
    input: TinifyInput,
    options: CompressOptions & RequestOptions = {},
  ): Promise<TinifyResponse<ImageResultData>> {
    return this.imageOperation(
      "compress",
      input,
      {
        quality_mode: options.quality_mode,
        target_size_bytes: options.target_size_bytes,
      },
      options,
    );
  }

  /** Resizes an image by width/height/scale. */
  resize(
    input: TinifyInput,
    options: ResizeOptions & RequestOptions = {},
  ): Promise<TinifyResponse<ImageResultData>> {
    return this.imageOperation(
      "resize",
      input,
      {
        width: options.width,
        height: options.height,
        scale: options.scale,
        keep_aspect_ratio: options.keep_aspect_ratio,
        optimize: options.optimize,
      },
      options,
    );
  }

  /** Crops an image to the given rectangle. */
  crop(
    input: TinifyInput,
    options: CropOptions & RequestOptions,
  ): Promise<TinifyResponse<ImageResultData>> {
    return this.imageOperation(
      "crop",
      input,
      {
        x: options.x,
        y: options.y,
        width: options.width,
        height: options.height,
      },
      options,
    );
  }

  /**
   * Converts an image to another format (AVIF, WebP, JPEG, or PNG).
   *
   * @beta The `/api/v1/images/convert` endpoint is rolling out server-side
   * and may not be available on every account yet.
   */
  convert(
    input: TinifyInput,
    options: ConvertOptions & RequestOptions,
  ): Promise<TinifyResponse<ImageResultData>> {
    return this.imageOperation(
      "convert",
      input,
      {
        format: options.format,
        quality_mode: options.quality_mode,
      },
      options,
    );
  }

  /** Returns the account's current billing-period usage. */
  async usage(options: Pick<RequestOptions, "signal"> = {}): Promise<TinifyResponse<Usage>> {
    const { body, requestId, rateLimit } = await this.http.requestJson<Usage>({
      method: "GET",
      path: "/api/v1/usage",
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    return { data: body, requestId, rateLimit };
  }

  /**
   * Downloads a result as a `Blob`. Accepts a result object, a response
   * envelope, or a download URL. Download URLs are unauthenticated and
   * expire two hours after the operation.
   */
  async download(
    resultOrUrl: string | ImageResultData | TinifyResponse<ImageResultData>,
    options: Pick<RequestOptions, "signal"> = {},
  ): Promise<Blob> {
    const raw =
      typeof resultOrUrl === "string"
        ? resultOrUrl
        : "download_url" in resultOrUrl
          ? resultOrUrl.download_url
          : resultOrUrl.data.download_url;
    const url = new URL(raw, `${this.http.baseUrl}/`).toString();
    // Deliberately no Authorization header: result URLs are self-contained
    // and presigned URLs reject requests carrying extra auth. Routed through
    // fetchWithTimeout so a stalled result URL can't hang forever (the bug the
    // raw fetchImpl used to have - this is the most-used post-compress call).
    const response = await fetchWithTimeout(
      this.http.fetchImpl,
      url,
      { method: "GET" },
      this.http.timeoutMs,
      options.signal,
    );
    if (!response.ok) await throwApiError(response);
    try {
      return await response.blob();
    } catch (error) {
      throw asTimeoutError(error, this.http.timeoutMs);
    }
  }

  // -------------------------------------------------------------------------
  // Batches
  // -------------------------------------------------------------------------

  /**
   * Creates a durable batch. Returns one presigned upload slot per file;
   * upload the bytes, then {@link commitBatch}. Requires a paid plan.
   */
  async createBatch(
    params: CreateBatchParams,
    options: RequestOptions = {},
  ): Promise<TinifyResponse<BatchUploadSession>> {
    const { body, requestId, rateLimit } = await this.http.requestJson<BatchUploadSession>({
      method: "POST",
      path: "/api/v1/batches",
      contentType: "application/json",
      body: () => JSON.stringify(params),
      idempotencyKey: options.idempotencyKey ?? "auto",
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    return { data: body, requestId, rateLimit };
  }

  /**
   * Uploads file bytes to the presigned URLs of an upload session, keyed by
   * `client_id`. Runs up to `concurrency` (default 4) PUTs in parallel.
   */
  uploadBatchFiles(
    session: BatchUploadSession,
    files: Record<string, TinifyInput>,
    options: UploadBatchFilesOptions = {},
  ): Promise<void> {
    return uploadBatchFiles(this.http.fetchImpl, session, files, options, this.http.timeoutMs);
  }

  /** Commits an uploaded batch for processing. */
  async commitBatch(
    batchId: string,
    options: RequestOptions = {},
  ): Promise<TinifyResponse<CommitBatchResult>> {
    const { body, requestId, rateLimit } = await this.http.requestJson<CommitBatchResult>({
      method: "POST",
      path: `/api/v1/batches/${encodeURIComponent(batchId)}/commit`,
      idempotencyKey: options.idempotencyKey ?? "auto",
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    return { data: body, requestId, rateLimit };
  }

  /** Fetches a batch with per-file state. */
  async getBatch(
    batchId: string,
    options: Pick<RequestOptions, "signal"> = {},
  ): Promise<TinifyResponse<Batch>> {
    const { body, requestId, rateLimit } = await this.http.requestJson<Batch>({
      method: "GET",
      path: `/api/v1/batches/${encodeURIComponent(batchId)}`,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    return { data: body, requestId, rateLimit };
  }

  /** Cancels a batch. Idempotent: canceling a terminal batch is a no-op. */
  async cancelBatch(
    batchId: string,
    options: Pick<RequestOptions, "signal"> = {},
  ): Promise<void> {
    await this.http.request({
      method: "DELETE",
      path: `/api/v1/batches/${encodeURIComponent(batchId)}`,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
  }

  /**
   * Polls {@link getBatch} until the batch reaches a terminal status
   * (`succeeded`, `partially_succeeded`, `failed`, `canceled`, `expired`).
   * Polls start at 1s and grow x1.5 up to 10s; gives up after `timeoutMs`
   * (default 10 minutes) with a {@link TinifyTimeoutError}.
   */
  async waitForBatch(
    batchId: string,
    options: WaitForBatchOptions = {},
  ): Promise<TinifyResponse<Batch>> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    const maxInterval = options.maxPollIntervalMs ?? DEFAULT_MAX_POLL_INTERVAL_MS;
    let interval = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const startedAt = Date.now();
    for (;;) {
      const result = await this.getBatch(batchId, options);
      if (isTerminalBatchStatus(result.data.status)) return result;
      const elapsed = Date.now() - startedAt;
      if (elapsed + interval > timeoutMs) {
        throw new TinifyTimeoutError(
          `Batch ${batchId} did not reach a terminal status within ${timeoutMs} ms ` +
            `(last status: ${result.data.status}).`,
          timeoutMs,
        );
      }
      await sleep(interval, options.signal);
      interval = Math.min(interval * DEFAULT_POLL_GROWTH, maxInterval);
    }
  }

  /**
   * Downloads the ZIP archive of a completed batch's successful results.
   * The batch must be in `succeeded`, `partially_succeeded`, or `failed`
   * state and contain at least one successful file.
   */
  async downloadBatchArchive(
    batchId: string,
    options: Pick<RequestOptions, "signal"> = {},
  ): Promise<Blob> {
    const result = await this.http.request({
      method: "GET",
      path: `/api/v1/batches/${encodeURIComponent(batchId)}/archive`,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    try {
      return await result.response.blob();
    } catch (error) {
      throw asTimeoutError(error, this.http.timeoutMs);
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async imageOperation(
    operation: "compress" | "resize" | "crop" | "convert",
    input: TinifyInput,
    fields: Record<string, string | number | boolean | undefined>,
    options: RequestOptions,
  ): Promise<TinifyResponse<ImageResultData>> {
    const { blob, filename } = await normalizeInput(input, options.filename);
    const makeForm = (): FormData => {
      const form = new FormData();
      form.append("file", blob, filename);
      for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined) form.append(key, String(value));
      }
      return form;
    };
    const { body, requestId, rateLimit } = await this.http.requestJson<ImageEnvelope>({
      method: "POST",
      path: `/api/v1/images/${operation}`,
      body: makeForm,
      idempotencyKey: options.idempotencyKey ?? "auto",
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    return { data: body.data, requestId, rateLimit };
  }
}
