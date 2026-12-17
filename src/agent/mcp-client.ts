import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { ToolHost } from "./agent.js";

export interface McpConnection extends ToolHost {
  close(): Promise<void>;
}

/** Connect an MCP client over any transport and expose its tools in Claude's tool format. */
export async function connectTools(transport: Transport): Promise<McpConnection> {
  const client = new Client({ name: "ci-triage-agent", version: "0.1.0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  return {
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description ?? t.title ?? t.name,
      input_schema: t.inputSchema as { type: "object"; [k: string]: unknown },
    })),
    async call(name, input) {
      const res = await client.callTool({ name, arguments: (input ?? {}) as Record<string, unknown> });
      const content = Array.isArray(res.content) ? res.content : [];
      const text = content
        .map((c: { type: string; text?: string }) => (c.type === "text" ? (c.text ?? "") : `[${c.type} content omitted]`))
        .join("\n");
      return { text, isError: res.isError === true };
    },
    close: () => client.close(),
  };
}

/**
 * Start this repo's MCP server as a child process and connect to it, the same
 * way Claude Code or Claude Desktop would. Works from source (via tsx) and
 * from the compiled dist/ build.
 */
export function connectLocalServer(): Promise<McpConnection> {
  const fromSource = import.meta.url.endsWith(".ts");
  const entry = fileURLToPath(new URL(fromSource ? "../mcp/index.ts" : "../mcp/index.js", import.meta.url));
  const env: Record<string, string> = { ...getDefaultEnvironment() };
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN", "CI_TRIAGE_DATA"]) {
    const v = process.env[key];
    if (v) env[key] = v;
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: fromSource ? ["--import", "tsx", entry] : [entry],
    env,
    stderr: "inherit",
  });
  return connectTools(transport);
}
