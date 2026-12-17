import { useState } from "react";
import type { Diagnosis } from "./types";

interface Props {
  diagnosis: Diagnosis;
  onVote: (vote: "up" | "down", note?: string) => Promise<void>;
}

export function DiagnosisCard({ diagnosis: d, onVote }: Props) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  async function vote(v: "up" | "down", withNote?: string) {
    setSaving(true);
    try {
      await onVote(v, withNote);
      setNoteOpen(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="card" aria-labelledby={`title-${d.id}`}>
      <header className="card-head">
        <span className={`badge cat-${d.category}`}>{d.category}</span>
        <h2 id={`title-${d.id}`}>
          {d.repo} · {d.runUrl ? <a href={d.runUrl} target="_blank" rel="noreferrer">run {d.runId}</a> : `run ${d.runId}`}
        </h2>
        <span className={`confidence conf-${d.confidence}`} title="How sure the agent is">
          {d.confidence} confidence
        </span>
      </header>

      {(d.failingJob || d.failingStep) && (
        <p className="where">
          {[d.workflow, d.failingJob, d.failingStep].filter(Boolean).join(" › ")}
        </p>
      )}

      <section>
        <h3>Root cause</h3>
        <p>{d.rootCause}</p>
      </section>
      <section>
        <h3>Suggested fix</h3>
        <p>{d.suggestedFix}</p>
      </section>

      {d.evidence.length > 0 && (
        <details>
          <summary>Evidence ({d.evidence.length})</summary>
          <pre>{d.evidence.join("\n")}</pre>
        </details>
      )}

      <footer className="feedback">
        {d.feedback ? (
          <p className={`voted voted-${d.feedback.vote}`}>
            {d.feedback.vote === "up" ? "Marked helpful" : "Marked wrong"}
            {d.feedback.note ? `: “${d.feedback.note}”` : ""}
          </p>
        ) : (
          <>
            <span>Was this right?</span>
            <button type="button" disabled={saving} onClick={() => vote("up")} aria-label="Helpful">
              👍
            </button>
            <button type="button" disabled={saving} onClick={() => setNoteOpen(true)} aria-label="Wrong">
              👎
            </button>
          </>
        )}
        {noteOpen && !d.feedback && (
          <form
            className="note"
            onSubmit={(e) => {
              e.preventDefault();
              void vote("down", note.trim() || undefined);
            }}
          >
            <label>
              What was the real cause? <span className="muted">(optional, helps the next triage)</span>
              <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
            </label>
            <button type="submit" disabled={saving}>
              Save
            </button>
          </form>
        )}
      </footer>
    </article>
  );
}
