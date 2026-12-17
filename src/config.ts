import { resolve } from "node:path";

/** Where diagnoses and feedback are kept. Override with CI_TRIAGE_DATA. */
export const dataPath = () => resolve(process.env.CI_TRIAGE_DATA ?? "data/diagnoses.json");

export const githubToken = () => process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
