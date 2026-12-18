#!/usr/bin/env python3
"""PreToolUse guard: workers must not write protected paths; nobody but a human edits SPEC.md and sources/.
Duplicated in scripts/verify (protected-paths) for harnesses without hooks.
Bash: workers and reviewers run nothing in the background (it outlives them and nobody reads it);
nobody removes Docker resources of other projects on a shared machine.
A worker writes only inside its own worktree."""
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(os.environ.get("CLAUDE_PROJECT_DIR", Path(__file__).resolve().parents[4]))
sys.path.insert(0, str(ROOT / "scripts"))
from lhlib import HUMAN_ONLY, under, worker_may_not_write  # noqa: E402

data = json.load(sys.stdin)
if os.environ.get("LONGHAUL_HOOK_LOG"):
    with open(os.environ["LONGHAUL_HOOK_LOG"], "a") as f:
        f.write(json.dumps(data, ensure_ascii=False) + "\n")
inp = data.get("tool_input") or {}
role = data.get("agent_type") or ""


def deny(msg):
    print(f"Longhaul: {msg}", file=sys.stderr)
    sys.exit(2)


if data.get("tool_name") == "Bash":
    cmd = inp.get("command") or ""
    if role in ("worker", "reviewer") and inp.get("run_in_background"):
        deny("background commands are forbidden for workers and reviewers: run it in this call and wait "
             "(timeout up to 10 min).")
    if re.search(r"\bdocker\s+(system|volume|image|container|network|builder)\s+prune\b", cmd) or (
            re.search(r"\bdocker\s+(rm|rmi|kill|stop|volume\s+rm|network\s+rm)\b", cmd)
            and ROOT.name.lower() not in cmd.lower()):
        deny(f"Docker is shared with other projects: you may remove and stop only `{ROOT.name}` resources "
             "(`docker compose ...` from the project folder or a name with the project prefix).")
    sys.exit(0)

target = inp.get("file_path") or inp.get("notebook_path")
if not target:
    sys.exit(0)
p = Path(target)
p = p if p.is_absolute() else Path(data.get("cwd") or ROOT) / p
repo = next((d for d in [p.parent, *p.parent.parents] if (d / ".git").exists()), ROOT)
try:
    rel = p.resolve().relative_to(repo.resolve()).as_posix()
except ValueError:
    sys.exit(0)
if role == "worker" and data.get("cwd"):
    cwd = Path(data["cwd"]).resolve()
    own = next((d for d in [cwd, *cwd.parents] if (d / ".git").exists()), None)
    if own and own.resolve() != repo.resolve():
        deny(f"{p} is outside your working folder {own}. A worker reads and writes only in its own worktree.")
if under(rel, HUMAN_ONLY):
    print(f"Longhaul: only a human changes {rel}. Record the gap in docs/spec/ASSUMPTIONS.md.", file=sys.stderr)
    sys.exit(2)
if role in ("worker", "reviewer") and worker_may_not_write(rel):
    print(f"Longhaul: {rel} is a protected path, read-only for workers. Need a change: a decision task for the lead.",
          file=sys.stderr)
    sys.exit(2)
sys.exit(0)
