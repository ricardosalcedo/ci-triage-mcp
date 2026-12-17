import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { classifyFailure, cleanLog, extractFailures, failureSignature } from "../core/index.js";
import type { DiagnosisStore } from "../core/index.js";
import type { GitHubClient } from "./github.js";

export const SERVER_NAME = "ci-triage";
export const SERVER_VERSION = "0.1.0";

const repoSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "Use the form owner/name")
  .describe('Repository as "owner/name", for example "vercel/next.js"');

const MAX_LOG_LINES = 400;

function splitRepo(repo: string): [string, string] {
  const [owner, name] = repo.split("/");
  return [owner!, name!];
}

const text = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });

const fail = (err: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }],
});

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: true } as const;

/**
 * Build the MCP server. Every tool is read-only: it can look at runs, logs and
 * workflow files, and at earlier diagnoses, but it can't re-run, cancel or
 * change anything. Log text is cleaned and secrets are redacted before it is
 * returned.
 */
export function createServer(deps: { github: GitHubClient; store: DiagnosisStore }): McpServer {
  const { github, store } = deps;
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    "list_failed_runs",
    {
      title: "List failed workflow runs",
      description: "List the most recent failed GitHub Actions workflow runs for a repository, newest first.",
      inputSchema: {
        repo: repoSchema,
        branch: z.string().optional().describe("Only runs on this branch"),
        limit: z.number().int().min(1).max(50).optional().describe("How many runs to return (default 10)"),
      },
      annotations: readOnly,
    },
    async ({ repo, branch, limit }) => {
      try {
        const [owner, name] = splitRepo(repo);
        return text(await github.listFailedRuns(owner, name, { ...(branch ? { branch } : {}), limit: limit ?? 10 }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_run_failures",
    {
      title: "Get the failures in a run",
      description:
        "For one workflow run, return each failed job, the step that failed, the log excerpts around the errors, " +
        "a heuristic failure category and a failure signature to look up similar past failures. Start here.",
      inputSchema: {
        repo: repoSchema,
        run_id: z.number().int().positive().describe("The workflow run id (the number in the run's URL)"),
      },
      annotations: readOnly,
    },
    async ({ repo, run_id }) => {
      try {
        const [owner, name] = splitRepo(repo);
        const [run, jobs] = await Promise.all([github.getRun(owner, name, run_id), github.listJobs(owner, name, run_id)]);
        const failed = jobs.filter((j) => j.conclusion === "failure" || j.conclusion === "timed_out");
        const failedJobs = await Promise.all(
          failed.slice(0, 5).map(async (job) => {
            const log = await github.getJobLog(owner, name, job.id).catch((e: unknown) => `(log unavailable: ${String(e)})`);
            const excerpts = extractFailures(log);
            const joined = excerpts.map((e) => e.lines.join("\n")).join("\n");
            return {
              jobId: job.id,
              job: job.name,
              url: job.url,
              failedSteps: job.steps.filter((s) => s.conclusion === "failure").map((s) => s.name),
              heuristicCategory: classifyFailure(joined),
              signature: failureSignature(joined),
              excerpts,
            };
          }),
        );
        return text({
          run: { id: run.id, workflow: run.name, title: run.displayTitle, branch: run.branch, event: run.event, sha: run.headSha, url: run.url, workflowPath: run.workflowPath },
          failedJobCount: failed.length,
          failedJobs,
          note: failed.length === 0 ? "No failed jobs found in this run." : undefined,
        });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_job_log",
    {
      title: "Read part of a job log",
      description: `Read a range of lines from one job's cleaned, redacted log (at most ${MAX_LOG_LINES} lines per call). Use it when the excerpts aren't enough.`,
      inputSchema: {
        repo: repoSchema,
        job_id: z.number().int().positive(),
        from_line: z.number().int().min(1).optional().describe("1-based first line (default: the last lines of the log)"),
        to_line: z.number().int().min(1).optional(),
      },
      annotations: readOnly,
    },
    async ({ repo, job_id, from_line, to_line }) => {
      try {
        const [owner, name] = splitRepo(repo);
        const lines = cleanLog(await github.getJobLog(owner, name, job_id));
        const start = from_line ?? Math.max(1, lines.length - 150 + 1);
        const end = Math.min(lines.length, to_line ?? start + 150 - 1, start + MAX_LOG_LINES - 1);
        const body = lines
          .slice(start - 1, end)
          .map((l, i) => `${String(start + i).padStart(5)} | ${l}`)
          .join("\n");
        return text(`Lines ${start}-${end} of ${lines.length}\n${body}`);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "get_workflow_file",
    {
      title: "Read a workflow file",
      description: "Read a file from the repository, usually the workflow YAML (for example .github/workflows/ci.yml), at a commit or branch.",
      inputSchema: {
        repo: repoSchema,
        path: z.string().min(1).describe("Path in the repository"),
        ref: z.string().optional().describe("Commit sha, branch or tag (default branch if left out)"),
      },
      annotations: readOnly,
    },
    async ({ repo, path, ref }) => {
      try {
        const [owner, name] = splitRepo(repo);
        const content = await github.getFile(owner, name, path, ref);
        return text(content.length > 20_000 ? `${content.slice(0, 20_000)}\n… (truncated)` : content);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "find_similar_diagnoses",
    {
      title: "Find earlier diagnoses of similar failures",
      description:
        "Look up earlier diagnoses whose failure signature is close to this one, with the feedback developers gave. " +
        'A "down" vote means the earlier conclusion was wrong; treat it as something to rule out, not repeat.',
      inputSchema: {
        signature: z.string().min(1).describe("The signature from get_run_failures, or any failure text"),
        repo: repoSchema.optional().describe("Only look at diagnoses for this repository"),
        limit: z.number().int().min(1).max(10).optional(),
      },
      annotations: { ...readOnly, openWorldHint: false },
    },
    async ({ signature, repo, limit }) => {
      try {
        const matches = await store.findSimilar(failureSignature(signature), { limit: limit ?? 3, ...(repo ? { repo } : {}) });
        return text(
          matches.map(({ diagnosis: d, score }) => ({
            id: d.id,
            score: Number(score.toFixed(2)),
            repo: d.repo,
            runId: d.runId,
            category: d.category,
            rootCause: d.rootCause,
            suggestedFix: d.suggestedFix,
            feedback: d.feedback ?? null,
          })),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  return server;
}
