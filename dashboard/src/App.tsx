import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { DiagnosisCard } from "./DiagnosisCard";
import type { Diagnosis, FailureCategory } from "./types";

export function App() {
  const [diagnoses, setDiagnoses] = useState<Diagnosis[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [repo, setRepo] = useState("");
  const [runId, setRunId] = useState("");
  const [running, setRunning] = useState(false);
  const [filter, setFilter] = useState<FailureCategory | "all">("all");

  const load = useCallback(async () => {
    try {
      setDiagnoses(await api.list());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function triage(e: React.FormEvent) {
    e.preventDefault();
    setRunning(true);
    setError(null);
    try {
      const d = await api.triage(repo.trim(), runId ? Number(runId) : undefined);
      setDiagnoses((prev) => [d, ...(prev ?? [])]);
      setRunId("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }

  async function vote(id: string, v: "up" | "down", note?: string) {
    try {
      const updated = await api.feedback(id, v, note);
      setDiagnoses((prev) => prev?.map((d) => (d.id === id ? updated : d)) ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const stats = useMemo(() => {
    const list = diagnoses ?? [];
    const rated = list.filter((d) => d.feedback);
    const helpful = rated.filter((d) => d.feedback?.vote === "up").length;
    return { total: list.length, rated: rated.length, helpful };
  }, [diagnoses]);

  const categories = useMemo(() => [...new Set((diagnoses ?? []).map((d) => d.category))].sort(), [diagnoses]);
  const shown = (diagnoses ?? []).filter((d) => filter === "all" || d.category === filter);

  return (
    <main>
      <header className="top">
        <h1>CI triage</h1>
        <p className="muted">Claude reads failed GitHub Actions runs through an MCP server and explains them. Your votes teach the next triage.</p>
      </header>

      <form className="triage" onSubmit={triage}>
        <label>
          Repository
          <input placeholder="owner/name" value={repo} onChange={(e) => setRepo(e.target.value)} required pattern="[\w.-]+/[\w.-]+" />
        </label>
        <label>
          Run id <span className="muted">(optional)</span>
          <input placeholder="newest failed run" inputMode="numeric" value={runId} onChange={(e) => setRunId(e.target.value.replace(/\D/g, ""))} />
        </label>
        <button type="submit" disabled={running}>
          {running ? "Triaging…" : "Triage"}
        </button>
      </form>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      {diagnoses && diagnoses.length > 0 && (
        <div className="toolbar">
          <p className="stats">
            {stats.total} diagnoses · {stats.rated} rated
            {stats.rated > 0 && ` · ${Math.round((stats.helpful / stats.rated) * 100)}% marked helpful`}
          </p>
          <label>
            Category{" "}
            <select value={filter} onChange={(e) => setFilter(e.target.value as FailureCategory | "all")}>
              <option value="all">All</option>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {diagnoses === null && !error && <p className="muted">Loading…</p>}
      {diagnoses?.length === 0 && <p className="muted">No diagnoses yet. Triage a failed run to start.</p>}

      <div className="list">
        {shown.map((d) => (
          <DiagnosisCard key={d.id} diagnosis={d} onVote={(v, note) => vote(d.id, v, note)} />
        ))}
      </div>
    </main>
  );
}
