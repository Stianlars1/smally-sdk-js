import type { BATCH_TERMINAL_STATUSES } from "./constants";

/**
 * Error codes the API is known to return. The union stays open (`string`)
 * because the server may add codes without a client release.
 */
export type KnownTinifyErrorCode =
  // Auth
  | "missing_authorization"
  | "invalid_api_key"
  | "missing_identity"
  | "insufficient_scope"
  | "account_unavailable"
  // Request shape
  | "invalid_request"
  | "invalid_idempotency_key"
  | "idempotency_conflict"
  | "validation_failed"
  // Image operations
  | "file_too_large"
  | "unsupported_media_type"
  | "invalid_quality_mode"
  | "lossless_not_supported"
  | "invalid_resize"
  | "invalid_crop"
  | "invalid_operation"
  // Quota / rate limiting
  | "quota_exhausted"
  | "too_many_upload_sessions"
  | "upload_session_storage_limit"
  // Batches
  | "batch_not_found"
  | "batch_too_large"
  | "batch_plan_required"
  | "batch_not_complete"
  | "batch_has_no_results"
  | "uploads_incomplete"
  | "duplicate_client_id"
  // Conversion / target size (beta server rollout)
  | "invalid_target_format"
  | "same_format_conversion"
  | "invalid_target_size"
  | "target_size_conflict"
  // Server
  | "internal_error";

export type TinifyErrorCode = KnownTinifyErrorCode | (string & {});

export type QualityMode = "balanced" | "best_quality" | "lossless";

/**
 * Output format for {@link TinifyClient.convert}.
 *
 * @beta The `/api/v1/images/convert` endpoint is rolling out server-side and
 * may not be enabled for every account yet.
 */
export type TargetFormat = "avif" | "webp" | "jpeg" | "png";

export type ImageOperation = "compress" | "resize" | "crop" | "convert";

/** Values of the X-RateLimit-* response headers. `reset` is epoch seconds. */
export interface RateLimitInfo {
  limit: number;
  remaining: number;
  reset: number;
}

/** Envelope returned by every client call. */
export interface TinifyResponse<T> {
  data: T;
  /** Server request id (`request_id` body field or `X-Request-Id` header). */
  requestId: string;
  /** Parsed X-RateLimit-* headers, or `null` when the server omitted them. */
  rateLimit: RateLimitInfo | null;
}

/** `data` object of a successful synchronous image operation. */
export interface ImageResultData {
  job_id: string;
  operation?: ImageOperation;
  status: "succeeded";
  /**
   * `true` when the result is smaller than the input, `false` when the API
   * returned the original bytes because it could not shrink them, `null`
   * when the concept does not apply (resize/crop).
   */
  optimized: boolean | null;
  /**
   * Whether the result met the requested byte budget. Present only when
   * compress ran with `target_size_bytes`.
   */
  target_size_achieved?: boolean;
  quality_mode?: string;
  original_format?: string;
  result_format?: string;
  original_bytes: number;
  result_bytes: number;
  /** Positive means the result grew. */
  byte_change_percent?: number;
  width: number | null;
  height: number | null;
  duration_ms?: number;
  /** Expires two hours after the operation completes. */
  download_url: string;
  expires_at: string;
}

/** GET /api/v1/usage response body. */
export interface Usage {
  plan: string;
  period_start: string;
  period_end: string;
  included: number;
  reserved: number;
  used: number;
  remaining: number;
}

export interface CompressOptions {
  quality_mode?: QualityMode;
  /**
   * Ask the encoder to aim for a result at or below this many bytes.
   *
   * @beta Depends on a server rollout; accounts without it receive
   * `validation_failed` or the parameter is ignored.
   */
  target_size_bytes?: number;
}

export interface ResizeOptions {
  width?: number;
  height?: number;
  scale?: number;
  keep_aspect_ratio?: boolean;
  optimize?: boolean;
}

export interface CropOptions {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Options for {@link TinifyClient.convert}.
 *
 * @beta The convert endpoint is rolling out server-side.
 */
export interface ConvertOptions {
  format: TargetFormat;
  quality_mode?: QualityMode;
}

/** Per-call options accepted by every network method. */
export interface RequestOptions {
  /**
   * Override the auto-generated Idempotency-Key (8-160 chars). The same key
   * is reused for every retry of the call.
   */
  idempotencyKey?: string;
  /** Abort the call (including retries and waits). */
  signal?: AbortSignal;
  /** Multipart filename override for buffer/blob inputs. */
  filename?: string;
}

// ---------------------------------------------------------------------------
// Batches
// ---------------------------------------------------------------------------

export type BatchOperation = "compress" | "resize" | "crop" | "convert";

export type BatchStatus =
  | "awaiting_upload"
  | "queued"
  | "processing"
  | "succeeded"
  | "partially_succeeded"
  | "failed"
  | "canceled"
  | "expired";

export type BatchTerminalStatus = (typeof BATCH_TERMINAL_STATUSES)[number];

export type BatchContentType =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "image/avif";

/** One manifest entry sent to POST /api/v1/batches. */
export interface BatchFileManifestEntry {
  /** Your identifier for the file; must be unique within the batch. */
  client_id: string;
  filename: string;
  /** Exact size of the bytes you will PUT (1..41943040). */
  size_bytes: number;
  content_type: BatchContentType;
}

export interface CreateBatchParams {
  operation: BatchOperation;
  /**
   * Operation options, mirroring the synchronous endpoints:
   *
   * - `convert` requires {@link ConvertOptions.format}; files already in the
   *   target format fail per job with `same_format_conversion`.
   * - `compress` accepts `quality_mode` and `target_size_bytes`; the target
   *   size is skipped per job when it is not smaller than that job's input.
   */
  options:
    | CompressOptions
    | ResizeOptions
    | CropOptions
    | ConvertOptions
    | Record<string, unknown>;
  files: BatchFileManifestEntry[];
}

/** Presigned upload slot returned when a batch is created. */
export interface BatchUpload {
  file_id: string;
  client_id: string;
  upload_url: string;
  /** Send these headers verbatim on the PUT. Do NOT add Authorization. */
  headers: Record<string, string>;
}

export interface BatchUploadSession {
  id: string;
  status: "awaiting_upload";
  expires_at: string;
  uploads: BatchUpload[];
}

export interface BatchFileError {
  code: TinifyErrorCode;
}

export interface BatchFile {
  id: string;
  client_id: string;
  filename: string;
  status: string;
  original_bytes: number | null;
  result_bytes: number | null;
  optimized: boolean | null;
  duration_ms: number | null;
  error: BatchFileError | null;
  /** Signed download URL; present only once the batch reached a result state. */
  download_url: string | null;
}

export interface Batch {
  id: string;
  operation: BatchOperation;
  status: BatchStatus;
  expires_at: string;
  files: BatchFile[];
}

/** POST /api/v1/batches/{id}/commit response body. */
export interface CommitBatchResult {
  id: string;
  status: BatchStatus;
}

export interface UploadBatchFilesOptions {
  /** Parallel presigned PUTs. Default 4. */
  concurrency?: number;
  signal?: AbortSignal;
}

export interface WaitForBatchOptions {
  /** First poll delay in milliseconds. Default 1000. */
  pollIntervalMs?: number;
  /** Poll delay ceiling in milliseconds. Default 10000. */
  maxPollIntervalMs?: number;
  /** Total waiting budget in milliseconds. Default 600000 (10 minutes). */
  timeoutMs?: number;
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Client configuration
// ---------------------------------------------------------------------------

export type FetchFunction = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface TinifyClientOptions {
  /** API key (`tnf_live_*` or `tnf_test_*`). Falls back to TINIFY_API_KEY. */
  apiKey?: string;
  /** API origin. Falls back to TINIFY_BASE_URL, then https://api.tinify.dev. */
  baseUrl?: string;
  /** Retries after the initial attempt for 429/503/network failures. Default 3. */
  maxRetries?: number;
  /** Per-attempt timeout in milliseconds. Default 60000. */
  timeoutMs?: number;
  /** Injectable fetch implementation (used for testing and custom agents). */
  fetch?: FetchFunction;
}
