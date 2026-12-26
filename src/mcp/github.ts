/** The slice of the GitHub REST API the triage tools need. */
export interface WorkflowRun {
  id: number;
  name: string;
  displayTitle: string;
  branch: string;
  event: string;
  conclusion: string | null;
  url: string;
  headSha: string;
  createdAt: string;
}

export interface JobStep {
  number: number;
  name: string;
  conclusion: string | null;
}

export interface Job {
  id: number;
  name: string;
  conclusion: string | null;
  url: string;
  steps: JobStep[];
}

export interface GitHubClient {
  listFailedRuns(owner: string, repo: string, opts?: { branch?: string; limit?: number }): Promise<WorkflowRun[]>;
  getRun(owner: string, repo: string, runId: number): Promise<WorkflowRun & { workflowPath?: string }>;
  listJobs(owner: string, repo: string, runId: number): Promise<Job[]>;
  getJobLog(owner: string, repo: string, jobId: number): Promise<string>;
  getFile(owner: string, repo: string, path: string, ref?: string): Promise<string>;
}

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

interface RawRun {
  id: number;
  name: string;
  display_title: string;
  head_branch: string;
  event: string;
  conclusion: string | null;
  html_url: string;
  head_sha: string;
  created_at: string;
  path?: string;
}

const toRun = (r: RawRun): WorkflowRun & { workflowPath?: string } => ({
  id: r.id,
  name: r.name,
  displayTitle: r.display_title,
  branch: r.head_branch,
  event: r.event,
  conclusion: r.conclusion,
  url: r.html_url,
  headSha: r.head_sha,
  createdAt: r.created_at,
  ...(r.path ? { workflowPath: r.path.split("@")[0] } : {}),
});

/** GitHub REST client. Read-only by design: the triage tools never write. */
export class RestGitHubClient implements GitHubClient {
  constructor(
    private readonly token: string | undefined,
    private readonly baseUrl = "https://api.github.com",
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  async listFailedRuns(owner: string, repo: string, opts: { branch?: string; limit?: number } = {}) {
    const params = new URLSearchParams({ status: "failure", per_page: String(Math.min(opts.limit ?? 10, 50)) });
    if (opts.branch) params.set("branch", opts.branch);
    const body = await this.json<{ workflow_runs: RawRun[] }>(`/repos/${owner}/${repo}/actions/runs?${params}`);
    return body.workflow_runs.map(toRun);
  }

  async getRun(owner: string, repo: string, runId: number) {
    return toRun(await this.json<RawRun>(`/repos/${owner}/${repo}/actions/runs/${runId}`));
  }

  async listJobs(owner: string, repo: string, runId: number): Promise<Job[]> {
    const body = await this.json<{
      jobs: Array<{ id: number; name: string; conclusion: string | null; html_url: string; steps?: JobStep[] }>;
    }>(`/repos/${owner}/${repo}/actions/runs/${runId}/jobs?per_page=100&filter=latest`);
    return body.jobs.map((j) => ({
      id: j.id,
      name: j.name,
      conclusion: j.conclusion,
      url: j.html_url,
      steps: (j.steps ?? []).map((s) => ({ number: s.number, name: s.name, conclusion: s.conclusion })),
    }));
  }

  async getJobLog(owner: string, repo: string, jobId: number): Promise<string> {
    // GitHub answers with a redirect to a short-lived download URL; fetch follows it.
    const res = await this.request(`/repos/${owner}/${repo}/actions/jobs/${jobId}/logs`);
    return res.text();
  }

  async getFile(owner: string, repo: string, path: string, ref?: string): Promise<string> {
    const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    const res = await this.request(`/repos/${owner}/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}${q}`, {
      accept: "application/vnd.github.raw+json",
    });
    return res.text();
  }

  private async json<T>(path: string): Promise<T> {
    return (await (await this.request(path)).json()) as T;
  }

  private async request(path: string, opts: { accept?: string } = {}): Promise<Response> {
    const headers: Record<string, string> = {
      accept: opts.accept ?? "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "ci-triage-mcp",
    };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, { headers });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new GitHubError(`GitHub ${res.status} for ${path}${detail ? `: ${detail.slice(0, 200)}` : ""}`, res.status);
    }
    return res;
  }
}
