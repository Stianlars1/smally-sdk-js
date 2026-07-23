import { describe, expect, it } from "vitest";
import {
  CliUsageError,
  formatBytes,
  parseCliArgs,
  renderTable,
} from "../src/cli";

describe("parseCliArgs", () => {
  it("parses compress with files and options", () => {
    const args = parseCliArgs([
      "compress",
      "--quality",
      "lossless",
      "--out",
      "out/",
      "--target-size",
      "50000",
      "a.png",
      "b.jpg",
    ]);
    expect(args.command).toBe("compress");
    expect(args.files).toEqual(["a.png", "b.jpg"]);
    expect(args.quality).toBe("lossless");
    expect(args.out).toBe("out/");
    expect(args.targetSizeBytes).toBe(50000);
  });

  it("parses resize numeric flags", () => {
    const args = parseCliArgs(["resize", "--width", "800", "--scale", "0.5", "photo.png"]);
    expect(args.width).toBe(800);
    expect(args.scale).toBe(0.5);
  });

  it("parses crop with all coordinates", () => {
    const args = parseCliArgs([
      "crop",
      "--x",
      "0",
      "--y",
      "10",
      "--width",
      "100",
      "--height",
      "50",
      "img.webp",
    ]);
    expect(args).toMatchObject({ x: 0, y: 10, width: 100, height: 50 });
  });

  it("parses convert with format", () => {
    const args = parseCliArgs(["convert", "--format", "webp", "img.png"]);
    expect(args.command).toBe("convert");
    expect(args.format).toBe("webp");
  });

  it("parses usage with no files", () => {
    const args = parseCliArgs(["usage"]);
    expect(args.command).toBe("usage");
    expect(args.files).toEqual([]);
  });

  it("parses --key and --base-url", () => {
    const args = parseCliArgs(["usage", "--key", "tnf_test_x", "--base-url", "http://localhost:8080"]);
    expect(args.key).toBe("tnf_test_x");
    expect(args.baseUrl).toBe("http://localhost:8080");
  });

  it("rejects unknown commands", () => {
    expect(() => parseCliArgs(["explode", "a.png"])).toThrowError(CliUsageError);
    expect(() => parseCliArgs(["explode", "a.png"])).toThrowError(/Unknown command/);
  });

  it("rejects a missing command", () => {
    expect(() => parseCliArgs([])).toThrowError(/Missing command/);
  });

  it("requires files for image commands", () => {
    expect(() => parseCliArgs(["compress"])).toThrowError(/at least one file/);
  });

  it("rejects invalid quality modes", () => {
    expect(() => parseCliArgs(["compress", "--quality", "extreme", "a.png"])).toThrowError(
      /Invalid --quality/,
    );
  });

  it("rejects non-integer numeric flags", () => {
    expect(() => parseCliArgs(["resize", "--width", "abc", "a.png"])).toThrowError(
      /Invalid --width/,
    );
    expect(() => parseCliArgs(["resize", "--width", "1.5", "a.png"])).toThrowError(
      /Invalid --width/,
    );
  });

  it("allows floats for --scale only", () => {
    expect(parseCliArgs(["resize", "--scale", "0.25", "a.png"]).scale).toBe(0.25);
  });

  it("requires --format for convert", () => {
    expect(() => parseCliArgs(["convert", "a.png"])).toThrowError(/requires --format/);
    expect(() => parseCliArgs(["convert", "--format", "bmp", "a.png"])).toThrowError(
      /Invalid --format/,
    );
  });

  it("requires all crop coordinates", () => {
    expect(() => parseCliArgs(["crop", "--x", "0", "--y", "0", "--width", "10", "a.png"]))
      .toThrowError(/requires --height/);
  });

  it("rejects unknown flags", () => {
    expect(() => parseCliArgs(["compress", "--wat", "a.png"])).toThrowError(CliUsageError);
  });

  it("sets help", () => {
    expect(parseCliArgs(["compress", "-h", "a.png"]).help).toBe(true);
    expect(parseCliArgs(["--help"]).help).toBe(true);
  });
});

describe("formatBytes", () => {
  it("formats byte counts", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.0 kB");
    expect(formatBytes(319897)).toBe("312.4 kB");
    expect(formatBytes(41943040)).toBe("40.0 MB");
    expect(formatBytes(-1536)).toBe("-1.5 kB");
  });
});

describe("renderTable", () => {
  it("renders aligned rows with per-file savings", () => {
    const table = renderTable([
      { file: "a.png", before: 1000, after: 400, note: "" },
      { file: "big-image-name.jpg", before: 2048, after: 2048, note: "not smaller" },
    ]);
    const lines = table.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/file\s+before\s+after\s+saved/);
    expect(lines[1]).toContain("-60.0%");
    expect(lines[2]).toContain("not smaller");
  });
});
