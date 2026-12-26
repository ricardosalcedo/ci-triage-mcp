"""AgentMesh skill: let approved peers ask your node why a GitHub Actions run failed.

Copy this file to ~/.agentmesh/skills/ and restart `agentmesh serve`. Peers you have
paired with can then run:

    agentmesh ask ci.triage --input '{"repo": "owner/name", "run_id": 123}'

The skill runs the `ci-triage` CLI on this machine, so it uses this machine's GitHub
token and Claude credentials. Limit who can call it with `agentmesh allow`, and set
CI_TRIAGE_ALLOWED_REPOS to the owners or repositories it may look at.

Environment:
    CI_TRIAGE_BIN            path to the ci-triage command (default: found on PATH)
    CI_TRIAGE_ALLOWED_REPOS  comma-separated owners or owner/name; empty means any
    CI_TRIAGE_TIMEOUT        seconds before the run is stopped (default 600)
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess  # nosec B404 - fixed argument list, no shell
import threading
import time

from agentmesh.skills import cancelled, progress, skill

REPO = re.compile(r"^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$")
FIELDS = (
    "id",
    "repo",
    "runId",
    "runUrl",
    "workflow",
    "failingJob",
    "failingStep",
    "category",
    "rootCause",
    "evidence",
    "suggestedFix",
    "confidence",
)


def _binary() -> str | None:
    return os.environ.get("CI_TRIAGE_BIN") or shutil.which("ci-triage")


def _available() -> bool:
    path = _binary()
    return bool(path and os.access(path, os.X_OK))


def _allowed(repo: str) -> bool:
    raw = os.environ.get("CI_TRIAGE_ALLOWED_REPOS", "").strip()
    if not raw:
        return True
    owner = repo.split("/", 1)[0].lower()
    entries = {e.strip().lower() for e in raw.split(",") if e.strip()}
    return repo.lower() in entries or owner in entries


def _parse(inp) -> tuple[str, int | None]:
    if not isinstance(inp, dict):
        raise ValueError('input must be an object like {"repo": "owner/name", "run_id": 123}')
    repo = inp.get("repo")
    if not isinstance(repo, str) or not REPO.match(repo) or ".." in repo:
        raise ValueError("repo must look like owner/name")
    run_id = inp.get("run_id")
    if run_id is not None:
        if isinstance(run_id, bool) or not isinstance(run_id, int) or not 0 < run_id < 10**13:
            raise ValueError("run_id must be a positive integer")
    if not _allowed(repo):
        raise PermissionError(f"this node does not triage {repo}")
    return repo, run_id


@skill(
    "ci.triage",
    "Diagnose a failed GitHub Actions run. Returns the failure category, root cause, "
    "evidence lines from the log, a suggested fix and a confidence level.",
    {"repo": "owner/name", "run_id": "integer (optional; newest failed run if left out)"},
    available=_available,
    slow=True,
)
def ci_triage(inp):
    repo, run_id = _parse(inp)
    cmd = [_binary(), repo] + ([str(run_id)] if run_id else []) + ["--json"]
    timeout = float(os.environ.get("CI_TRIAGE_TIMEOUT", "600"))

    progress(f"triaging {repo}" + (f" run {run_id}" if run_id else ""))
    with subprocess.Popen(  # nosec B603 - list arguments, validated input
        cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    ) as proc:
        return _wait(proc, timeout)


def _wait(proc: subprocess.Popen, timeout: float):
    tail: list[str] = []

    def read_stderr() -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            line = line.strip()
            if not line:
                continue
            tail.append(line)
            del tail[:-5]
            if line.startswith("→ "):
                # "→ get_run_failures {...}": report the tool name only, never its input
                progress("reading " + line[2:].split(" ", 1)[0])

    reader = threading.Thread(target=read_stderr, daemon=True)
    reader.start()
    stdout_chunks: list[str] = []
    out_reader = threading.Thread(
        target=lambda: stdout_chunks.append(proc.stdout.read() if proc.stdout else ""), daemon=True
    )
    out_reader.start()

    started = time.monotonic()
    while proc.poll() is None:
        if cancelled() or time.monotonic() - started > timeout:
            proc.kill()
            proc.wait()
            if cancelled():
                return {"stopped": True}
            raise TimeoutError(f"ci-triage did not finish in {int(timeout)} seconds")
        time.sleep(0.25)

    out_reader.join(5)
    reader.join(5)
    if proc.returncode != 0:
        reason = tail[-1] if tail else f"exit code {proc.returncode}"
        raise RuntimeError(f"ci-triage failed: {reason[:300]}")
    try:
        diagnosis = json.loads("".join(stdout_chunks).strip().splitlines()[-1])
    except (IndexError, json.JSONDecodeError) as err:
        raise RuntimeError("ci-triage returned no diagnosis") from err
    return {k: diagnosis[k] for k in FIELDS if k in diagnosis}
