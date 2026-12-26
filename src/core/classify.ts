import type { FailureCategory } from "./types.js";

interface Rule {
  category: FailureCategory;
  pattern: RegExp;
}

// First match wins, so more specific categories come first.
const RULES: Rule[] = [
  { category: "timeout", pattern: /exceeded the maximum execution time|timed? ?out after|\bETIMEDOUT\b|The operation was canceled/i },
  { category: "infra", pattern: /No space left on device|runner has received a shutdown signal|lost communication with the server|rate limit exceeded|503 Service Unavailable|ECONNRESET/i },
  { category: "dependency", pattern: /npm ERR! (?:code )?(?:ERESOLVE|E404|ETARGET)|Could not resolve dependencies|No matching distribution found|ModuleNotFoundError|Cannot find module|could not resolve host|lockfile.*(?:out of date|needs to be updated)|go: .* not found/i },
  { category: "type-check", pattern: /error TS\d+:|mypy.*error:|Type error:|is not assignable to type/i },
  { category: "lint", pattern: /eslint|prettier|ruff|flake8|pylint|golangci-lint|clippy|Code style issues found|\d+ problems? \(\d+ errors?/i },
  { category: "test", pattern: /\b(?:FAIL|FAILED)\b.*(?:test|spec)|AssertionError|expect\(.*\)\.|Tests?:\s+\d+ failed|\d+ failed,|--- FAIL:|pytest|jest|vitest|mocha/i },
  { category: "build", pattern: /compilation failed|error\[E\d+\]|cannot find symbol|BUILD FAILED|make: \*\*\*|webpack.*error|vite.*error|error: linker|SyntaxError/i },
];

export interface Classification {
  category: FailureCategory;
  /** The text that matched, so the agent (and a human) can check the call. */
  matched?: string;
}

/** Cheap heuristic guess at the failure kind. The agent may overrule it. */
export function classifyFailure(text: string): Classification {
  for (const rule of RULES) {
    const m = rule.pattern.exec(text);
    if (m) return { category: rule.category, matched: m[0] };
  }
  return { category: "unknown" };
}
