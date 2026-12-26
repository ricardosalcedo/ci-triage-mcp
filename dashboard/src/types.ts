// Mirrors src/core/types.ts in the server. Kept separate so the dashboard
// bundle has no Node dependencies.
export type FailureCategory = "test" | "lint" | "type-check" | "build" | "dependency" | "timeout" | "infra" | "unknown";

export interface Diagnosis {
  id: string;
  repo: string;
  runId: number;
  runUrl?: string;
  workflow?: string;
  failingJob?: string;
  failingStep?: string;
  category: FailureCategory;
  rootCause: string;
  evidence: string[];
  suggestedFix: string;
  confidence: "low" | "medium" | "high";
  relatedDiagnosisIds: string[];
  createdAt: string;
  feedback?: { vote: "up" | "down"; note?: string; at: string };
}
