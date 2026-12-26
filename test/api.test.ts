import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApi, type Triage } from "../src/agent/api.js";
import { failureSignature, type Diagnosis, type DiagnosisStore } from "../src/core/index.js";
import { tempStore } from "./helpers.js";

let base: string;
let store: DiagnosisStore;
let server: ReturnType<typeof createApi>;
let triageCalls: Array<[string, number | undefined]>;

beforeEach(async () => {
  store = await tempStore();
  triageCalls = [];
  const triage: Triage = async (repo, runId) => {
    triageCalls.push([repo, runId]);
    return store.add({
      repo,
      runId: runId ?? 1,
      category: "lint",
      rootCause: "Unused variable",
      evidence: [],
      suggestedFix: "Remove it",
      confidence: "medium",
      relatedDiagnosisIds: [],
      signature: failureSignature("eslint no-unused-vars"),
    });
  };
  server = createApi({ store, triage });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => new Promise<void>((r) => server.close(() => r())));

const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("dashboard API", () => {
  it("triages a run and lists it", async () => {
    const res = await post("/api/triage", { repo: "example/widgets", runId: 9 });
    expect(res.status).toBe(201);
    expect(triageCalls).toEqual([["example/widgets", 9]]);
    const list = (await (await fetch(`${base}/api/diagnoses`)).json()) as Diagnosis[];
    expect(list.map((d) => d.runId)).toEqual([9]);
  });

  it("validates input", async () => {
    expect((await post("/api/triage", { repo: "../etc/passwd" })).status).toBe(400);
    expect((await post("/api/diagnoses/x/feedback", { vote: "meh" })).status).toBe(400);
    expect(triageCalls).toEqual([]);
  });

  it("records feedback", async () => {
    const d = (await (await post("/api/triage", { repo: "example/widgets" })).json()) as Diagnosis;
    const res = await post(`/api/diagnoses/${d.id}/feedback`, { vote: "up", note: "Spot on" });
    expect(res.status).toBe(200);
    expect((await store.get(d.id))?.feedback).toMatchObject({ vote: "up", note: "Spot on" });
    expect((await post("/api/diagnoses/nope/feedback", { vote: "up" })).status).toBe(404);
  });

  it("returns 404 for unknown routes when no dashboard is served", async () => {
    expect((await fetch(`${base}/whatever`)).status).toBe(404);
  });
});
