import Anthropic from "@anthropic-ai/sdk";
import type { Diagnosis, DiagnosisStore } from "../core/index.js";
import { runTriage, type AgentEvent, type CreateMessage } from "./agent.js";
import { connectLocalServer } from "./mcp-client.js";

/** Production wiring: the real Anthropic client and the local MCP server. */
export async function triageAndStore(opts: {
  repo: string;
  runId?: number;
  store: DiagnosisStore;
  onEvent?: (e: AgentEvent) => void;
}): Promise<Diagnosis> {
  // Reads ANTHROPIC_API_KEY, or the profile from `ant auth login`.
  const anthropic = new Anthropic();
  const createMessage: CreateMessage = (params) => anthropic.beta.messages.create(params);
  const tools = await connectLocalServer();
  try {
    const { diagnosis } = await runTriage({
      createMessage,
      tools,
      repo: opts.repo,
      ...(opts.runId ? { runId: opts.runId } : {}),
      ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
    });
    return await opts.store.add(diagnosis);
  } finally {
    await tools.close();
  }
}
