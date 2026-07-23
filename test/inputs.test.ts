import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { normalizeInput } from "../src/inputs";

const BYTES = new Uint8Array([1, 2, 3, 4, 5]);

async function blobBytes(blob: Blob): Promise<number[]> {
  return [...new Uint8Array(await blob.arrayBuffer())];
}

describe("normalizeInput", () => {
  let dir: string;
  let filePath: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "tinify-sdk-test-"));
    filePath = join(dir, "sample.png");
    await writeFile(filePath, BYTES);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads a file path and derives the filename from the basename", async () => {
    const { blob, filename } = await normalizeInput(filePath);
    expect(filename).toBe("sample.png");
    expect(await blobBytes(blob)).toEqual([...BYTES]);
  });

  it("throws for a missing file path", async () => {
    await expect(normalizeInput(join(dir, "missing.png"))).rejects.toThrowError(/ENOENT/);
  });

  it("accepts a Buffer", async () => {
    const { blob, filename } = await normalizeInput(Buffer.from(BYTES));
    expect(filename).toBe("image");
    expect(await blobBytes(blob)).toEqual([...BYTES]);
  });

  it("accepts a Uint8Array view with a non-zero byteOffset", async () => {
    const backing = new Uint8Array([9, 9, 1, 2, 3, 4, 5, 9]);
    const view = new Uint8Array(backing.buffer, 2, 5);
    const { blob } = await normalizeInput(view);
    expect(await blobBytes(blob)).toEqual([1, 2, 3, 4, 5]);
  });

  it("accepts an ArrayBuffer", async () => {
    const buffer = BYTES.slice().buffer;
    const { blob } = await normalizeInput(buffer);
    expect(await blobBytes(blob)).toEqual([...BYTES]);
  });

  it("accepts a Blob and keeps a provided filename override", async () => {
    const blobInput = new Blob([BYTES]);
    const { blob, filename } = await normalizeInput(blobInput, "override.webp");
    expect(blob).toBe(blobInput);
    expect(filename).toBe("override.webp");
  });

  it("accepts a File and keeps its name", async () => {
    const file = new File([BYTES], "photo.jpg", { type: "image/jpeg" });
    const { blob, filename } = await normalizeInput(file);
    expect(blob).toBe(file);
    expect(filename).toBe("photo.jpg");
  });

  it("rejects unsupported inputs with a clear TypeError", async () => {
    await expect(normalizeInput(42 as never)).rejects.toThrowError(TypeError);
    await expect(normalizeInput(42 as never)).rejects.toThrowError(/Unsupported input/);
  });
});
