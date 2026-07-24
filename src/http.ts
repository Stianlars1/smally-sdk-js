import {
  BACKOFF_BASE_MS,
  BACKOFF_CAP_MS,
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MIN_LENGTH,
  MAX_RETRY_AFTER_MS,
} from "./constants";
import { TinifyApiError, TinifyError, TinifyNetworkError, TinifyTimeoutError } from "./errors";
import type { FetchFunction, RateLimitInfo } from "./types";

export interface HttpClientConfig {
  apiKey: string;
  baseUrl: string;
  maxRetries: number;
  timeoutMs: number;
  fetchImpl: FetchFunction;
}

export type RequestBody = string | FormData | Blob | Uint8Array;

export interface HttpRequestOptions {
  method: "GET" | "POST" | "DELETE";
  path: string;
  /** Rebuilt per attempt so multipart bodies survive retries. */
  body?: () => RequestBody;
  contentType?: string;
  /**
   * When set, the header is sent. `"auto"` generates a UUID once per logical
   * call and reuses it across every retry.
   */
  idempotencyKey?: string | "auto";
  signal?: AbortSignal;
}

export interface HttpResult {
  response: Response;
  requestIdHeader: string | null;
  rateLimit: RateLimitInfo | null;
}

const RETRYABLE_STATUSES = new Set([429, 503]);

export function generateIdempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}

export function validateIdempotencyKey(key: string): void {
  if (key.length < IDEMPOTENCY_KEY_MIN_LENGTH || key.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw new TinifyError(
      `Idempotency keys must be ${IDEMPOTENCY_KEY_MIN_LENGTH}-${IDEMPOTENCY_KEY_MAX_LENGTH} characters (got ${key.length}).`,
    );
  }
}

/** Parses Retry-After (delta-seconds or HTTP-date) into milliseconds. */
export function parseRetryAfterMs(header: string | null): number | undefined {
  if (header === null || header.trim() === "") return undefined;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - Date.now());
}

/** Exponential backoff with full jitter: random(0, min(cap, base * 2^attempt)). */
export function backoffMs(attempt: number): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
  return Math.random() * ceiling;
}

export function rateLimitFromHeaders(headers: Headers): RateLimitInfo | null {
  const limit = headers.get("x-ratelimit-limit");
  const remaining = headers.get("x-ratelimit-remaining");
  const reset = headers.get("x-ratelimit-reset");
  if (limit === null || remaining === null || reset === null) return null;
  return { limit: Number(limit), remaining: Number(remaining), reset: Number(reset) };
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort(): void {
      clearTimeout(timer);
      reject(abortReason(signal!));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new TinifyError("The operation was aborted.");
}

/** Builds and throws a TinifyApiError from a non-2xx response. */
export async function throwApiError(response: Response): Promise<never> {
  const text = await response.text().catch(() => "");
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  const envelope = (body ?? {}) as {
    error?: { code?: string; message?: string; details?: Record<string, unknown> };
    request_id?: string;
  };
  const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
  throw new TinifyApiError({
    status: response.status,
    code: envelope.error?.code ?? "unknown_error",
    message: envelope.error?.message ?? `Unexpected HTTP ${response.status} response.`,
    requestId:
      envelope.request_id ?? response.headers.get("x-request-id") ?? "unavailable",
    details: envelope.error?.details ?? {},
    ...(retryAfterMs !== undefined ? { retryAfter: retryAfterMs / 1000 } : {}),
  });
}

/**
 * Combines the caller's abort signal with a fresh per-request timeout signal.
 * `AbortSignal.timeout` uses an unref'd timer (it never keeps the event loop
 * alive, so it won't delay a CLI exit) and its abort reason is a DOMException
 * named "TimeoutError" - which we map to {@link TinifyTimeoutError}. Unlike a
 * timer cleared when the response headers arrive, this signal stays armed while
 * the body streams, so slow-body reads (.json()/.blob()) are bounded too.
 */
function withTimeoutSignal(
  timeoutMs: number,
  signal?: AbortSignal,
): { signal: AbortSignal; timeout: AbortSignal } {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (signal === undefined) return { signal: timeout, timeout };
  const anyOf = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (typeof anyOf === "function") return { signal: anyOf([signal, timeout]), timeout };
  // Fallback for runtimes without AbortSignal.any (Node < 20.3).
  const controller = new AbortController();
  const abortFrom = (src: AbortSignal): void => controller.abort(src.reason);
  if (signal.aborted) controller.abort(signal.reason);
  else if (timeout.aborted) controller.abort(timeout.reason);
  else {
    signal.addEventListener("abort", () => abortFrom(signal), { once: true });
    timeout.addEventListener("abort", () => abortFrom(timeout), { once: true });
  }
  return { signal: controller.signal, timeout };
}

/**
 * Maps an `AbortSignal.timeout` abort (DOMException "TimeoutError") thrown while
 * reading a response body into our typed {@link TinifyTimeoutError}. A plain
 * "AbortError" (a caller-initiated abort) is left untouched.
 */
export function asTimeoutError(error: unknown, timeoutMs: number): unknown {
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: string }).name === "TimeoutError"
  ) {
    return new TinifyTimeoutError(`Request timed out after ${timeoutMs} ms.`, timeoutMs);
  }
  return error;
}

/**
 * `fetch` bounded by a total (connect + headers + body) timeout, plus the
 * caller's optional abort signal. The returned Response's body is still covered
 * by the timeout, so consume it promptly; a body-phase timeout surfaces as a
 * "TimeoutError" that callers map with {@link asTimeoutError}.
 */
export async function fetchWithTimeout(
  fetchImpl: FetchFunction,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  userSignal?: AbortSignal,
): Promise<Response> {
  const { signal, timeout } = withTimeoutSignal(timeoutMs, userSignal);
  try {
    return await fetchImpl(url, { ...init, signal });
  } catch (error) {
    if (timeout.aborted) {
      throw new TinifyTimeoutError(`Request timed out after ${timeoutMs} ms.`, timeoutMs);
    }
    throw error;
  }
}

export class HttpClient {
  private readonly config: HttpClientConfig;

  constructor(config: HttpClientConfig) {
    this.config = config;
  }

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  get fetchImpl(): FetchFunction {
    return this.config.fetchImpl;
  }

  /**
   * Performs a request with retry semantics:
   * - retries 429/503 (honoring Retry-After) and network failures,
   * - never retries any other 4xx/5xx,
   * - reuses one Idempotency-Key across every attempt of the call.
   */
  async request(options: HttpRequestOptions): Promise<HttpResult> {
    const url = new URL(options.path, `${this.config.baseUrl}/`).toString();
    let idempotencyKey: string | undefined;
    if (options.idempotencyKey === "auto") {
      idempotencyKey = generateIdempotencyKey();
    } else if (options.idempotencyKey !== undefined) {
      validateIdempotencyKey(options.idempotencyKey);
      idempotencyKey = options.idempotencyKey;
    }

    let attempt = 0;
    // One extra loop iteration per allowed retry.
    for (;;) {
      options.signal?.throwIfAborted();
      const headers: Record<string, string> = {
        authorization: `Bearer ${this.config.apiKey}`,
        accept: "application/json",
        "user-agent": "@tinify-dev/client/0.1.1",
      };
      if (idempotencyKey !== undefined) headers["idempotency-key"] = idempotencyKey;
      if (options.contentType !== undefined) headers["content-type"] = options.contentType;

      let response: Response;
      try {
        response = await fetchWithTimeout(
          this.config.fetchImpl,
          url,
          {
            method: options.method,
            headers,
            ...(options.body !== undefined ? { body: options.body() } : {}),
          },
          this.config.timeoutMs,
          options.signal,
        );
      } catch (error) {
        if (error instanceof TinifyTimeoutError) throw error;
        if (options.signal?.aborted) throw error;
        if (attempt < this.config.maxRetries) {
          await sleep(backoffMs(attempt), options.signal);
          attempt += 1;
          continue;
        }
        throw new TinifyNetworkError(
          `Request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }

      if (RETRYABLE_STATUSES.has(response.status) && attempt < this.config.maxRetries) {
        const retryAfter = parseRetryAfterMs(response.headers.get("retry-after"));
        // Drain the body so the failed attempt does not leak resources.
        await response.arrayBuffer().catch(() => undefined);
        // Clamp Retry-After so a hostile/broken header can't stall for hours.
        const wait = Math.min(retryAfter ?? backoffMs(attempt), MAX_RETRY_AFTER_MS);
        await sleep(wait, options.signal);
        attempt += 1;
        continue;
      }

      if (!response.ok) await throwApiError(response);

      return {
        response,
        requestIdHeader: response.headers.get("x-request-id"),
        rateLimit: rateLimitFromHeaders(response.headers),
      };
    }
  }

  /** JSON-parsing wrapper around {@link request}. */
  async requestJson<T>(options: HttpRequestOptions): Promise<{
    body: T;
    requestId: string;
    rateLimit: RateLimitInfo | null;
  }> {
    const result = await this.request(options);
    let body: T;
    try {
      if (result.response.status === 204) {
        body = undefined as T;
      } else {
        body = (await result.response.json()) as T;
      }
    } catch (error) {
      // A body-phase timeout (armed AbortSignal.timeout) surfaces as a
      // "TimeoutError" here; map it to our typed error.
      throw asTimeoutError(error, this.config.timeoutMs);
    }
    const bodyRequestId = (body as { request_id?: string } | undefined)?.request_id;
    return {
      body,
      requestId: bodyRequestId ?? result.requestIdHeader ?? "unavailable",
      rateLimit: result.rateLimit,
    };
  }

  /** The configured per-request timeout (ms); used by download/upload paths. */
  get timeoutMs(): number {
    return this.config.timeoutMs;
  }
}
