import { BATCH_TERMINAL_STATUSES, DEFAULT_UPLOAD_CONCURRENCY } from "./constants";
import { TinifyError, TinifyNetworkError, TinifyTimeoutError } from "./errors";
import { fetchWithTimeout } from "./http";
import { normalizeInput, type TinifyInput } from "./inputs";
import type {
  BatchStatus,
  BatchTerminalStatus,
  BatchUpload,
  BatchUploadSession,
  FetchFunction,
  UploadBatchFilesOptions,
} from "./types";

const TERMINAL: ReadonlySet<string> = new Set(BATCH_TERMINAL_STATUSES);

export function isTerminalBatchStatus(status: BatchStatus): status is BatchTerminalStatus {
  return TERMINAL.has(status);
}

/**
 * Uploads batch files to their presigned URLs.
 *
 * Each PUT sends the raw bytes with exactly the headers the API returned for
 * that slot. The Authorization header is deliberately never sent: these are
 * presigned object-storage URLs and an extra auth mechanism would be rejected.
 */
export async function uploadBatchFiles(
  fetchImpl: FetchFunction,
  session: BatchUploadSession,
  files: Record<string, TinifyInput>,
  options: UploadBatchFilesOptions,
  timeoutMs: number,
): Promise<void> {
  const missing = session.uploads
    .map((upload) => upload.client_id)
    .filter((clientId) => !(clientId in files));
  if (missing.length > 0) {
    throw new TinifyError(
      `Missing input for batch client_id(s): ${missing.join(", ")}. ` +
        "Pass a { client_id: input } record covering every file in the session.",
    );
  }

  const queue = [...session.uploads];
  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? DEFAULT_UPLOAD_CONCURRENCY, queue.length),
  );

  const workers = Array.from({ length: concurrency }, async () => {
    for (;;) {
      const upload = queue.shift();
      if (upload === undefined) return;
      options.signal?.throwIfAborted();
      await putOne(fetchImpl, upload, files[upload.client_id]!, timeoutMs, options.signal);
    }
  });
  await Promise.all(workers);
}

async function putOne(
  fetchImpl: FetchFunction,
  upload: BatchUpload,
  input: TinifyInput,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  const { blob } = await normalizeInput(input);
  let response: Response;
  try {
    // Bounded by the client timeout so a stalled presigned PUT can't hang the
    // whole batch upload (Promise.all waits on every worker).
    response = await fetchWithTimeout(
      fetchImpl,
      upload.upload_url,
      { method: "PUT", headers: upload.headers, body: blob },
      timeoutMs,
      signal,
    );
  } catch (error) {
    if (error instanceof TinifyTimeoutError) throw error;
    throw new TinifyNetworkError(
      `Upload for client_id "${upload.client_id}" failed: ` +
        `${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new TinifyError(
      `Upload for client_id "${upload.client_id}" was rejected with HTTP ${response.status}` +
        (text ? `: ${text.slice(0, 200)}` : "."),
    );
  }
  // Drain any remaining body.
  await response.arrayBuffer().catch(() => undefined);
}
