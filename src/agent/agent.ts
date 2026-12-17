import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { FAILURE_CATEGORIES, failureSignature, type Diagnosis } from "../core/index.js";
import { SYSTEM_PROMPT, userPrompt } from "./prompt.js";

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type BetaTool = Anthropic.Beta.Messages.BetaTool;
type BetaToolUseBlock = Anthropic.Beta.Messages.BetaToolUseBlock;
type BetaToolResultBlockParam = Anthropic.Beta.Messages.BetaToolResultBlockParam;
export type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

/** Sends one request to Claude. Injected so the loop can be tested without the network. */
export type CreateMessage = (params: CreateParams) => Promise<BetaMessage>;

/** Where tool calls go. In production this is the MCP server; in tests, a fake. */
export interface ToolHost {
  tools: BetaTool[];
  call(name: string, input: unknown): Promise<{ text: string; isError: boolean }>;
}

export type AgentEvent =
  | { type: "tool_call"; name: string; input: unknown }
  | { type: "tool_result"; name: string; isError: boolean; chars: number }
  | { type: "text"; text: string };

export const MODEL = "claude-opus-5-5";
const MAX_TOOL_RESULT_CHARS = 30_000;

const SUBMIT = "submit_diagnosis";

/** The agent's final answer. `strict: true` makes Claude's input match this schema. */
const submitTool: BetaTool = {
  name: SUBMIT,
  description: "Record your diagnosis of the failed run. Call this exactly once, when you are done.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "run_id",
      "workflow",
      "failing_job",
      "failing_step",
      "category",
      "root_cause",
      "evidence",
      "suggested_fix",
      "confidence",
      "related_diagnosis_ids",
      "signature",
    ],
    properties: {
      run_id: { type: "integer", description: "The workflow run you diagnosed" },
      workflow: { type: "string", description: "Workflow name" },
      failing_job: { type: "string" },
      failing_step: { type: "string" },
      category: { type: "string", enum: [...FAILURE_CATEGORIES] },
      root_cause: { type: "string", description: "One or two sentences on the first real failure" },
      evidence: { type: "array", items: { type: "string" }, description: "Short log quotes that prove the cause" },
      suggested_fix: { type: "string", description: "The concrete change or action to take" },
      confidence: { type: "string", enum: ["low", "medium", "high"] },
      related_diagnosis_ids: { type: "array", items: { type: "string" }, description: "Ids from find_similar_diagnoses you relied on, or []" },
      signature: { type: "string", description: "The failure signature from get_run_failures" },
    },
  },
};

const SubmitInput = z.object({
  run_id: z.number().int(),
  workflow: z.string(),
  failing_job: z.string(),
  failing_step: z.string(),
  category: z.enum(FAILURE_CATEGORIES),
  root_cause: z.string().min(1),
  evidence: z.array(z.string()),
  suggested_fix: z.string().min(1),
  confidence: z.enum(["low", "medium", "high"]),
  related_diagnosis_ids: z.array(z.string()),
  signature: z.string(),
});

export type NewDiagnosis = Omit<Diagnosis, "id" | "createdAt">;

export interface TriageResult {
  diagnosis: NewDiagnosis;
  turns: number;
  toolCalls: number;
}

export class TriageError extends Error {}

/**
 * The agent loop. A hand-written loop (rather than the SDK's tool runner) so
 * that it can cap turns, truncate large tool results, end as soon as the
 * diagnosis is submitted, nudge the model once if it stops without
 * submitting, and report each step to the caller.
 *
 * The conversation is append-only: every assistant turn goes back exactly as
 * it came, including thinking blocks, which keeps the prompt cache warm.
 */
export async function runTriage(opts: {
  createMessage: CreateMessage;
  tools: ToolHost;
  repo: string;
  runId?: number;
  maxTurns?: number;
  onEvent?: (e: AgentEvent) => void;
}): Promise<TriageResult> {
  const { createMessage, tools, repo, runId, onEvent } = opts;
  const maxTurns = opts.maxTurns ?? 15;
  const allTools = [...tools.tools.filter((t) => t.name !== SUBMIT), submitTool];
  const messages: BetaMessageParam[] = [{ role: "user", content: userPrompt(repo, runId) }];
  let toolCalls = 0;
  let nudged = false;

  for (let turn = 1; turn <= maxTurns; turn++) {
    const response = await createMessage({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM_PROMPT,
      tools: allTools,
      messages,
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      // If a safety classifier declines, the API retries on a fallback model in the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
    });
    messages.push({ role: "assistant", content: response.content });

    for (const block of response.content) {
      if (block.type === "text" && block.text.trim()) onEvent?.({ type: "text", text: block.text });
    }

    switch (response.stop_reason) {
      case "refusal":
        throw new TriageError("Claude declined this request, and no fallback model completed it.");
      case "max_tokens":
        throw new TriageError("The response hit max_tokens before the diagnosis was submitted.");
      case "pause_turn":
        continue;
      case "end_turn":
      case "stop_sequence":
        if (nudged) throw new TriageError("The agent stopped without submitting a diagnosis.");
        nudged = true;
        messages.push({ role: "user", content: `Please call ${SUBMIT} with your conclusion now.` });
        continue;
    }

    const calls = response.content.filter((b): b is BetaToolUseBlock => b.type === "tool_use");
    const submit = calls.find((c) => c.name === SUBMIT);
    if (submit) {
      const parsed = SubmitInput.safeParse(submit.input);
      if (parsed.success) {
        onEvent?.({ type: "tool_call", name: SUBMIT, input: submit.input });
        return { diagnosis: toDiagnosis(repo, parsed.data), turns: turn, toolCalls };
      }
      // Fall through: the invalid submit gets an error result like any other failed call.
    }

    const results: BetaToolResultBlockParam[] = await Promise.all(
      calls.map(async (call): Promise<BetaToolResultBlockParam> => {
        toolCalls++;
        onEvent?.({ type: "tool_call", name: call.name, input: call.input });
        let out: { text: string; isError: boolean };
        if (call.name === SUBMIT) {
          out = { text: `Invalid diagnosis: ${SubmitInput.safeParse(call.input).error?.message ?? "unknown"}`, isError: true };
        } else {
          out = await tools.call(call.name, call.input).catch((err: unknown) => ({ text: String(err), isError: true }));
        }
        const text = out.text.length > MAX_TOOL_RESULT_CHARS ? `${out.text.slice(0, MAX_TOOL_RESULT_CHARS)}\n… (truncated)` : out.text;
        onEvent?.({ type: "tool_result", name: call.name, isError: out.isError, chars: out.text.length });
        return { type: "tool_result", tool_use_id: call.id, content: text, ...(out.isError ? { is_error: true } : {}) };
      }),
    );
    // All results for one assistant turn go back in a single user message.
    messages.push({ role: "user", content: results });
  }

  throw new TriageError(`No diagnosis after ${maxTurns} turns.`);
}

function toDiagnosis(repo: string, d: z.infer<typeof SubmitInput>): NewDiagnosis {
  return {
    repo,
    runId: d.run_id,
    runUrl: `https://github.com/${repo}/actions/runs/${d.run_id}`,
    workflow: d.workflow,
    failingJob: d.failing_job,
    failingStep: d.failing_step,
    category: d.category,
    rootCause: d.root_cause,
    evidence: d.evidence,
    suggestedFix: d.suggested_fix,
    confidence: d.confidence,
    relatedDiagnosisIds: d.related_diagnosis_ids,
    // Normalise whatever the model passed so later lookups compare like with like.
    signature: failureSignature(d.signature || d.root_cause),
  };
}
