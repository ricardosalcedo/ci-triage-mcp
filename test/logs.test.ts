import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanLog, extractFailures, isSignal, redactSecrets } from "../src/core/index.js";

const jestLog = readFileSync(new URL("./fixtures/jest-failure.log", import.meta.url), "utf8");

describe("cleanLog", () => {
  it("strips GitHub timestamps and ANSI colour codes", () => {
    const lines = cleanLog("2026-12-01T10:00:31.0000000Z \u001b[31mFAIL\u001b[39m src/a.test.ts");
    expect(lines).toEqual(["FAIL src/a.test.ts"]);
  });

  it("redacts tokens that tools print", () => {
    const lines = cleanLog(jestLog);
    expect(lines.join("\n")).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(lines.join("\n")).toContain("[REDACTED_GITHUB_TOKEN]");
  });
});

describe("isSignal", () => {
  it("flags error lines and ignores passing summaries", () => {
    expect(isSignal("##[error]Process completed with exit code 1.")).toBe(true);
    expect(isSignal("error TS2322: Type 'string' is not assignable to type 'number'.")).toBe(true);
    expect(isSignal("Tests: 0 failed, 12 passed")).toBe(false);
    expect(isSignal("PASS src/utils/format.test.ts")).toBe(false);
    expect(isSignal("")).toBe(false);
  });
});

describe("extractFailures", () => {
  it("returns the failing test with its context and merges nearby signals", () => {
    const excerpts = extractFailures(jestLog, { context: 5 });
    const text = excerpts.map((e) => e.lines.join("\n")).join("\n");
    expect(text).toContain("FAIL src/cart/total.test.ts");
    expect(text).toContain("Received: 81");
    expect(text).toContain("Process completed with exit code 1");
    // Signals close together become one excerpt, not one per line.
    expect(excerpts).toHaveLength(1);
    expect(excerpts[0]!.startLine).toBeGreaterThan(1);
  });

  it("falls back to the end of the log when nothing looks like an error", () => {
    const log = Array.from({ length: 100 }, (_, i) => `step output ${i}`).join("\n");
    const [only] = extractFailures(log, { context: 4 });
    expect(only!.lines.at(-1)).toBe("step output 99");
    expect(only!.lines).toHaveLength(12);
  });

  it("caps very long excerpts", () => {
    const log = ["Error: boom", ...Array.from({ length: 200 }, () => "    at frame (file.js:1:1) Error: nested")].join("\n");
    const excerpts = extractFailures(log, { maxLinesPerExcerpt: 20 });
    expect(excerpts[0]!.lines).toHaveLength(20);
    expect(excerpts[0]!.lines.at(-1)).toMatch(/more lines/);
  });

  it("returns nothing for an empty log", () => {
    expect(extractFailures("")).toEqual([]);
  });
});

describe("redactSecrets", () => {
  it("covers common credential shapes", () => {
    const out = redactSecrets(
      [
        "AKIAABCDEFGHIJKLMNOP",
        "Authorization: Bearer abc.def.ghi",
        "password=hunter2hunter2",
        "sk-ant-api03-abcdefghijkl",
        "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----",
      ].join("\n"),
    );
    expect(out).not.toMatch(/AKIAABCDEFGHIJKLMNOP|abc\.def\.ghi|hunter2|sk-ant-api03|MIIE/);
  });
});
