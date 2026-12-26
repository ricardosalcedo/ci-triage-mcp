#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { DiagnosisStore, type Diagnosis } from "../core/index.js";
import { dataPath } from "../config.js";
import { createApi } from "./api.js";
import { triageAndStore } from "./triage.js";
import type { AgentEvent } from "./agent.js";

const USAGE = `Usage:
  ci-triage <owner/repo> [run-id] [--json]
                                    Triage a failed run (the newest one if no id).
                                    --json prints the diagnosis as JSON on stdout.
  ci-triage serve [--port 8787]     Start the dashboard and its API on localhost

Environment:
  ANTHROPIC_API_KEY   or sign in once with \`ant auth login\`
  GITHUB_TOKEN        needed for private repos and for job logs (read-only "Actions: read" is enough)
  CI_TRIAGE_DATA      where diagnoses are kept (default ./data/diagnoses.json)`;

// The MCP server runs as a child process, so pin the data file to one absolute path.
process.env.CI_TRIAGE_DATA = dataPath();
const store = new DiagnosisStore(dataPath());
const args = process.argv.slice(2);
const json = args.includes("--json");
const [cmd, ...rest] = args.filter((a) => a !== "--json");

function logEvent(e: AgentEvent) {
  if (e.type === "tool_call") console.error(`→ ${e.name} ${JSON.stringify(e.input).slice(0, 120)}`);
  if (e.type === "tool_result") console.error(`  ${e.isError ? "✗" : "✓"} ${e.name} (${e.chars} chars)`);
}

function print(d: Diagnosis) {
  console.log(`\n${d.repo} run ${d.runId} · ${d.category} · confidence ${d.confidence}`);
  console.log(`Failing: ${d.failingJob} › ${d.failingStep}\n`);
  console.log(`Root cause: ${d.rootCause}\n`);
  console.log(`Fix: ${d.suggestedFix}\n`);
  for (const e of d.evidence) console.log(`  > ${e}`);
  console.log(`\nSaved as ${d.id}. Vote on it in the dashboard (ci-triage serve) so the next triage learns from it.`);
}

if (!cmd || cmd === "--help" || cmd === "-h") {
  console.log(USAGE);
} else if (cmd === "serve") {
  const portFlag = rest.indexOf("--port");
  const port = portFlag >= 0 ? Number(rest[portFlag + 1]) : Number(process.env.PORT ?? 8787);
  const staticDir = fileURLToPath(new URL("../../dashboard/dist", import.meta.url));
  createApi({
    store,
    staticDir,
    triage: (repo, runId) => triageAndStore({ repo, ...(runId ? { runId } : {}), store, onEvent: logEvent }),
  }).listen(port, "127.0.0.1", () => console.log(`Dashboard on http://localhost:${port}`));
} else if (/^[\w.-]+\/[\w.-]+$/.test(cmd)) {
  const runId = rest[0] ? Number(rest[0]) : undefined;
  if (rest[0] && !Number.isInteger(runId)) {
    console.error(`Not a run id: ${rest[0]}`);
    process.exit(2);
  }
  try {
    const diagnosis = await triageAndStore({ repo: cmd, ...(runId ? { runId } : {}), store, onEvent: logEvent });
    if (json) console.log(JSON.stringify(diagnosis));
    else print(diagnosis);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
} else {
  console.error(USAGE);
  process.exit(2);
}
