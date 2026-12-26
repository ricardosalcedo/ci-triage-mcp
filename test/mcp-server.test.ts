import { afterEach, describe, expect, it } from "vitest";
import { failureSignature } from "../src/core/index.js";
import { connectToServer, fakeGitHub } from "./helpers.js";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function connect(...args: Parameters<typeof connectToServer>) {
  const c = await connectToServer(...args);
  close = c.tools.close;
  return c;
}

describe("MCP server", () => {
  it("lists its read-only tools with input schemas", async () => {
    const { tools } = await connect();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      "find_similar_diagnoses",
      "get_job_log",
      "get_run_failures",
      "get_workflow_file",
      "list_failed_runs",
    ]);
    const runFailures = tools.tools.find((t) => t.name === "get_run_failures")!;
    expect(runFailures.input_schema).toMatchObject({ type: "object", required: ["repo", "run_id"] });
  });

  it("get_run_failures returns only failed jobs, their failed step and redacted excerpts", async () => {
    const { tools } = await connect();
    const res = await tools.call("get_run_failures", { repo: "example/widgets", run_id: 42 });
    expect(res.isError).toBe(false);
    const body = JSON.parse(res.text);
    expect(body.run).toMatchObject({ id: 42, workflow: "CI", workflowPath: ".github/workflows/ci.yml" });
    expect(body.failedJobs).toHaveLength(1);
    const [job] = body.failedJobs;
    expect(job).toMatchObject({ job: "test (node 20)", failedSteps: ["Run npm test"], heuristicCategory: { category: "test" } });
    expect(job.signature).toContain("total.test.ts");
    expect(res.text).toContain("Received: 81");
    expect(res.text).not.toContain("ghp_");
  });

  it("get_job_log returns numbered lines and respects the range", async () => {
    const { tools } = await connect();
    const res = await tools.call("get_job_log", { repo: "example/widgets", job_id: 8, from_line: 11, to_line: 12 });
    expect(res.text.split("\n")).toEqual(["Lines 11-12 of 23", "   11 | FAIL src/cart/total.test.ts", "   12 |   ● cart total › applies the discount once"]);
  });

  it("rejects a malformed repository before calling GitHub", async () => {
    let called = false;
    const { tools } = await connect(fakeGitHub({ listFailedRuns: async () => ((called = true), []) }));
    const res = await tools.call("list_failed_runs", { repo: "not a repo" });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/owner\/name/);
    expect(called).toBe(false);
  });

  it("turns GitHub errors into tool errors instead of crashing", async () => {
    const { tools } = await connect();
    const res = await tools.call("get_workflow_file", { repo: "example/widgets", path: "missing.yml" });
    expect(res).toMatchObject({ isError: true, text: expect.stringContaining("404") });
  });

  it("find_similar_diagnoses returns earlier diagnoses with their feedback", async () => {
    const { tools, store } = await connect();
    const earlier = await store.add({
      repo: "example/widgets",
      runId: 41,
      category: "test",
      rootCause: "Discount applied twice",
      evidence: [],
      suggestedFix: "Apply it once",
      confidence: "high",
      relatedDiagnosisIds: [],
      signature: failureSignature("FAIL total.test.ts applies the discount once expected received"),
    });
    await store.setFeedback(earlier.id, "down", "Was a timezone bug");
    const res = await tools.call("find_similar_diagnoses", { signature: "FAIL src/cart/total.test.ts applies the discount once" });
    const [hit] = JSON.parse(res.text);
    expect(hit).toMatchObject({ id: earlier.id, feedback: { vote: "down", note: "Was a timezone bug" } });
  });
});
