import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { DiagnosisStore, failureSignature, type Diagnosis } from "../src/core/index.js";

const base = (over: Partial<Diagnosis> = {}): Omit<Diagnosis, "id" | "createdAt"> => ({
  repo: "example/widgets",
  runId: 1,
  category: "test",
  rootCause: "The discount is applied twice.",
  evidence: ["Expected: 90 Received: 81"],
  suggestedFix: "Apply the discount once in total().",
  confidence: "high",
  relatedDiagnosisIds: [],
  signature: failureSignature("FAIL total.test.ts applies the discount once expected received"),
  ...over,
});

describe("DiagnosisStore", () => {
  let path: string;
  let store: DiagnosisStore;
  beforeEach(async () => {
    path = join(await mkdtemp(join(tmpdir(), "ci-triage-")), "nested", "diagnoses.json");
    store = new DiagnosisStore(path);
  });

  it("starts empty when the file does not exist", async () => {
    expect(await store.list()).toEqual([]);
  });

  it("adds, lists newest first and persists to disk", async () => {
    const a = await store.add(base({ runId: 1 }));
    await new Promise((r) => setTimeout(r, 5));
    const b = await store.add(base({ runId: 2 }));
    expect((await store.list()).map((d) => d.id)).toEqual([b.id, a.id]);
    expect(JSON.parse(await readFile(path, "utf8"))).toHaveLength(2);
  });

  it("does not lose writes that happen at the same time", async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.add(base({ runId: i }))));
    expect(await store.list()).toHaveLength(20);
  });

  it("records feedback", async () => {
    const d = await store.add(base());
    const updated = await store.setFeedback(d.id, "down", "It was a flaky clock");
    expect(updated?.feedback).toMatchObject({ vote: "down", note: "It was a flaky clock" });
    expect(await store.setFeedback("missing", "up")).toBeUndefined();
  });

  it("finds similar failures and ranks confirmed ones higher", async () => {
    const plain = await store.add(base({ runId: 1 }));
    const confirmed = await store.add(base({ runId: 2 }));
    await store.add(base({ runId: 3, signature: failureSignature("npm ERR! ERESOLVE react peer dependency") }));
    await store.setFeedback(confirmed.id, "up");

    const hits = await store.findSimilar(failureSignature("FAIL total.test.ts applies the discount once"));
    expect(hits.map((h) => h.diagnosis.id)).toEqual([confirmed.id, plain.id]);
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
  });

  it("can limit the search to one repository", async () => {
    await store.add(base({ repo: "other/repo" }));
    expect(await store.findSimilar(base().signature, { repo: "example/widgets" })).toEqual([]);
  });
});
