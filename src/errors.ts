import type { TinifyErrorCode } from "./types";

/** Base class for every error thrown by this SDK. */
export class TinifyError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "TinifyError";
  }
}

export interface TinifyApiErrorInit {
  status: number;
  code: TinifyErrorCode;
  message: string;
  requestId: string;
  details?: Record<string, unknown>;
  /** Seconds to wait before retrying, parsed from Retry-After when present. */
  retryAfter?: number;
}

/**
 * A structured error envelope returned by the API:
 * `{ error: { code, message, details }, request_id }`.
 */
export class TinifyApiError extends TinifyError {
  readonly status: number;
  readonly code: TinifyErrorCode;
  readonly requestId: string;
  readonly details: Record<string, unknown>;
  readonly retryAfter?: number;

  constructor(init: TinifyApiErrorInit) {
    super(`${init.code} (HTTP ${init.status}): ${init.message} [request_id: ${init.requestId}]`);
    this.name = "TinifyApiError";
    this.status = init.status;
    this.code = init.code;
    this.requestId = init.requestId;
    this.details = init.details ?? {};
    if (init.retryAfter !== undefined) this.retryAfter = init.retryAfter;
  }
}

/** The request never produced an HTTP response (DNS, TLS, socket resets...). */
export class TinifyNetworkError extends TinifyError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "TinifyNetworkError";
  }
}

/** A per-attempt timeout or a `waitForBatch` budget was exceeded. */
export class TinifyTimeoutError extends TinifyError {
  readonly timeoutMs: number;

  constructor(message: string, timeoutMs: number) {
    super(message);
    this.name = "TinifyTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}
