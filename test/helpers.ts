import { readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DiagnosisStore } from "../src/core/index.js";
import type { GitHubClient, Job, WorkflowRun } from "../src/mcp/github.js";
import { createServer } from "../src/mcp/server.js";
import { connectTools } from "../src/agent/mcp-client.js";

export const jestLog = readFileSync(new URL("./fixtures/jest-failure.log", import.meta.url), "utf8");

export const run: WorkflowRun & { workflowPath: string } = {
  id: 42,
  name: "CI",
  displayTitle: "Fix cart totals",
  branch: "main",
  event: "push",
  conclusion: "failure",
  url: "https://github.com/example/widgets/actions/runs/42",
  headSha: "3f9c2ab1",
  createdAt: "2026-12-01T10:00:00Z",
  workflowPath: ".github/workflows/ci.yml",
};

export const jobs: Job[] = [
  { id: 7, name: "lint", conclusion: "success", url: "https://example.test/7", steps: [{ number: 1, name: "Run eslint", conclusion: "success" }] },
  {
    id: 8,
    name: "test (node 20)",
    conclusion: "failure",
    url: "https://example.test/8",
    steps: [
      { number: 1, name: "Install", conclusion: "success" },
      { number: 2, name: "Run npm test", conclusion: "failure" },
    ],
  },
];

/** An in-memory stand-in for GitHub, so tests never touch the network. */
export function fakeGitHub(over: Partial<GitHubClient> = {}): GitHubClient {
  return {
    listFailedRuns: async () => [run],
    getRun: async () => run,
    listJobs: async () => jobs,
    getJobLog: async () => jestLog,
    getFile: async (_o, _r, path) => (path === ".github/workflows/ci.yml" ? "name: CI\non: push\n" : Promise.reject(new Error("GitHub 404"))),
    ...over,
  };
}

export async function tempStore() {
  return new DiagnosisStore(join(await mkdtemp(join(tmpdir(), "ci-triage-")), "diagnoses.json"));
}

/** A real MCP client talking to a real MCP server over an in-memory transport. */
export async function connectToServer(github = fakeGitHub(), store?: DiagnosisStore) {
  const s = store ?? (await tempStore());
  const server = createServer({ github, store: s });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const tools = await connectTools(clientSide);
  return { tools, store: s, server };
}
