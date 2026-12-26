/** The kinds of CI failure the triage tools know how to recognise. */
export const FAILURE_CATEGORIES = [
  "test",
  "lint",
  "type-check",
  "build",
  "dependency",
  "timeout",
  "infra",
  "unknown",
] as const;

export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

/** A window of log lines around a line that looks like an error. */
export interface FailureExcerpt {
  /** 1-based line number of the first line in `lines`, in the cleaned log. */
  startLine: number;
  /** The line that triggered the excerpt (already cleaned). */
  signal: string;
  lines: string[];
}

export type Confidence = "low" | "medium" | "high";

/** What the agent concluded about one failed workflow run. */
export interface Diagnosis {
  id: string;
  repo: string; // "owner/name"
  runId: number;
  runUrl?: string;
  workflow?: string;
  failingJob?: string;
  failingStep?: string;
  category: FailureCategory;
  rootCause: string;
  evidence: string[];
  suggestedFix: string;
  confidence: Confidence;
  /** Ids of earlier diagnoses the agent leaned on. */
  relatedDiagnosisIds: string[];
  /** Normalised failure text used to find similar failures later. */
  signature: string;
  createdAt: string;
  feedback?: Feedback;
}

export interface Feedback {
  vote: "up" | "down";
  note?: string;
  at: string;
}
