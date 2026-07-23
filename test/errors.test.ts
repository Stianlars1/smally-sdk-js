import { describe, expect, it } from "vitest";
import {
  TinifyApiError,
  TinifyError,
  TinifyNetworkError,
  TinifyTimeoutError,
} from "../src/errors";
import { JSON_HEADERS, errorBody, makeClient, mockContext } from "./helpers/mock";

describe("error envelope parsing", () => {
  it("parses code, message, details, request_id, and status", async () => {
    const { pool, fetch } = mockContext();
    pool.intercept({ path: "/api/v1/batches/abc/commit", method: "POST" }).reply(
      422,
      errorBody(
        "uploads_incomplete",
        "One or more uploaded objects are missing or do not match the manifest.",
        { client_ids: ["a", "b"] },
        "req_commit_9",
      ),
      { headers: JSON_HEADERS },
    );

    const error = await makeClient(fetch)
      .commitBatch("abc")
      .then(
        () => {
          throw new Error("expected rejection");
        },
        (thrown: unknown) => thrown as TinifyApiError,
      );

    expect(error).toBeInstanceOf(TinifyApiError);
    expect(error).toBeInstanceOf(TinifyError);
    expect(error.name).toBe("TinifyApiError");
    expect(error.status).toBe(422);
    expect(error.code).toBe("uploads_incomplete");
    expect(error.requestId).toBe("req_commit_9");
    expect(error.details).toEqual({ client_ids: ["a", "b"] });
    expect(error.message).toContain("uploads_incomplete");
    expect(error.message).toContain("req_commit_9");
    expect(error.retryAfter).toBeUndefined();
  });

  it("falls back to the X-Request-Id header and a generic code for non-JSON bodies", async () => {
    const { pool, fetch } = mockContext();
    pool
      .intercept({ path: "/api/v1/usage", method: "GET" })
      .reply(500, "<html>Bad gateway</html>", {
        headers: { "content-type": "text/html", "x-request-id": "req_edge_1" },
      });

    await expect(makeClient(fetch).usage()).rejects.toMatchObject({
      name: "TinifyApiError",
      status: 500,
      code: "unknown_error",
      requestId: "req_edge_1",
    });
  });

  it("keeps unknown error codes as plain strings (open union)", async () => {
    const { pool, fetch } = mockContext();
    pool
      .intercept({ path: "/api/v1/usage", method: "GET" })
      .reply(403, errorBody("brand_new_code", "From a newer server."), {
        headers: JSON_HEADERS,
      });

    await expect(makeClient(fetch).usage()).rejects.toMatchObject({
      code: "brand_new_code",
      status: 403,
    });
  });

  it("exposes distinguishable error classes", () => {
    const api = new TinifyApiError({
      status: 401,
      code: "invalid_api_key",
      message: "The API key is invalid or revoked.",
      requestId: "req_1",
    });
    const network = new TinifyNetworkError("boom");
    const timeout = new TinifyTimeoutError("too slow", 1000);

    expect(api).toBeInstanceOf(TinifyError);
    expect(network).toBeInstanceOf(TinifyError);
    expect(timeout).toBeInstanceOf(TinifyError);
    expect(network).not.toBeInstanceOf(TinifyApiError);
    expect(timeout.timeoutMs).toBe(1000);
    expect(api.details).toEqual({});
  });
});
