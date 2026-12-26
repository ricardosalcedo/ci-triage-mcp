import type { Diagnosis } from "./types";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${res.status})`);
  return body as T;
}

export const api = {
  list: () => call<Diagnosis[]>("/api/diagnoses"),
  triage: (repo: string, runId?: number) =>
    call<Diagnosis>("/api/triage", { method: "POST", body: JSON.stringify(runId ? { repo, runId } : { repo }) }),
  feedback: (id: string, vote: "up" | "down", note?: string) =>
    call<Diagnosis>(`/api/diagnoses/${id}/feedback`, { method: "POST", body: JSON.stringify({ vote, ...(note ? { note } : {}) }) }),
};
