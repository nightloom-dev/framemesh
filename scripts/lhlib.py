"""Shared helpers for scripts/hydrate, scripts/verify and Longhaul hooks. Stdlib only, Python 3.11+."""
import json
import os
import re
import subprocess
import time
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

PROFILE_DEFAULTS = {
    "machine": "",
    "plan": "max",
    "max_workers": 3,
    "review": "each",
    "review_batch": 5,
    "wake": True,
    "verify_lock": False,  # true: verify runs one at a time on this machine (timing tests flaky under load)
    "wake_interval": 20,
    "notify_url": "",  # ntfy-style URL: P0 messages and to:human are pushed to phones
    "models": {"lead": "opus", "worker": "sonnet", "reviewer": "opus"},
    "beads": {"host": "", "port": 3306, "user": ""},
}

# Paths a worker branch (<module>/<bd-id>) must not touch. Directories end with "/".
# e2e/ is not here: a worker may fix the scenarios its UI change breaks; verify flags it for the reviewer.
WORKER_PROTECTED = [
    "docs/spec/SPEC.md", "docs/spec/ACCEPTANCE.md", "scripts/",
    "docs/architecture/adr/", "docs/architecture/deps.allow", "docs/architecture/INVARIANTS.md",
    "docs/architecture/contracts/", "OWNERS", "AGENTS.md", "CLAUDE.md",
    ".github/", ".claude/", ".longhaul/",
]
HUMAN_ONLY = ["docs/spec/SPEC.md", "docs/spec/sources/"]  # agents never edit these, on any branch except human/*

WORKER_BRANCH = re.compile(r"^(?!lead/|human/)([A-Za-z0-9_.-]+)/([A-Za-z0-9_-]+-[a-z0-9]{3,}(?:\.\d+)*)$")


def load_profile():
    """Machine profile: ~/.config/longhaul/machine.toml over defaults; LONGHAUL_MACHINE env wins."""
    p = json.loads(json.dumps(PROFILE_DEFAULTS))
    path = Path(os.environ.get("LONGHAUL_MACHINE_CONFIG", "~/.config/longhaul/machine.toml")).expanduser()
    if path.is_file():
        with path.open("rb") as f:
            data = tomllib.load(f)
        for k, v in data.items():
            if isinstance(v, dict) and isinstance(p.get(k), dict):
                p[k].update(v)
            else:
                p[k] = v
    p["machine"] = os.environ.get("LONGHAUL_MACHINE") or p["machine"]
    p["_path"] = str(path) if path.is_file() else ""
    return p


def run(cmd, cwd=ROOT, env=None, timeout=None):
    """Run a command (list or shell string); return (returncode, combined output)."""
    try:
        r = subprocess.run(cmd, cwd=cwd, env=env, shell=isinstance(cmd, str), timeout=timeout,
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        return r.returncode, r.stdout
    except FileNotFoundError as e:
        return 127, str(e)
    except subprocess.TimeoutExpired:
        return 124, f"timeout after {timeout}s: {cmd}"


def git(*args):
    rc, out = run(["git", *args])
    return out.strip() if rc == 0 else ""


def bd_env(profile):
    env = dict(os.environ)
    m, b = profile["machine"], profile["beads"]
    if m:
        env.setdefault("BEADS_ACTOR", m)
    if b.get("user") or m:
        env.setdefault("BEADS_DOLT_SERVER_USER", b.get("user") or m)
    if b.get("host"):
        env.setdefault("BEADS_DOLT_SERVER_HOST", str(b["host"]))
        env.setdefault("BEADS_DOLT_SERVER_PORT", str(b.get("port", 3306)))
    env.setdefault("BD_NON_INTERACTIVE", "1")
    env.setdefault("LC_ALL", "C.UTF-8")  # Cyrillic in grep/sort works the same on every machine
    return env


# Network hiccups between a machine and the Dolt server: worth a retry, not a failure.
TRANSIENT = re.compile(r"circuit breaker|connection refused|connection reset|broken pipe|i/o timeout|"
                       r"bad connection|invalid connection|unexpected EOF|timeout|no route to host|"
                       r"server has gone away|lost connection", re.I)


def bd_run(profile, args, timeout=30, tries=3):
    """Run `bd <args>`; retry transient network errors (2s, 6s). Returns (rc, output)."""
    rc, out = 1, ""
    for n in range(tries):
        rc, out = run(["bd", *args], env=bd_env(profile), timeout=timeout)
        if rc == 0 or not TRANSIENT.search(out) or n == tries - 1:
            return rc, out
        time.sleep(2 * 3 ** n)
    return rc, out


def bd_json(profile, *args, timeout=30):
    """Run `bd <args> --json` (with retries); return (data, error_text)."""
    rc, out = bd_run(profile, [*args, "--json"], timeout=timeout)
    if rc != 0:
        return None, out.strip().splitlines()[-1] if out.strip() else f"bd exit {rc}"
    try:
        start = min([i for i in (out.find("["), out.find("{")) if i >= 0], default=0)
        return json.loads(out[start:]), None
    except json.JSONDecodeError as e:
        return None, f"bd: bad json ({e})"


def common_dir():
    """Git dir shared by all worktrees of the repo (evidence and locks live there)."""
    d = git("rev-parse", "--path-format=absolute", "--git-common-dir")
    return Path(d) if d else ROOT / ".git"


def project_conf():
    """Project-level settings: `[process]` in .longhaul/verify.toml (gates, limits, unique numbers, gc)."""
    f = ROOT / ".longhaul" / "verify.toml"
    conf = tomllib.loads(f.read_text()) if f.is_file() else {}
    proc = {"gates": True, "max_agents": 0, "state_chars": 4000}
    proc.update(conf.get("process", {}))
    return conf, proc


def owners():
    """OWNERS -> {module: (machine, [paths])}."""
    res = {}
    f = ROOT / "OWNERS"
    if not f.is_file():
        return res
    for line in f.read_text().splitlines():
        parts = line.split("#", 1)[0].split()
        if len(parts) >= 3:
            res[parts[0]] = (parts[1], parts[2:])
    return res


def under(path, prefixes):
    return any(path == p or (p.endswith("/") and path.startswith(p)) for p in prefixes)


def current_branch():
    return (os.environ.get("LONGHAUL_BRANCH") or os.environ.get("GITHUB_HEAD_REF")
            or git("rev-parse", "--abbrev-ref", "HEAD"))


def worker_branch(branch):
    """'<module>/<bd-id>' -> (module, id) or None."""
    m = WORKER_BRANCH.match(branch or "")
    return (m.group(1), m.group(2)) if m else None


def worker_protected():
    """Base protected paths + profile extras (`worker_protected` in .longhaul/verify.toml)."""
    f = ROOT / ".longhaul" / "verify.toml"
    extra = tomllib.loads(f.read_text()).get("worker_protected", []) if f.is_file() else []
    return WORKER_PROTECTED + extra


def worker_may_not_write(path):
    return under(path, worker_protected())


def protected_for(branch, path):
    """Reason string if `path` must not be changed on `branch`, else None."""
    if under(path, HUMAN_ONLY) and not (branch == "main" or (branch or "").startswith("human/")):
        return "only a human changes the spec and its sources (branch human/* or main)"
    if worker_branch(branch) and worker_may_not_write(path):
        return "protected path: read-only for workers"
    return None
