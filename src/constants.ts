/** Default API origin. Override with `baseUrl` or the `TINIFY_BASE_URL` env var. */
export const DEFAULT_BASE_URL = "https://api.tinify.dev";

/** Environment variable read when `apiKey` is not passed explicitly. */
export const ENV_API_KEY = "TINIFY_API_KEY";

/** Environment variable read when `baseUrl` is not passed explicitly. */
export const ENV_BASE_URL = "TINIFY_BASE_URL";

/** Retries performed after the initial attempt for 429/503/network failures. */
export const DEFAULT_MAX_RETRIES = 3;

/** Per-attempt request timeout in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 60_000;

/** Initial retry backoff in milliseconds (exponential, full jitter). */
export const BACKOFF_BASE_MS = 500;

/** Retry backoff ceiling in milliseconds. */
export const BACKOFF_CAP_MS = 8_000;

/**
 * Upper bound on an honored `Retry-After` wait. A hostile or misconfigured
 * server could send `Retry-After: 86400` (or a far-future date); without a cap
 * the client would sleep for hours per retry. Clamp it so retries stay bounded.
 */
export const MAX_RETRY_AFTER_MS = 30_000;

/** Maximum accepted image size in bytes (40 MiB), matching the server limit. */
export const MAX_FILE_BYTES = 41_943_040;

/** Maximum number of files per batch. */
export const MAX_BATCH_FILES = 200;

/** Default concurrency for presigned batch uploads. */
export const DEFAULT_UPLOAD_CONCURRENCY = 4;

/** Batch polling defaults: 1s start, x1.5 growth, 10s cap, 10 min budget. */
export const DEFAULT_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_POLL_GROWTH = 1.5;
export const DEFAULT_MAX_POLL_INTERVAL_MS = 10_000;
export const DEFAULT_WAIT_TIMEOUT_MS = 600_000;

/** Batch statuses that will never change again. */
export const BATCH_TERMINAL_STATUSES = [
  "succeeded",
  "partially_succeeded",
  "failed",
  "canceled",
  "expired",
] as const;

/** Idempotency-Key constraints enforced by the API. */
export const IDEMPOTENCY_KEY_MIN_LENGTH = 8;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 160;
