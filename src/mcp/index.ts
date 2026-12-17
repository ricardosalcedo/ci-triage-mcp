#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DiagnosisStore } from "../core/index.js";
import { dataPath, githubToken } from "../config.js";
import { RestGitHubClient } from "./github.js";
import { createServer } from "./server.js";

const server = createServer({
  github: new RestGitHubClient(githubToken()),
  store: new DiagnosisStore(dataPath()),
});

await server.connect(new StdioServerTransport());
// stdout carries the MCP protocol, so diagnostics go to stderr.
console.error(`ci-triage MCP server ready (data: ${dataPath()}${githubToken() ? "" : ", no GITHUB_TOKEN: public repos only"})`);
