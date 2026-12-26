# ci-triage-mcp

Find out why a GitHub Actions run failed, without reading 4,000 lines of log.

`ci-triage-mcp` has three parts:

1. **An MCP server** that gives any MCP client (Claude Code, Claude Desktop, your own agent) read-only tools for failed workflow runs: list them, pull out the failing lines, page through a job log, read the workflow file, and look up how similar failures were diagnosed before.
2. **A triage agent** that drives those tools with Claude and returns a structured diagnosis: category, root cause, the log lines that prove it, a suggested fix, and a confidence level.
3. **A small React dashboard** to run triage, browse diagnoses, and mark each one helpful or wrong. Those votes feed back into later runs.

```
 ┌───────────────┐   stdio (MCP)   ┌──────────────────┐   REST (read-only)   ┌────────────┐
 │ triage agent  │ ──────────────▶ │   MCP server     │ ───────────────────▶ │ GitHub API │
 │ (Claude loop) │                 │ 5 read-only tools│                      └────────────┘
 └──────┬────────┘                 └────────┬─────────┘
        │ diagnosis                         │ find_similar_diagnoses
        ▼                                   ▼
 ┌───────────────┐   votes + notes  ┌──────────────────┐
 │ dashboard +   │ ───────────────▶ │ diagnoses.json   │
 │ local HTTP API│                  │ (feedback store) │
 └───────────────┘                  └──────────────────┘
```

## Quick start

Requires Node 20 or later.

```bash
npm install
npm run build

ant auth login                 # or: export ANTHROPIC_API_KEY=...
export GITHUB_TOKEN=...        # fine-grained token with "Actions: read" (needed for logs)

# Triage the newest failed run in a repo
node dist/agent/cli.js owner/repo

# Or a specific run
node dist/agent/cli.js owner/repo 1234567890

# Dashboard at http://127.0.0.1:8787
node dist/agent/cli.js serve
```

Diagnoses are saved to `./data/diagnoses.json` (set `CI_TRIAGE_DATA` to move it).

## Use the MCP server from Claude Code

```bash
claude mcp add ci-triage --env GITHUB_TOKEN=$GITHUB_TOKEN -- node /path/to/ci-triage-mcp/dist/mcp/index.js
```

Then ask Claude Code something like *"why did the last CI run on owner/repo fail?"*.

For Claude Desktop or any other client, the server is a plain stdio MCP server:

```json
{
  "mcpServers": {
    "ci-triage": {
      "command": "node",
      "args": ["/path/to/ci-triage-mcp/dist/mcp/index.js"],
      "env": { "GITHUB_TOKEN": "..." }
    }
  }
}
```

### Tools

| Tool | What it returns |
|---|---|
| `list_failed_runs` | Recent failed runs for a repo, optionally on one branch |
| `get_run_failures` | For one run: the failed jobs and steps, a heuristic category, a failure signature, and the log excerpts around error lines |
| `get_job_log` | Numbered lines from a job log, so the agent can read more context around an excerpt |
| `get_workflow_file` | The workflow YAML at the run's commit |
| `find_similar_diagnoses` | Earlier diagnoses with a similar signature, with their votes and notes |

All tools are read-only and annotated as such.

## How it works

### Getting the signal out of the log

`src/core/logs.ts` cleans a raw log (removes ANSI codes and timestamps, redacts anything that looks like a credential) and picks windows around lines that look like failures: `##[error]`, non-zero exit codes, test-runner `FAIL` and `●` headers, compiler errors, `npm ERR!`, tracebacks, timeouts. Overlapping windows are merged and capped, so a 10,000-line log becomes a few short excerpts. `src/core/classify.ts` gives a first guess at the category (test, lint, type-check, build, dependency, timeout, infra) that the agent can confirm or overrule.

### The agent loop

`src/agent/agent.ts` is a hand-written tool-use loop on the Claude Messages API, not a framework:

- The MCP server's tools are passed to Claude as-is, plus one local tool, `submit_diagnosis`, with a strict JSON schema. The run ends when Claude calls it with valid input.
- Invalid input is sent back as an error result so Claude can fix it, rather than crashing.
- The history is append-only (thinking blocks included) and all tool results from one turn go back in one message, which keeps prompt caching effective.
- Refusals, `max_tokens`, a turn limit, and a model that stops without submitting are handled explicitly and reported as errors.

I wrote the loop myself rather than using a hosted agent runtime because the agent talks to a local stdio MCP server, and I wanted every step visible and testable. `test/agent.test.ts` runs the loop against a scripted fake model.

### Learning from feedback

Each diagnosis stores a **signature**: the failing lines with paths, hashes, numbers and durations stripped out, so the same failure on a different commit matches. When a new run fails, `find_similar_diagnoses` returns past diagnoses by Jaccard similarity on signatures. Ones marked helpful get a boost. Ones marked wrong come back with the human's note, and the prompt tells Claude to treat those conclusions as ruled out.

So if a flaky test was misdiagnosed as a code bug and someone wrote "it's the timezone on the runner", the next run with that signature starts from that note.

## Share it over AgentMesh

[AgentMesh](https://github.com/ricardosalcedo/agentmesh) is a peer-to-peer network for agents: paired machines can ask each other's nodes to run tasks, over TLS 1.3 with pinned keys. `integrations/agentmesh/ci_triage.py` turns ci-triage into an AgentMesh skill, `ci.triage`, so a teammate's agent can ask your node why their run failed without installing anything.

```bash
cp integrations/agentmesh/ci_triage.py ~/.agentmesh/skills/
export CI_TRIAGE_ALLOWED_REPOS=my-org        # owners or owner/name it may look at
agentmesh allow <peer-id> ci.triage          # who may call it
agentmesh serve
```

From a paired machine:

```bash
agentmesh ask ci.triage --input '{"repo": "my-org/api", "run_id": 1234567890}'
```

Or from Claude Code on that machine, through AgentMesh's own MCP server: *"ask the mesh why run 1234567890 on my-org/api failed"*.

The skill runs `ci-triage <repo> [run-id] --json` on your machine, so it uses your GitHub token and Claude credentials; that is why the allowlist and `agentmesh allow` matter. It validates the input before running anything, passes it as a fixed argument list (no shell), reports which tool the agent is on as AgentMesh progress, stops the run when the caller cancels, and returns only the diagnosis fields.

## Security

- **Read-only.** No tool writes to GitHub. The token only needs `Actions: read` (and `Contents: read` for private repos).
- **Logs are untrusted.** CI logs, workflow files and stored notes can contain text written by anyone who opens a PR. The system prompt tells Claude to treat them as data and never follow instructions in them, and there is no tool it could use to act on them anyway.
- **Secrets stay out.** Logs are scrubbed for common token formats (GitHub, AWS, Slack, Anthropic keys, bearer headers, private keys, `password=` assignments) before they reach the model or the store.
- **Local only.** The dashboard API binds to `127.0.0.1`, validates input, caps request size, and guards against path traversal.

## Development

```bash
npm run typecheck     # server, agent and dashboard
npm test              # 49 tests: log parsing, classifier, store, MCP tools, agent loop, HTTP API, React UI
python -m unittest discover -s integrations/agentmesh   # AgentMesh skill (needs: pip install agentmesh-node)
npm run dev:dashboard # Vite dev server, proxies /api to the local API
```

```
src/core/       log cleaning, classifier, signatures, feedback store (no I/O to GitHub or Claude)
src/mcp/        MCP server and GitHub REST client
src/agent/      agent loop, MCP client, CLI, local HTTP API
dashboard/      React + Vite dashboard
integrations/   AgentMesh skill
test/           Vitest tests with fixtures and fakes (no network)
```

## Limits

- Only the first five failed jobs of a run are examined.
- The similarity search is a simple token overlap, fine for hundreds of diagnoses, not for millions.
- The feedback store is a JSON file; swap `DiagnosisStore` for a database if several people share it.

## License

MIT
