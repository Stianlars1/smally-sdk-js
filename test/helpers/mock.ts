import { MockAgent, fetch as undiciFetch } from "undici";
import { TinifyClient } from "../../src/client";
import type { FetchFunction, TinifyClientOptions } from "../../src/types";

export const BASE_URL = "https://api.tinify.dev";
export const TEST_API_KEY = "tnf_test_0123456789abcdef";

export interface MockContext {
  agent: MockAgent;
  pool: ReturnType<MockAgent["get"]>;
  fetch: FetchFunction;
}

/** MockAgent-backed fetch. All network access is disabled. */
export function mockContext(): MockContext {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const fetchImpl: FetchFunction = (input, init) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    undiciFetch(input as any, { ...(init as any), dispatcher: agent }) as unknown as Promise<Response>;
  return { agent, pool: agent.get(BASE_URL), fetch: fetchImpl };
}

export function makeClient(
  fetchImpl: FetchFunction,
  overrides: Partial<TinifyClientOptions> = {},
): TinifyClient {
  return new TinifyClient({
    apiKey: TEST_API_KEY,
    baseUrl: BASE_URL,
    fetch: fetchImpl,
    maxRetries: 3,
    ...overrides,
  });
}

export const JSON_HEADERS = { "content-type": "application/json" };

export const RATE_LIMIT_HEADERS = {
  "x-ratelimit-limit": "500",
  "x-ratelimit-remaining": "499",
  "x-ratelimit-reset": "1753363200",
};

export function imageResultBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    data: {
      job_id: "11111111-1111-4111-8111-111111111111",
      operation: "compress",
      status: "succeeded",
      optimized: true,
      quality_mode: "balanced",
      original_format: "png",
      result_format: "png",
      original_bytes: 1000,
      result_bytes: 400,
      byte_change_percent: -60,
      width: 32,
      height: 32,
      duration_ms: 12,
      download_url: `${BASE_URL}/api/download/abc.png`,
      expires_at: "2026-07-24T12:00:00Z",
      ...overrides,
    },
    request_id: "req_success_1",
  });
}

export function errorBody(
  code: string,
  message = "Something went wrong.",
  details: Record<string, unknown> = {},
  requestId = "req_error_1",
): string {
  return JSON.stringify({ error: { code, message, details }, request_id: requestId });
}

export type HeaderRecord = Record<string, string>;

export interface CapturedCall {
  url: string;
  init: RequestInit;
}

/**
 * Normalized (lowercase-keyed) headers of a captured call — exactly what the
 * SDK handed to fetch for that attempt.
 */
export function headersOf(call: CapturedCall): HeaderRecord {
  const raw = call.init.headers;
  const record: HeaderRecord = {};
  if (raw === undefined || raw === null) return record;
  if (raw instanceof Headers) {
    raw.forEach((value, key) => {
      record[key.toLowerCase()] = value;
    });
    return record;
  }
  if (Array.isArray(raw)) {
    for (const [key, value] of raw) record[String(key).toLowerCase()] = String(value);
    return record;
  }
  for (const [key, value] of Object.entries(raw)) {
    record[key.toLowerCase()] = String(value);
  }
  return record;
}

/**
 * Wraps a fetch implementation and records every call's URL and init (the
 * un-serialized FormData/JSON body) for assertions.
 */
export function spyFetch(
  base: FetchFunction,
  calls: CapturedCall[],
): FetchFunction {
  return (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return base(input, init);
  };
}

/** Returns the string fields of a FormData body (ignores blobs). */
export function formFields(body: unknown): Record<string, string> {
  if (!(body instanceof FormData)) {
    throw new Error("Expected a FormData request body.");
  }
  const fields: Record<string, string> = {};
  for (const [key, value] of body.entries()) {
    if (typeof value === "string") fields[key] = value;
  }
  return fields;
}

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
