import { afterEach, describe, expect, it } from "vitest";
import { TinifyClient } from "../src/client";
import { TinifyError } from "../src/errors";
import {
  BASE_URL,
  JSON_HEADERS,
  RATE_LIMIT_HEADERS,
  TEST_API_KEY,
  UUID_PATTERN,
  errorBody,
  formFields,
  headersOf,
  imageResultBody,
  makeClient,
  mockContext,
  spyFetch,
  type CapturedCall,
} from "./helpers/mock";

describe("TinifyClient construction", () => {
  const previousKey = process.env.TINIFY_API_KEY;

  afterEach(() => {
    if (previousKey === undefined) delete process.env.TINIFY_API_KEY;
    else process.env.TINIFY_API_KEY = previousKey;
  });

  it("throws a clear error when no API key is available", () => {
    delete process.env.TINIFY_API_KEY;
    expect(() => new TinifyClient()).toThrowError(TinifyError);
    expect(() => new TinifyClient()).toThrowError(/TINIFY_API_KEY/);
  });

  it("falls back to the TINIFY_API_KEY env var", () => {
    process.env.TINIFY_API_KEY = "tnf_test_env";
    expect(() => new TinifyClient()).not.toThrow();
  });
});

describe("compress", () => {
  it("sends Bearer auth, a UUID Idempotency-Key, and multipart fields", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool.intercept({ path: "/api/v1/images/compress", method: "POST" }).reply(
      200,
      imageResultBody({ target_size_achieved: true }),
      {
        headers: { ...JSON_HEADERS, ...RATE_LIMIT_HEADERS, "x-request-id": "req_success_1" },
      },
    );

    const client = makeClient(spyFetch(fetch, calls));
    const result = await client.compress(new Uint8Array([1, 2, 3]), {
      quality_mode: "best_quality",
      target_size_bytes: 5000,
    });

    expect(calls).toHaveLength(1);
    const headers = headersOf(calls[0]!);
    expect(headers["authorization"]).toBe(`Bearer ${TEST_API_KEY}`);
    const idempotencyKey = headers["idempotency-key"]!;
    expect(idempotencyKey).toMatch(UUID_PATTERN);
    expect(idempotencyKey.length).toBeGreaterThanOrEqual(8);
    expect(idempotencyKey.length).toBeLessThanOrEqual(160);

    const form = calls[0]!.init.body as FormData;
    expect(formFields(form)).toEqual({
      quality_mode: "best_quality",
      target_size_bytes: "5000",
    });
    const file = form.get("file");
    expect(file).toBeInstanceOf(Blob);
    expect((file as File).size).toBe(3);

    expect(result.data.result_bytes).toBe(400);
    expect(result.data.optimized).toBe(true);
    expect(result.data.target_size_achieved).toBe(true);
    expect(result.requestId).toBe("req_success_1");
    expect(result.rateLimit).toEqual({ limit: 500, remaining: 499, reset: 1753363200 });
  });

  it("honors an explicit idempotencyKey override", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({ path: "/api/v1/images/compress", method: "POST" })
      .reply(200, imageResultBody(), { headers: JSON_HEADERS });

    await makeClient(spyFetch(fetch, calls)).compress(new Uint8Array([1]), {
      idempotencyKey: "my-key-1234",
    });
    expect(headersOf(calls[0]!)["idempotency-key"]).toBe("my-key-1234");
  });

  it("rejects idempotency keys shorter than 8 characters", async () => {
    const { fetch } = mockContext();
    await expect(
      makeClient(fetch).compress(new Uint8Array([1]), { idempotencyKey: "short" }),
    ).rejects.toThrowError(/8-160 characters/);
  });
});

describe("convert (beta)", () => {
  it("posts the target format to /api/v1/images/convert", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({ path: "/api/v1/images/convert", method: "POST" })
      .reply(200, imageResultBody({ operation: "convert", result_format: "webp" }), {
        headers: JSON_HEADERS,
      });

    const result = await makeClient(spyFetch(fetch, calls)).convert(new Uint8Array([9]), {
      format: "webp",
      quality_mode: "balanced",
    });
    expect(formFields(calls[0]!.init.body)).toEqual({
      format: "webp",
      quality_mode: "balanced",
    });
    expect(result.data.result_format).toBe("webp");
  });
});

describe("resize and crop", () => {
  it("passes resize fields through and omits unset ones", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({ path: "/api/v1/images/resize", method: "POST" })
      .reply(200, imageResultBody({ operation: "resize", optimized: null }), {
        headers: JSON_HEADERS,
      });

    await makeClient(spyFetch(fetch, calls)).resize(new Uint8Array([1]), {
      width: 800,
      keep_aspect_ratio: false,
    });
    expect(formFields(calls[0]!.init.body)).toEqual({
      width: "800",
      keep_aspect_ratio: "false",
    });
  });

  it("passes crop coordinates through", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({ path: "/api/v1/images/crop", method: "POST" })
      .reply(200, imageResultBody({ operation: "crop", optimized: null }), {
        headers: JSON_HEADERS,
      });

    await makeClient(spyFetch(fetch, calls)).crop(new Uint8Array([1]), {
      x: 0,
      y: 10,
      width: 5,
      height: 6,
    });
    expect(formFields(calls[0]!.init.body)).toEqual({
      x: "0",
      y: "10",
      width: "5",
      height: "6",
    });
  });
});

describe("usage", () => {
  it("GETs /api/v1/usage without an Idempotency-Key and parses the shape", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    const usage = {
      plan: "developer",
      period_start: "2026-07-01T00:00:00Z",
      period_end: "2026-08-01T00:00:00Z",
      included: 10000,
      reserved: 3,
      used: 120,
      remaining: 9877,
    };
    pool.intercept({ path: "/api/v1/usage", method: "GET" }).reply(200, JSON.stringify(usage), {
      headers: { ...JSON_HEADERS, "x-request-id": "req_usage_1" },
    });

    const result = await makeClient(spyFetch(fetch, calls)).usage();
    expect(result.data).toEqual(usage);
    expect(result.requestId).toBe("req_usage_1");
    const headers = headersOf(calls[0]!);
    expect(headers["idempotency-key"]).toBeUndefined();
    expect(headers["authorization"]).toBe(`Bearer ${TEST_API_KEY}`);
  });
});

describe("download", () => {
  it("fetches the download URL without an Authorization header", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool.intercept({ path: "/api/download/abc.png", method: "GET" }).reply(
      200,
      Buffer.from([137, 80, 78, 71]),
      { headers: { "content-type": "image/png" } },
    );

    const blob = await makeClient(spyFetch(fetch, calls)).download(
      `${BASE_URL}/api/download/abc.png`,
    );
    expect(blob.size).toBe(4);
    expect(headersOf(calls[0]!)["authorization"]).toBeUndefined();
  });

  it("accepts a result envelope and throws a TinifyApiError on failure", async () => {
    const { pool, fetch } = mockContext();
    pool
      .intercept({ path: "/api/download/gone.png", method: "GET" })
      .reply(404, errorBody("not_found", "Expired."), { headers: JSON_HEADERS });

    const data = JSON.parse(
      imageResultBody({ download_url: `${BASE_URL}/api/download/gone.png` }),
    ).data;
    const envelope = { data, requestId: "req_x", rateLimit: null };
    await expect(makeClient(fetch).download(envelope)).rejects.toMatchObject({
      name: "TinifyApiError",
      status: 404,
    });
  });
});
