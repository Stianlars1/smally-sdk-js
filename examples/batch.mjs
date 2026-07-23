// Usage: TINIFY_API_KEY=tnf_test_... node examples/batch.mjs <image...>
// Requires a Developer or Pro plan (batch_plan_required otherwise).
import { stat, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { TinifyClient } from "@tinify-dev/client";

const paths = process.argv.slice(2);
if (paths.length === 0) {
  console.error("Usage: node examples/batch.mjs <image...>");
  process.exit(1);
}

const client = new TinifyClient();

const contentTypes = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif" };
const files = await Promise.all(
  paths.map(async (path, index) => {
    const info = await stat(path);
    const ext = path.split(".").pop()?.toLowerCase() ?? "";
    return {
      client_id: `file-${index}`,
      filename: basename(path),
      size_bytes: info.size,
      content_type: contentTypes[ext] ?? "image/png",
    };
  }),
);

// 1. Create the batch -> presigned upload slots
const session = await client.createBatch({
  operation: "compress",
  options: { quality_mode: "balanced" },
  files,
});
console.log(`batch ${session.data.id} created (${session.data.uploads.length} uploads)`);

// 2. PUT the bytes (4 parallel uploads, exact presigned headers, no auth header)
await client.uploadBatchFiles(
  session.data,
  Object.fromEntries(paths.map((path, index) => [`file-${index}`, path])),
);

// 3. Commit, 4. poll until terminal
await client.commitBatch(session.data.id);
const finished = await client.waitForBatch(session.data.id);
console.log(`batch finished: ${finished.data.status}`);

for (const file of finished.data.files) {
  const delta =
    file.original_bytes && file.result_bytes
      ? ` ${file.original_bytes} -> ${file.result_bytes}`
      : "";
  console.log(`  ${file.filename}: ${file.status}${delta}${file.error ? ` (${file.error.code})` : ""}`);
}

// 5. Grab everything as a ZIP (results expire after 2 hours)
if (["succeeded", "partially_succeeded"].includes(finished.data.status)) {
  const zip = await client.downloadBatchArchive(session.data.id);
  await writeFile("tinify-batch.zip", new Uint8Array(await zip.arrayBuffer()));
  console.log("wrote tinify-batch.zip");
}
