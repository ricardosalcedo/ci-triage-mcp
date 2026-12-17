import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { runTriage, TriageError, type CreateParams, type ToolHost } from "../src/agent/agent.js";
import { connectToServer } from "./helpers.js";

type Block = Anthropic.Beta.Messages.BetaContentBlock;
type StopReason = Anthropic.Beta.Messages.BetaStopReason;

const msg = (stop_reason: StopReason, content: unknown[]) =>
  ({ id: "msg", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason, content: content as Block[], usage: {} }) as unknown as Anthropic.Beta.Messages.BetaMessage;

const toolUse = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

const submission = {
  run_id: 42,
  workflow: "CI",
  failing_job: "test (node 20)",
  failing_step: "Run npm test",
  category: "test",
  root_cause: "total() applies the 10% discount twice, so 100 becomes 81 instead of 90.",
  evidence: ["Expected: 90", "Received: 81"],
  suggested_fix: "Remove the second applyDiscount() call in src/cart/total.ts.",
  confidence: "high",
  related_diagnosis_ids: [],
  signature: "fail total.test.ts cart total applies discount once",
};

/** Plays back canned responses and records every request it receives. */
function scripted(responses: Anthropic.Beta.Messages.BetaMessage[]) {
  const requests: CreateParams[] = [];
  const createMessage = async (params: CreateParams) => {
    // Copy, because the agent keeps appending to the same array.
    requests.push(structuredClone(params));
    const next = responses.shift();
    if (!next) throw new Error("No more scripted responses");
    return next;
  };
  return { createMessage, requests };
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function realTools(): Promise<ToolHost> {
  const { tools } = await connectToServer();
  cleanup = tools.close;
  return tools;
}

describe("runTriage", () => {
  it("calls MCP tools, feeds results back and returns the submitted diagnosis", async () => {
    const { createMessage, requests } = scripted([
      msg("tool_use", [
        { type: "thinking", thinking: "", signature: "sig" },
        toolUse("t1", "get_run_failures", { repo: "example/widgets", run_id: 42 }),
        toolUse("t2", "find_similar_diagnoses", { signature: "fail total.test.ts" }),
      ]),
      msg("tool_use", [toolUse("t3", "submit_diagnosis", submission)]),
    ]);
    const events: string[] = [];
    const result = await runTriage({
      createMessage,
      tools: await realTools(),
      repo: "example/widgets",
      runId: 42,
      onEvent: (e) => e.type === "tool_call" && events.push(e.name),
    });

    expect(result).toMatchObject({ turns: 2, toolCalls: 2 });
    expect(result.diagnosis).toMatchObject({
      repo: "example/widgets",
      runId: 42,
      category: "test",
      confidence: "high",
      runUrl: "https://github.com/example/widgets/actions/runs/42",
    });
    expect(events).toEqual(["get_run_failures", "find_similar_diagnoses", "submit_diagnosis"]);

    // Request shape: current model, adaptive thinking, fallback on refusal, our submit tool last.
    const first = requests[0]!;
    expect(first).toMatchObject({ model: "claude-opus-5-5", thinking: { type: "adaptive" }, fallbacks: "default" });
    expect(first.tools!.at(-1)).toMatchObject({ name: "submit_diagnosis", strict: true });

    // Second request: assistant turn echoed unchanged (thinking included), then ONE user
    // message holding both tool results in order.
    const second = requests[1]!.messages;
    expect(second).toHaveLength(3);
    expect(second[1]).toMatchObject({ role: "assistant", content: [{ type: "thinking" }, { id: "t1" }, { id: "t2" }] });
    const results = second[2]!.content as Anthropic.Beta.Messages.BetaToolResultBlockParam[];
    expect(results.map((r) => r.tool_use_id)).toEqual(["t1", "t2"]);
    expect(String(results[0]!.content)).toContain("Received: 81");
  });

  it("reports tool errors back to Claude instead of failing the run", async () => {
    const { createMessage, requests } = scripted([
      msg("tool_use", [toolUse("t1", "list_failed_runs", { repo: "bad repo" })]),
      msg("tool_use", [toolUse("t2", "submit_diagnosis", submission)]),
    ]);
    await runTriage({ createMessage, tools: await realTools(), repo: "example/widgets" });
    const [result] = requests[1]!.messages[2]!.content as Anthropic.Beta.Messages.BetaToolResultBlockParam[];
    expect(result).toMatchObject({ is_error: true });
  });

  it("nudges once if Claude stops without submitting, then gives up", async () => {
    const tools: ToolHost = { tools: [], call: async () => ({ text: "", isError: false }) };
    const ok = scripted([msg("end_turn", [{ type: "text", text: "I think it's a test." }]), msg("tool_use", [toolUse("s", "submit_diagnosis", submission)])]);
    await expect(runTriage({ createMessage: ok.createMessage, tools, repo: "example/widgets" })).resolves.toMatchObject({ turns: 2 });
    expect(ok.requests[1]!.messages.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("submit_diagnosis") });

    const stubborn = scripted([msg("end_turn", [{ type: "text", text: "a" }]), msg("end_turn", [{ type: "text", text: "b" }])]);
    await expect(runTriage({ createMessage: stubborn.createMessage, tools, repo: "example/widgets" })).rejects.toThrow(TriageError);
  });

  it("returns an invalid submission to Claude as an error to fix", async () => {
    const tools: ToolHost = { tools: [], call: async () => ({ text: "", isError: false }) };
    const { createMessage, requests } = scripted([
      msg("tool_use", [toolUse("s1", "submit_diagnosis", { ...submission, category: "gremlins" })]),
      msg("tool_use", [toolUse("s2", "submit_diagnosis", submission)]),
    ]);
    const result = await runTriage({ createMessage, tools, repo: "example/widgets" });
    expect(result.turns).toBe(2);
    expect(requests[1]!.messages.at(-1)!.content).toMatchObject([{ tool_use_id: "s1", is_error: true }]);
  });

  it("stops on a refusal and on the turn limit", async () => {
    const tools: ToolHost = { tools: [], call: async () => ({ text: "{}", isError: false }) };
    const refused = scripted([msg("refusal", [])]);
    await expect(runTriage({ createMessage: refused.createMessage, tools, repo: "a/b" })).rejects.toThrow(/declined/);

    const loop = scripted(Array.from({ length: 3 }, (_, i) => msg("tool_use", [toolUse(`t${i}`, "list_failed_runs", { repo: "a/b" })])));
    await expect(runTriage({ createMessage: loop.createMessage, tools, repo: "a/b", maxTurns: 3 })).rejects.toThrow(/3 turns/);
  });

  it("truncates very large tool results", async () => {
    const tools: ToolHost = { tools: [], call: async () => ({ text: "x".repeat(50_000), isError: false }) };
    const { createMessage, requests } = scripted([
      msg("tool_use", [toolUse("t1", "get_job_log", {})]),
      msg("tool_use", [toolUse("s", "submit_diagnosis", submission)]),
    ]);
    await runTriage({ createMessage, tools, repo: "a/b" });
    const [r] = requests[1]!.messages[2]!.content as Anthropic.Beta.Messages.BetaToolResultBlockParam[];
    expect(String(r!.content).length).toBeLessThan(31_000);
    expect(String(r!.content)).toMatch(/truncated/);
  });
});
