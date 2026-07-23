// Usage: TINIFY_API_KEY=tnf_test_... node examples/compress.mjs <image>
import { writeFile } from "node:fs/promises";
import { TinifyClient } from "@tinify-dev/client";

const [file] = process.argv.slice(2);
if (!file) {
  console.error("Usage: node examples/compress.mjs <image>");
  process.exit(1);
}

const client = new TinifyClient(); // reads TINIFY_API_KEY / TINIFY_BASE_URL

const result = await client.compress(file, { quality_mode: "balanced" });
const { data, requestId, rateLimit } = result;

console.log(`request  ${requestId}`);
console.log(`bytes    ${data.original_bytes} -> ${data.result_bytes} (${data.byte_change_percent}%)`);
if (data.optimized === false) {
  console.log("already optimal: the API returned the original bytes");
}
if (rateLimit) {
  console.log(`quota    ${rateLimit.remaining}/${rateLimit.limit} remaining`);
}

const blob = await client.download(result);
const out = `${file}.min`;
await writeFile(out, new Uint8Array(await blob.arrayBuffer()));
console.log(`wrote    ${out} (URL expires 2h after the operation)`);
