import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TinifyNetworkError } from "../src/errors";
import { backoffMs, parseRetryAfterMs } from "../src/http";
import {
  JSON_HEADERS,
  errorBody,
  headersOf,
  imageResultBody,
  makeClient,
  mockContext,
  spyFetch,
  type CapturedCall,
} from "./helpers/mock";

// Only fake the timers the SDK uses for sleeping; keep setImmediate and
// nextTick real so undici's mock plumbing keeps working.
const FAKED = ["setTimeout", "clearTimeout", "Date"] as const;

describe("retry logic", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: [...FAKED] });
    vi.setSystemTime(new Date("2026-07-24T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("honors Retry-After seconds on 429 and reuses the Idempotency-Key", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({ path: "/api/v1/images/compress", method: "POST" })
      .reply(429, errorBody("quota_exhausted", "Slow down."), {
        headers: { ...JSON_HEADERS, "retry-after": "2" },
      });
    pool
      .intercept({ path: "/api/v1/images/compress", method: "POST" })
      .reply(200, imageResultBody(), { headers: JSON_HEADERS });

    const promise = makeClient(spyFetch(fetch, calls)).compress(new Uint8Array([1]));
    await vi.advanceTimersByTimeAsync(2000);
    const result = await promise;

    expect(result.data.status).toBe("succeeded");
    expect(calls).toHaveLength(2);
    const first = headersOf(calls[0]!)["idempotency-key"];
    expect(first).toBeDefined();
    expect(headersOf(calls[1]!)["idempotency-key"]).toBe(first);
  });

  it("honors an HTTP-date Retry-After", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({ path: "/api/v1/images/compress", method: "POST" })
      .reply(503, errorBody("internal_error", "Maintenance."), {
        headers: { ...JSON_HEADERS, "retry-after": "Fri, 24 Jul 2026 00:00:03 GMT" },
      });
    pool
      .intercept({ path: "/api/v1/images/compress", method: "POST" })
      .reply(200, imageResultBody(), { headers: JSON_HEADERS });

    const promise = makeClient(spyFetch(fetch, calls)).compress(new Uint8Array([1]));
    // Before the Retry-After moment nothing has been retried yet.
    await vi.advanceTimersByTimeAsync(2999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;
    expect(result.data.status).toBe("succeeded");
    expect(calls).toHaveLength(2);
  });

  it("backs off exponentially with full jitter on 503 without Retry-After", async () => {
    vi.spyOn(Math, "random").mockReturnValue(1);
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    for (const _ of [1, 2]) {
      pool
        .intercept({ path: "/api/v1/images/compress", method: "POST" })
        .reply(503, errorBody("internal_error", "Overloaded."), { headers: JSON_HEADERS });
    }
    pool
      .intercept({ path: "/api/v1/images/compress", method: "POST" })
      .reply(200, imageResultBody(), { headers: JSON_HEADERS });

    const promise = makeClient(spyFetch(fetch, calls)).compress(new Uint8Array([1]));
    // random=1 -> waits are exactly 500ms (500 * 2^0) then 1000ms (500 * 2^1).
    await vi.advanceTimersByTimeAsync(500);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await promise;
    expect(result.data.status).toBe("succeeded");
    expect(calls).toHaveLength(3);
  });

  it("retries network failures and keeps the same Idempotency-Key", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({ path: "/api/v1/images/compress", method: "POST" })
      .replyWithError(new Error("socket hang up"));
    pool
      .intercept({ path: "/api/v1/images/compress", method: "POST" })
      .reply(200, imageResultBody(), { headers: JSON_HEADERS });

    const promise = makeClient(spyFetch(fetch, calls)).compress(new Uint8Array([1]));
    await vi.advanceTimersByTimeAsync(250); // random=0.5 -> 250ms first backoff
    const result = await promise;
    expect(result.data.status).toBe("succeeded");
    expect(calls).toHaveLength(2);
    expect(headersOf(calls[1]!)["idempotency-key"]).toBe(
      headersOf(calls[0]!)["idempotency-key"],
    );
  });

  it("throws TinifyNetworkError once retries are exhausted", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.01);
    const { pool, fetch } = mockContext();
    for (const _ of [1, 2]) {
      pool
        .intercept({ path: "/api/v1/usage", method: "GET" })
        .replyWithError(new Error("connection refused"));
    }

    const promise = makeClient(fetch, { maxRetries: 1 }).usage();
    const expectation = expect(promise).rejects.toBeInstanceOf(TinifyNetworkError);
    await vi.advanceTimersByTimeAsync(1000);
    await expectation;
  });

  it("does NOT retry a 422 and surfaces the API error immediately", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({ path: "/api/v1/images/compress", method: "POST" })
      .reply(422, errorBody("invalid_quality_mode", "Unknown quality mode."), {
        headers: JSON_HEADERS,
      });

    await expect(
      makeClient(spyFetch(fetch, calls)).compress(new Uint8Array([1])),
    ).rejects.toMatchObject({
      name: "TinifyApiError",
      status: 422,
      code: "invalid_quality_mode",
    });
    expect(calls).toHaveLength(1);
  });

  it("surfaces the 429 error (with retryAfter) when retries are exhausted", async () => {
    const { pool, fetch } = mockContext();
    pool
      .intercept({ path: "/api/v1/images/compress", method: "POST" })
      .reply(429, errorBody("quota_exhausted", "Quota exhausted."), {
        headers: { ...JSON_HEADERS, "retry-after": "3" },
      });

    const promise = makeClient(fetch, { maxRetries: 0 }).compress(new Uint8Array([1]));
    await expect(promise).rejects.toMatchObject({
      name: "TinifyApiError",
      status: 429,
      code: "quota_exhausted",
      retryAfter: 3,
    });
  });
});

describe("retry primitives", () => {
  it("parses Retry-After delta-seconds into milliseconds", () => {
    expect(parseRetryAfterMs("3")).toBe(3000);
    expect(parseRetryAfterMs("0")).toBe(0);
    expect(parseRetryAfterMs(null)).toBeUndefined();
    expect(parseRetryAfterMs("not-a-date")).toBeUndefined();
  });

  it("caps the exponential backoff at 8s", () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(1);
    expect(backoffMs(0)).toBe(500);
    expect(backoffMs(1)).toBe(1000);
    expect(backoffMs(10)).toBe(8000);
    random.mockRestore();
  });
});
