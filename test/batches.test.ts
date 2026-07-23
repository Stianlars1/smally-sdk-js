import { afterEach, describe, expect, it, vi } from "vitest";
import { TinifyError, TinifyTimeoutError } from "../src/errors";
import type { Batch, BatchUploadSession, CreateBatchParams } from "../src/types";
import {
  JSON_HEADERS,
  errorBody,
  headersOf,
  makeClient,
  mockContext,
  spyFetch,
  type CapturedCall,
} from "./helpers/mock";

const BATCH_ID = "22222222-2222-4222-8222-222222222222";
const UPLOAD_ORIGIN = "https://uploads.example.com";

const CREATE_PARAMS: CreateBatchParams = {
  operation: "compress",
  options: { quality_mode: "balanced" },
  files: [
    { client_id: "a", filename: "a.png", size_bytes: 3, content_type: "image/png" },
    { client_id: "b", filename: "b.jpg", size_bytes: 3, content_type: "image/jpeg" },
  ],
};

function sessionBody(): BatchUploadSession {
  return {
    id: BATCH_ID,
    status: "awaiting_upload",
    expires_at: "2026-07-24T14:00:00Z",
    uploads: [
      {
        file_id: "f1",
        client_id: "a",
        upload_url: `${UPLOAD_ORIGIN}/input/f1?signature=sig-a`,
        headers: { "content-type": "image/png", "x-amz-meta-tinify": "a" },
      },
      {
        file_id: "f2",
        client_id: "b",
        upload_url: `${UPLOAD_ORIGIN}/input/f2?signature=sig-b`,
        headers: { "content-type": "image/jpeg", "x-amz-meta-tinify": "b" },
      },
    ],
  };
}

function batchBody(status: Batch["status"]): Batch {
  return {
    id: BATCH_ID,
    operation: "compress",
    status,
    expires_at: "2026-07-24T14:00:00Z",
    files: [
      {
        id: "f1",
        client_id: "a",
        filename: "a.png",
        status: status === "succeeded" ? "succeeded" : "processing",
        original_bytes: 1000,
        result_bytes: status === "succeeded" ? 400 : null,
        optimized: status === "succeeded" ? true : null,
        duration_ms: status === "succeeded" ? 20 : null,
        error: null,
        download_url: status === "succeeded" ? `${UPLOAD_ORIGIN}/results/f1?sig=x` : null,
      },
    ],
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createBatch", () => {
  it("POSTs the JSON manifest with Bearer auth and an Idempotency-Key", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({ path: "/api/v1/batches", method: "POST" })
      .reply(201, JSON.stringify(sessionBody()), {
        headers: { ...JSON_HEADERS, "x-request-id": "req_batch_1" },
      });

    const result = await makeClient(spyFetch(fetch, calls)).createBatch(CREATE_PARAMS);

    const headers = headersOf(calls[0]!);
    expect(headers["authorization"]).toMatch(/^Bearer tnf_test_/);
    expect(headers["idempotency-key"]).toBeDefined();
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual(CREATE_PARAMS);
    expect(result.data.status).toBe("awaiting_upload");
    expect(result.data.uploads).toHaveLength(2);
    expect(result.requestId).toBe("req_batch_1");
  });

  it("accepts a convert batch manifest with typed format options", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({ path: "/api/v1/batches", method: "POST" })
      .reply(201, JSON.stringify(sessionBody()), { headers: JSON_HEADERS });

    const params: CreateBatchParams = {
      operation: "convert",
      options: { format: "webp", quality_mode: "balanced" },
      files: [
        { client_id: "a", filename: "a.png", size_bytes: 3, content_type: "image/png" },
      ],
    };
    await makeClient(spyFetch(fetch, calls)).createBatch(params);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual(params);
  });
});

describe("uploadBatchFiles", () => {
  it("PUTs raw bytes with the presigned headers and never sends Authorization", async () => {
    const { agent, fetch } = mockContext();
    const uploadPool = agent.get(UPLOAD_ORIGIN);
    const calls: CapturedCall[] = [];
    for (const id of ["f1", "f2"]) {
      uploadPool
        .intercept({
          path: `/input/${id}`,
          query: { signature: `sig-${id === "f1" ? "a" : "b"}` },
          method: "PUT",
        })
        .reply(200, "");
    }

    await makeClient(spyFetch(fetch, calls)).uploadBatchFiles(sessionBody(), {
      a: new Uint8Array([1, 2, 3]),
      b: new Uint8Array([4, 5, 6]),
    });

    expect(calls).toHaveLength(2);
    for (const headers of calls.map(headersOf)) {
      expect(headers["authorization"]).toBeUndefined();
      expect(headers["idempotency-key"]).toBeUndefined();
      expect(headers["x-amz-meta-tinify"]).toMatch(/^[ab]$/);
      expect(headers["content-type"]).toMatch(/^image\/(png|jpeg)$/);
    }
    // Bodies are the raw blobs, not multipart.
    for (const call of calls) {
      expect(call.init.method).toBe("PUT");
      expect(call.init.body).toBeInstanceOf(Blob);
    }
  });

  it("throws when an upload slot has no matching input", async () => {
    const { fetch } = mockContext();
    await expect(
      makeClient(fetch).uploadBatchFiles(sessionBody(), { a: new Uint8Array([1]) }),
    ).rejects.toThrowError(/client_id\(s\): b/);
  });

  it("surfaces rejected presigned uploads with the client_id", async () => {
    const { agent, fetch } = mockContext();
    const uploadPool = agent.get(UPLOAD_ORIGIN);
    uploadPool
      .intercept({ path: "/input/f1", query: { signature: "sig-a" }, method: "PUT" })
      .reply(403, "SignatureDoesNotMatch");

    const session = sessionBody();
    session.uploads = [session.uploads[0]!];
    await expect(
      makeClient(fetch).uploadBatchFiles(session, { a: new Uint8Array([1]) }),
    ).rejects.toThrowError(/client_id "a".*403/);
  });
});

describe("commit, get, cancel, archive", () => {
  it("commits with an Idempotency-Key and parses the 202 body", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({
        path: `/api/v1/batches/${BATCH_ID}/commit`,
        method: "POST",
      })
      .reply(
        202,
        JSON.stringify({ id: BATCH_ID, status: "queued", request_id: "req_commit_1" }),
        { headers: JSON_HEADERS },
      );

    const result = await makeClient(spyFetch(fetch, calls)).commitBatch(BATCH_ID);
    expect(headersOf(calls[0]!)["idempotency-key"]).toBeDefined();
    expect(result.data.status).toBe("queued");
    expect(result.requestId).toBe("req_commit_1");
  });

  it("parses getBatch per-file state", async () => {
    const { pool, fetch } = mockContext();
    pool
      .intercept({ path: `/api/v1/batches/${BATCH_ID}`, method: "GET" })
      .reply(200, JSON.stringify(batchBody("succeeded")), { headers: JSON_HEADERS });

    const result = await makeClient(fetch).getBatch(BATCH_ID);
    expect(result.data.status).toBe("succeeded");
    expect(result.data.files[0]!.download_url).toContain("/results/f1");
  });

  it("cancels via DELETE and accepts the 204", async () => {
    const { pool, fetch } = mockContext();
    pool.intercept({ path: `/api/v1/batches/${BATCH_ID}`, method: "DELETE" }).reply(204, "");
    await expect(makeClient(fetch).cancelBatch(BATCH_ID)).resolves.toBeUndefined();
  });

  it("maps a 404 to batch_not_found", async () => {
    const { pool, fetch } = mockContext();
    pool
      .intercept({ path: `/api/v1/batches/${BATCH_ID}`, method: "GET" })
      .reply(404, errorBody("batch_not_found", "The batch was not found."), {
        headers: JSON_HEADERS,
      });
    await expect(makeClient(fetch).getBatch(BATCH_ID)).rejects.toMatchObject({
      code: "batch_not_found",
      status: 404,
    });
  });

  it("downloads the archive as a Blob with Bearer auth", async () => {
    const { pool, fetch } = mockContext();
    const calls: CapturedCall[] = [];
    pool
      .intercept({
        path: `/api/v1/batches/${BATCH_ID}/archive`,
        method: "GET",
      })
      .reply(200, Buffer.from("PKzip"), {
        headers: { "content-type": "application/zip" },
      });

    const blob = await makeClient(spyFetch(fetch, calls)).downloadBatchArchive(BATCH_ID);
    expect(blob.size).toBeGreaterThan(0);
    expect(headersOf(calls[0]!)["authorization"]).toMatch(/^Bearer /);
  });

  it("surfaces batch_not_complete on premature archive downloads", async () => {
    const { pool, fetch } = mockContext();
    pool
      .intercept({ path: `/api/v1/batches/${BATCH_ID}/archive`, method: "GET" })
      .reply(409, errorBody("batch_not_complete", "Still processing."), {
        headers: JSON_HEADERS,
      });
    await expect(makeClient(fetch).downloadBatchArchive(BATCH_ID)).rejects.toMatchObject({
      code: "batch_not_complete",
      status: 409,
    });
  });
});

describe("waitForBatch (fake timers)", () => {
  it("polls with growing intervals until the batch is terminal", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const statuses: Batch["status"][] = ["processing", "processing", "succeeded"];
    const pollTimes: number[] = [];
    const start = Date.now();
    let call = 0;
    const fetchStub = async (): Promise<Response> => {
      pollTimes.push(Date.now() - start);
      const status = statuses[Math.min(call, statuses.length - 1)]!;
      call += 1;
      return new Response(JSON.stringify(batchBody(status)), {
        status: 200,
        headers: { "content-type": "application/json", "x-request-id": `req_poll_${call}` },
      });
    };

    const client = makeClient(fetchStub);
    const promise = client.waitForBatch(BATCH_ID);
    await vi.advanceTimersByTimeAsync(1000); // first sleep
    await vi.advanceTimersByTimeAsync(1500); // second sleep (x1.5)
    const result = await promise;

    expect(result.data.status).toBe("succeeded");
    expect(pollTimes).toEqual([0, 1000, 2500]);
  });

  it("caps the poll interval at maxPollIntervalMs", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const pollTimes: number[] = [];
    const start = Date.now();
    let call = 0;
    const fetchStub = async (): Promise<Response> => {
      pollTimes.push(Date.now() - start);
      call += 1;
      const status: Batch["status"] = call >= 5 ? "succeeded" : "processing";
      return new Response(JSON.stringify(batchBody(status)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const promise = makeClient(fetchStub).waitForBatch(BATCH_ID, {
      pollIntervalMs: 1000,
      maxPollIntervalMs: 2000,
    });
    // Intervals: 1000, 1500, 2000 (capped), 2000 (capped)
    for (const step of [1000, 1500, 2000, 2000]) {
      await vi.advanceTimersByTimeAsync(step);
    }
    const result = await promise;
    expect(result.data.status).toBe("succeeded");
    expect(pollTimes).toEqual([0, 1000, 2500, 4500, 6500]);
  });

  it("throws TinifyTimeoutError when the budget is exhausted", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const fetchStub = async (): Promise<Response> =>
      new Response(JSON.stringify(batchBody("processing")), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    const promise = makeClient(fetchStub).waitForBatch(BATCH_ID, { timeoutMs: 5000 });
    const expectation = expect(promise).rejects.toBeInstanceOf(TinifyTimeoutError);
    await vi.advanceTimersByTimeAsync(10000);
    await expectation;
  });
});

describe("batch lifecycle end-to-end", () => {
  it("create -> upload -> commit -> wait -> archive against the mock agent", async () => {
    const { agent, pool, fetch } = mockContext();
    const uploadPool = agent.get(UPLOAD_ORIGIN);
    pool
      .intercept({ path: "/api/v1/batches", method: "POST" })
      .reply(201, JSON.stringify(sessionBody()), { headers: JSON_HEADERS });
    uploadPool
      .intercept({ path: "/input/f1", query: { signature: "sig-a" }, method: "PUT" })
      .reply(200, "");
    uploadPool
      .intercept({ path: "/input/f2", query: { signature: "sig-b" }, method: "PUT" })
      .reply(200, "");
    pool
      .intercept({ path: `/api/v1/batches/${BATCH_ID}/commit`, method: "POST" })
      .reply(202, JSON.stringify({ id: BATCH_ID, status: "queued", request_id: "r" }), {
        headers: JSON_HEADERS,
      });
    pool
      .intercept({ path: `/api/v1/batches/${BATCH_ID}`, method: "GET" })
      .reply(200, JSON.stringify(batchBody("succeeded")), { headers: JSON_HEADERS });
    pool
      .intercept({ path: `/api/v1/batches/${BATCH_ID}/archive`, method: "GET" })
      .reply(200, Buffer.from("PK-zip"), { headers: { "content-type": "application/zip" } });

    const client = makeClient(fetch);
    const session = await client.createBatch(CREATE_PARAMS);
    await client.uploadBatchFiles(session.data, {
      a: new Uint8Array([1, 2, 3]),
      b: new Uint8Array([4, 5, 6]),
    });
    const committed = await client.commitBatch(session.data.id);
    expect(committed.data.status).toBe("queued");
    const finished = await client.waitForBatch(session.data.id);
    expect(finished.data.status).toBe("succeeded");
    const archive = await client.downloadBatchArchive(session.data.id);
    expect(archive.size).toBeGreaterThan(0);
    agent.assertNoPendingInterceptors();
  });
});

describe("plan gating", () => {
  it("maps a 403 batch_plan_required error", async () => {
    const { pool, fetch } = mockContext();
    pool
      .intercept({ path: "/api/v1/batches", method: "POST" })
      .reply(403, errorBody("batch_plan_required", "Batch processing requires Developer or Pro."), {
        headers: JSON_HEADERS,
      });
    await expect(makeClient(fetch).createBatch(CREATE_PARAMS)).rejects.toMatchObject({
      code: "batch_plan_required",
      status: 403,
    });
  });
});

describe("TinifyError export sanity", () => {
  it("upload errors are TinifyErrors", () => {
    expect(new TinifyError("x")).toBeInstanceOf(Error);
  });
});
