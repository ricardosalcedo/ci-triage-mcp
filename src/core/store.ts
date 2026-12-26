import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import type { Diagnosis, Feedback } from "./types.js";
import { similarity } from "./signature.js";

export interface SimilarDiagnosis {
  diagnosis: Diagnosis;
  score: number;
}

/**
 * A tiny JSON-file store for diagnoses and the feedback developers give on
 * them. Feedback is what lets the agent improve: earlier diagnoses that were
 * voted up are offered as worked examples, and ones voted down are offered as
 * conclusions to avoid.
 *
 * Writes go to a temp file first and are renamed into place, so a crash can't
 * leave half a file behind. Calls are serialised through one promise chain so
 * concurrent requests from the API don't lose updates.
 */
export class DiagnosisStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly path: string) {}

  async list(): Promise<Diagnosis[]> {
    const all = await this.read();
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async get(id: string): Promise<Diagnosis | undefined> {
    return (await this.read()).find((d) => d.id === id);
  }

  add(input: Omit<Diagnosis, "id" | "createdAt">): Promise<Diagnosis> {
    return this.mutate((all) => {
      const diagnosis: Diagnosis = { ...input, id: randomUUID(), createdAt: new Date().toISOString() };
      all.push(diagnosis);
      return diagnosis;
    });
  }

  setFeedback(id: string, vote: Feedback["vote"], note?: string): Promise<Diagnosis | undefined> {
    return this.mutate((all) => {
      const d = all.find((x) => x.id === id);
      if (!d) return undefined;
      d.feedback = { vote, ...(note ? { note } : {}), at: new Date().toISOString() };
      return d;
    });
  }

  /** Earlier diagnoses whose failure looks like this one, best first. */
  async findSimilar(signature: string, opts: { limit?: number; minScore?: number; repo?: string } = {}): Promise<SimilarDiagnosis[]> {
    const limit = opts.limit ?? 3;
    const minScore = opts.minScore ?? 0.2;
    const all = await this.read();
    return all
      .filter((d) => !opts.repo || d.repo === opts.repo)
      .map((diagnosis) => {
        let score = similarity(signature, diagnosis.signature);
        // A diagnosis someone confirmed is a better example than an unrated one.
        if (diagnosis.feedback?.vote === "up") score *= 1.25;
        return { diagnosis, score: Math.min(1, score) };
      })
      .filter((s) => s.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  private async read(): Promise<Diagnosis[]> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.path, "utf8"));
      return Array.isArray(parsed) ? (parsed as Diagnosis[]) : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  private mutate<T>(fn: (all: Diagnosis[]) => T): Promise<T> {
    const run = async () => {
      const all = await this.read();
      const result = fn(all);
      await mkdir(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, JSON.stringify(all, null, 2));
      await rename(tmp, this.path);
      return result;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }
}
