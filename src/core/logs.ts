import type { FailureExcerpt } from "./types.js";
import { redactSecrets } from "./redact.js";

// GitHub prefixes every log line with an RFC 3339 timestamp.
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s?/;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** Strip timestamps, colour codes and secrets so the log reads like a terminal. */
export function cleanLog(raw: string): string[] {
  const lines = redactSecrets(raw)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(ANSI, "").replace(TIMESTAMP, "").trimEnd());
  if (lines.at(-1) === "") lines.pop(); // the trailing newline isn't a line
  return lines;
}

/**
 * Lines that usually mark the real failure. Ordered roughly from most to
 * least specific; any match makes the line a signal.
 */
const SIGNALS: RegExp[] = [
  /^##\[error\]/,
  /^Error: Process completed with exit code \d+/,
  /\b(FAIL|FAILED|FAILURE)\b/,
  /^\s*(?:[\w.]+)?(?:Error|Exception)\b[:\s]/,
  /\berror(?:\[\w+\])?:\s/i,
  /\berror TS\d+:/,
  /^npm ERR!/,
  /^Traceback \(most recent call last\)/,
  /\bpanic:/,
  /\bAssertionError\b/,
  /^\s*●\s/, // jest / vitest failure header
  /\b\d+ failed\b/,
  /\bexceeded the maximum execution time\b/i,
  /\bThe operation was canceled\b/,
  /\bNo space left on device\b/,
];

// Lines that match a signal but are noise (e.g. a passing summary).
const NOISE: RegExp[] = [/\b0 (?:failed|failures|errors)\b/i, /::add-mask::/];

export function isSignal(line: string): boolean {
  if (!line.trim()) return false;
  if (NOISE.some((n) => n.test(line))) return false;
  return SIGNALS.some((s) => s.test(line));
}

export interface ExtractOptions {
  /** Lines of context to keep before and after each signal. */
  context?: number;
  /** Stop after this many merged excerpts. */
  maxExcerpts?: number;
  /** Hard cap on lines per excerpt, so one huge stack trace can't flood the model. */
  maxLinesPerExcerpt?: number;
}

/**
 * Find the parts of a job log that explain the failure. Overlapping windows
 * are merged. If nothing matches, the tail of the log is returned, because
 * GitHub prints the failing step last.
 */
export function extractFailures(raw: string, opts: ExtractOptions = {}): FailureExcerpt[] {
  const context = opts.context ?? 8;
  const maxExcerpts = opts.maxExcerpts ?? 5;
  const maxLines = opts.maxLinesPerExcerpt ?? 60;
  const lines = cleanLog(raw);

  const windows: Array<{ start: number; end: number; signal: number }> = [];
  lines.forEach((line, i) => {
    if (!isSignal(line)) return;
    const start = Math.max(0, i - context);
    const end = Math.min(lines.length - 1, i + context);
    const last = windows[windows.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      windows.push({ start, end, signal: i });
    }
  });

  if (windows.length === 0) {
    const nonEmpty = lines.filter((l) => l.trim());
    if (nonEmpty.length === 0) return [];
    const tail = nonEmpty.slice(-Math.min(maxLines, context * 3));
    return [{ startLine: lines.length - tail.length + 1, signal: tail[tail.length - 1] ?? "", lines: tail }];
  }

  // Keep the last excerpts: earlier "errors" are often retries or warnings,
  // and the step that actually failed is near the end.
  return windows.slice(-maxExcerpts).map((w) => {
    const slice = lines.slice(w.start, w.end + 1);
    const capped = slice.length > maxLines ? [...slice.slice(0, maxLines - 1), `… (${slice.length - maxLines + 1} more lines)`] : slice;
    return { startLine: w.start + 1, signal: lines[w.signal] ?? "", lines: capped };
  });
}
