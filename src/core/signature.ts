/**
 * Turn failure text into a stable "signature": the words that stay the same
 * when the same problem happens again (no line numbers, hashes, paths,
 * durations). Used to find earlier diagnoses of the same failure.
 */
export function failureSignature(text: string, maxTokens = 80): string {
  const tokens = text
    .toLowerCase()
    .replace(/\b[0-9a-f]{7,40}\b/g, " ") // commit shas and hashes
    .replace(/(?:[a-z]:)?(?:[\w.-]+\/)+([\w.-]+)/g, " $1 ") // keep only file names from paths
    .replace(/\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds|m|min)\b/g, " ") // durations
    .replace(/[0-9]+/g, " ")
    .split(/[^a-z_.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ""))
    .filter((t) => t.length > 2 && !STOP.has(t));
  return [...new Set(tokens)].slice(0, maxTokens).join(" ");
}

const STOP = new Set(["the", "and", "for", "with", "from", "this", "that", "was", "are", "not", "error", "run", "line", "at"]);

/** Jaccard similarity of two signatures, 0..1. */
export function similarity(a: string, b: string): number {
  const sa = new Set(a.split(" ").filter(Boolean));
  const sb = new Set(b.split(" ").filter(Boolean));
  if (sa.size === 0 || sb.size === 0) return 0;
  let shared = 0;
  for (const t of sa) if (sb.has(t)) shared++;
  return shared / (sa.size + sb.size - shared);
}
