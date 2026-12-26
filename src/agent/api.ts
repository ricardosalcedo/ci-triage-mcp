import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { z } from "zod";
import type { Diagnosis, DiagnosisStore } from "../core/index.js";

export type Triage = (repo: string, runId?: number) => Promise<Diagnosis>;

const TriageBody = z.object({
  repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  runId: z.number().int().positive().optional(),
});
const FeedbackBody = z.object({ vote: z.enum(["up", "down"]), note: z.string().max(1000).optional() });

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

/**
 * A small HTTP API for the dashboard, with no framework. It binds to
 * localhost by default: it can start agent runs that spend API credits,
 * so it is not meant to face the internet without auth in front of it.
 */
export function createApi(deps: { store: DiagnosisStore; triage: Triage; staticDir?: string }) {
  const { store, triage, staticDir } = deps;
  const running = new Set<string>();

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname;

      if (req.method === "GET" && path === "/api/diagnoses") {
        return send(res, 200, await store.list());
      }

      const fb = /^\/api\/diagnoses\/([\w-]+)\/feedback$/.exec(path);
      if (req.method === "POST" && fb) {
        const body = FeedbackBody.safeParse(await readJson(req));
        if (!body.success) return send(res, 400, { error: body.error.message });
        const updated = await store.setFeedback(fb[1]!, body.data.vote, body.data.note);
        return updated ? send(res, 200, updated) : send(res, 404, { error: "No such diagnosis" });
      }

      if (req.method === "POST" && path === "/api/triage") {
        const body = TriageBody.safeParse(await readJson(req));
        if (!body.success) return send(res, 400, { error: "Send {repo: \"owner/name\", runId?: number}" });
        const key = `${body.data.repo}#${body.data.runId ?? "latest"}`;
        if (running.has(key)) return send(res, 409, { error: "That run is already being triaged" });
        running.add(key);
        try {
          return send(res, 201, await triage(body.data.repo, body.data.runId));
        } finally {
          running.delete(key);
        }
      }

      if (req.method === "GET" && staticDir && !path.startsWith("/api/")) {
        return serveStatic(res, staticDir, path);
      }
      send(res, 404, { error: "Not found" });
    } catch (err) {
      send(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw new Error("Body too large");
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return undefined;
  }
}

async function serveStatic(res: ServerResponse, dir: string, urlPath: string) {
  const root = resolve(dir);
  let file = normalize(join(root, decodeURIComponent(urlPath)));
  if (!file.startsWith(root)) return send(res, 403, { error: "Forbidden" });
  const isFile = await stat(file).then((s) => s.isFile()).catch(() => false);
  if (!isFile) file = join(root, "index.html"); // single-page app fallback
  const body = await readFile(file).catch(() => undefined);
  if (!body) return send(res, 404, { error: "Dashboard not built. Run npm run build." });
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(body);
}
