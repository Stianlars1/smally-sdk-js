import { TinifyError } from "./errors";

/**
 * Anything the client accepts as an image input:
 * - a file path (Node.js only),
 * - raw bytes (`Buffer`, `Uint8Array`, `ArrayBuffer`),
 * - a `Blob` / `File`.
 */
export type TinifyInput = string | Uint8Array | ArrayBuffer | Blob;

export interface NormalizedInput {
  blob: Blob;
  filename: string;
}

const DEFAULT_FILENAME = "image";

/**
 * Normalizes any {@link TinifyInput} into a `Blob` plus multipart filename.
 * File paths lazily import `node:fs` so browser bundles never pull it in;
 * passing a path outside Node.js throws a clear error instead.
 */
export async function normalizeInput(
  input: TinifyInput,
  filename?: string,
): Promise<NormalizedInput> {
  if (typeof input === "string") {
    let fs: typeof import("node:fs/promises");
    let path: typeof import("node:path");
    try {
      fs = await import("node:fs/promises");
      path = await import("node:path");
    } catch {
      throw new TinifyError(
        "File path inputs are only supported in Node.js. Pass a Blob or File instead.",
      );
    }
    const bytes = await fs.readFile(input);
    return {
      blob: new Blob([bytesToView(bytes)]),
      filename: filename ?? path.basename(input),
    };
  }

  if (typeof Blob !== "undefined" && input instanceof Blob) {
    const name =
      filename ??
      (typeof File !== "undefined" && input instanceof File && input.name
        ? input.name
        : DEFAULT_FILENAME);
    return { blob: input, filename: name };
  }

  if (input instanceof ArrayBuffer) {
    return { blob: new Blob([input]), filename: filename ?? DEFAULT_FILENAME };
  }

  if (ArrayBuffer.isView(input)) {
    return {
      blob: new Blob([bytesToView(input)]),
      filename: filename ?? DEFAULT_FILENAME,
    };
  }

  throw new TypeError(
    "Unsupported input: expected a file path, Uint8Array, ArrayBuffer, Blob, or File.",
  );
}

/**
 * Re-views bytes over a plain ArrayBuffer so the value satisfies `BlobPart`
 * (Buffers may be backed by a pooled or shared ArrayBuffer).
 */
function bytesToView(view: ArrayBufferView): Uint8Array {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes;
  }
  // Copy when the view is offset into a pooled buffer (Buffer.from) or shared.
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}
