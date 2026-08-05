#!/usr/bin/env node
import { parseArgs } from "node:util";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TinifyClient } from "./client";
import { MAX_FILE_BYTES } from "./constants";
import { TinifyApiError, TinifyError } from "./errors";
import type { QualityMode, TargetFormat } from "./types";

export const CLI_COMMANDS = ["compress", "resize", "crop", "convert", "usage"] as const;
export type CliCommand = (typeof CLI_COMMANDS)[number];

const QUALITY_MODES: ReadonlySet<string> = new Set(["balanced", "best_quality", "lossless"]);
const FORMATS: ReadonlySet<string> = new Set(["avif", "webp", "jpeg", "png"]);

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export interface ParsedCliArgs {
  command: CliCommand;
  files: string[];
  key?: string;
  baseUrl?: string;
  out?: string;
  quality?: QualityMode;
  targetSizeBytes?: number;
  width?: number;
  height?: number;
  scale?: number;
  x?: number;
  y?: number;
  format?: TargetFormat;
  help: boolean;
}

export const HELP_TEXT = `tinify-dev - Tinify.dev image API CLI

Usage:
  tinify-dev <command> [options] <files...>

Commands:
  compress <files...>   Compress images (never returns larger files)
  resize   <files...>   Resize images (--width/--height/--scale)
  crop     <files...>   Crop images (--x --y --width --height)
  convert  <files...>   Convert images to another format (--format) [beta]
  usage                 Show current plan usage

Options:
  --key <key>           API key (default: TINIFY_API_KEY env var)
  --base-url <url>      API origin (default: TINIFY_BASE_URL or https://api.tinify.dev)
  --out <dir>           Output directory (default: <name>.min.<ext> beside input)
  --quality <mode>      balanced | best_quality | lossless
  --target-size <n>     Target size in bytes (compress, beta)
  --width <n>           Resize/crop width
  --height <n>          Resize/crop height
  --scale <n>           Resize scale factor (e.g. 0.5)
  --x <n> --y <n>       Crop origin
  --format <fmt>        avif | webp | jpeg | png (convert)
  -h, --help            Show this help
`;

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        key: { type: "string" },
        "base-url": { type: "string" },
        out: { type: "string" },
        quality: { type: "string" },
        "target-size": { type: "string" },
        width: { type: "string" },
        height: { type: "string" },
        scale: { type: "string" },
        x: { type: "string" },
        y: { type: "string" },
        format: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }

  const { values, positionals } = parsed;
  const help = values.help === true;
  const [command, ...files] = positionals;

  if (command === undefined) {
    if (help) return { command: "usage", files: [], help: true };
    throw new CliUsageError(`Missing command. Expected one of: ${CLI_COMMANDS.join(", ")}.`);
  }
  if (!(CLI_COMMANDS as readonly string[]).includes(command)) {
    throw new CliUsageError(
      `Unknown command "${command}". Expected one of: ${CLI_COMMANDS.join(", ")}.`,
    );
  }
  const cliCommand = command as CliCommand;

  if (cliCommand !== "usage" && files.length === 0 && !help) {
    throw new CliUsageError(`The "${cliCommand}" command needs at least one file.`);
  }

  const quality = values.quality;
  if (quality !== undefined && !QUALITY_MODES.has(quality)) {
    throw new CliUsageError(
      `Invalid --quality "${quality}". Expected balanced, best_quality, or lossless.`,
    );
  }

  const format = values.format;
  if (cliCommand === "convert" && format === undefined && !help) {
    throw new CliUsageError('The "convert" command requires --format (avif|webp|jpeg|png).');
  }
  if (format !== undefined && !FORMATS.has(format)) {
    throw new CliUsageError(`Invalid --format "${format}". Expected avif, webp, jpeg, or png.`);
  }

  const args: ParsedCliArgs = {
    command: cliCommand,
    files,
    help,
    ...(values.key !== undefined ? { key: values.key } : {}),
    ...(values["base-url"] !== undefined ? { baseUrl: values["base-url"] } : {}),
    ...(values.out !== undefined ? { out: values.out } : {}),
    ...(quality !== undefined ? { quality: quality as QualityMode } : {}),
    ...(format !== undefined ? { format: format as TargetFormat } : {}),
    ...numericFlag("target-size", values["target-size"], "targetSizeBytes"),
    ...numericFlag("width", values.width, "width"),
    ...numericFlag("height", values.height, "height"),
    ...numericFlag("scale", values.scale, "scale", true),
    ...numericFlag("x", values.x, "x"),
    ...numericFlag("y", values.y, "y"),
  };

  if (cliCommand === "crop" && !help) {
    for (const required of ["x", "y", "width", "height"] as const) {
      if (args[required] === undefined) {
        throw new CliUsageError(`The "crop" command requires --${required}.`);
      }
    }
  }

  return args;
}

function numericFlag(
  flag: string,
  raw: string | undefined,
  key: string,
  allowFloat = false,
): Record<string, number> {
  if (raw === undefined) return {};
  const value = Number(raw);
  const valid = allowFloat ? Number.isFinite(value) : Number.isInteger(value);
  if (!valid || raw.trim() === "") {
    throw new CliUsageError(
      `Invalid --${flag} "${raw}". Expected ${allowFloat ? "a number" : "an integer"}.`,
    );
  }
  return { [key]: value };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return String(bytes);
  if (Math.abs(bytes) < 1024) return `${bytes} B`;
  const units = ["kB", "MB", "GB"];
  let value = bytes;
  let unit = "B";
  for (const next of units) {
    if (Math.abs(value) < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value.toFixed(1)} ${unit}`;
}

interface ResultRow {
  file: string;
  before: number;
  after: number;
  note: string;
}

export function renderTable(rows: ResultRow[]): string {
  const header = { file: "file", before: "before", after: "after", saved: "saved" };
  const printable = rows.map((row) => {
    const savedPct =
      row.before > 0 ? (((row.after - row.before) / row.before) * 100).toFixed(1) : "0.0";
    return {
      file: row.file,
      before: formatBytes(row.before),
      after: formatBytes(row.after),
      saved: row.note !== "" ? row.note : `${savedPct}%`,
    };
  });
  const all = [header, ...printable];
  const width = (key: keyof typeof header): number =>
    Math.max(...all.map((row) => row[key].length));
  const line = (row: (typeof all)[number]): string =>
    [
      row.file.padEnd(width("file")),
      row.before.padStart(width("before")),
      row.after.padStart(width("after")),
      row.saved.padStart(width("saved")),
    ].join("  ");
  return all.map(line).join("\n");
}

export async function runCli(argv: string[]): Promise<number> {
  let args: ParsedCliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n`);
    process.stderr.write(HELP_TEXT);
    return 1;
  }
  if (args.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  let client: TinifyClient;
  try {
    client = new TinifyClient({
      ...(args.key !== undefined ? { apiKey: args.key } : {}),
      ...(args.baseUrl !== undefined ? { baseUrl: args.baseUrl } : {}),
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  if (args.command === "usage") {
    const { data } = await client.usage();
    process.stdout.write(
      [
        `plan       ${data.plan}`,
        `period     ${data.period_start} → ${data.period_end}`,
        `included   ${data.included}`,
        `used       ${data.used}`,
        `reserved   ${data.reserved}`,
        `remaining  ${data.remaining}`,
        "",
      ].join("\n"),
    );
    return 0;
  }

  const { default: fs } = await import("node:fs/promises");
  const path = await import("node:path");

  const rows: ResultRow[] = [];
  let failures = 0;

  for (const file of args.files) {
    try {
      const stat = await fs.stat(file);
      if (stat.size > MAX_FILE_BYTES) {
        process.stderr.write(
          `warn: skipping ${file} (${formatBytes(stat.size)} exceeds the 40 MB API limit)\n`,
        );
        rows.push({ file, before: stat.size, after: stat.size, note: "skipped" });
        continue;
      }

      const result = await dispatch(client, args, file);
      const blob = await client.download(result);
      const outPath = outputPath(path, args, file, result.data.result_format);
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, new Uint8Array(await blob.arrayBuffer()));
      rows.push({
        file,
        before: result.data.original_bytes,
        after: result.data.result_bytes,
        note: result.data.optimized === false ? "not smaller" : "",
      });
    } catch (error) {
      failures += 1;
      const message =
        error instanceof TinifyApiError
          ? `${error.code}: ${error.message}`
          : error instanceof Error
            ? error.message
            : String(error);
      process.stderr.write(`error: ${file}: ${message}\n`);
      rows.push({ file, before: 0, after: 0, note: "failed" });
    }
  }

  process.stdout.write(`${renderTable(rows)}\n`);
  const before = rows.reduce((sum, row) => sum + row.before, 0);
  const after = rows.reduce((sum, row) => sum + row.after, 0);
  process.stdout.write(
    `total: ${formatBytes(before)} → ${formatBytes(after)} (${formatBytes(after - before)})\n`,
  );
  return failures > 0 ? 1 : 0;
}

async function dispatch(
  client: TinifyClient,
  args: ParsedCliArgs,
  file: string,
): ReturnType<TinifyClient["compress"]> {
  switch (args.command) {
    case "compress":
      return client.compress(file, {
        ...(args.quality !== undefined ? { quality_mode: args.quality } : {}),
        ...(args.targetSizeBytes !== undefined
          ? { target_size_bytes: args.targetSizeBytes }
          : {}),
      });
    case "resize":
      return client.resize(file, {
        ...(args.width !== undefined ? { width: args.width } : {}),
        ...(args.height !== undefined ? { height: args.height } : {}),
        ...(args.scale !== undefined ? { scale: args.scale } : {}),
      });
    case "crop":
      return client.crop(file, {
        x: args.x!,
        y: args.y!,
        width: args.width!,
        height: args.height!,
      });
    case "convert":
      return client.convert(file, {
        format: args.format!,
        ...(args.quality !== undefined ? { quality_mode: args.quality } : {}),
      });
    default:
      throw new TinifyError(`Unhandled command "${args.command}".`);
  }
}

function outputPath(
  path: typeof import("node:path"),
  args: ParsedCliArgs,
  file: string,
  resultFormat: string | undefined,
): string {
  const parsed = path.parse(file);
  const ext =
    args.command === "convert" && resultFormat !== undefined
      ? `.${resultFormat === "jpeg" ? "jpg" : resultFormat}`
      : parsed.ext || "";
  const name = `${parsed.name}.min${ext}`;
  return args.out !== undefined ? path.join(args.out, name) : path.join(parsed.dir, name);
}

const invokedDirectly = (() => {
  try {
    if (typeof process === "undefined" || process.argv[1] === undefined) return false;
    // Resolve symlinks on both sides: package managers invoke bins through a
    // symlink in node_modules/.bin (and pnpm symlinks the package dir itself),
    // so a plain string comparison of argv[1] against import.meta.url never
    // matches there and the CLI used to exit 0 without doing anything.
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
