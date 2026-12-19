#!/usr/bin/env bash
# Bundled-script unit tests for tests/trigger_evals/run.py.
#
# Hermetic: exercises the baseline-regression detector, the
# deployed-versus-unavailable-versus-`--force-uuid` mode-selection guards, and
# the per-vendor deployed worker path with a stub worker and canned record
# streams. Nothing here depends on recorded runs under results/ (gitignored)
# or on spawning a live `claude` / `agent` worker. Fast, deterministic, no LLM
# cost.

set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

python3 - "$HERE/.." <<'PY'
import contextlib, importlib.util, io, json, multiprocessing, os, shutil
import subprocess, sys, tempfile
from pathlib import Path

run_dir = Path(sys.argv[1]).resolve()
repo_root = run_dir.parent.parent.parent
spec = importlib.util.spec_from_file_location("trun", run_dir / "run.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
sys.modules["trun"] = m

# The in-process pool forks so it inherits this importlib-loaded module; a
# spawn child could not re-import the module by the name "trun".
if sys.platform == "darwin":
    try:
        multiprocessing.set_start_method("fork", force=True)
    except RuntimeError:
        pass

fails = []
def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond: fails.append(msg)

def run_out(rows):
    """Build a minimal deployed-mode output dict from (query, expected, precise_n, runs) tuples."""
    results = [{"query": q, "expected_skill": e, "precise_triggers": p, "runs": n,
                "precise_pass": p / n >= 0.5} for q, e, p, n in rows]
    return {"mode": "deployed", "results": results}

def write_baseline(out):
    d = Path(tempfile.mkdtemp())
    (d / "results.json").write_text(json.dumps(out))
    return d

# --- baseline captures a passing state; current drops one query below threshold
base = run_out([("a", "task", 3, 3), ("b", "task_fix", 2, 3), ("c", "task_audit", 0, 3)])
cur  = run_out([("a", "task", 3, 3), ("b", "task_fix", 1, 3), ("c", "task_audit", 0, 3)])
bp = write_baseline(base)
cmp = m.compare_to_baseline(cur, bp)
check(len(cmp["regressions"]) == 1 and cmp["regressions"][0]["query"] == "b",
      "regression: a query crossing pass->fail is flagged")
check(cmp["regressions"][0]["baseline_precise"] == 2 and cmp["regressions"][0]["current_precise"] == 1,
      "regression: carries baseline and current trigger counts")

# --- a flip that stays above threshold is NOT a regression (noise discrimination)
base2 = run_out([("a", "task", 3, 3)])
cur2  = run_out([("a", "task", 2, 3)])
cmp2 = m.compare_to_baseline(cur2, write_baseline(base2))
check(not cmp2["regressions"], "no regression: 3/3 -> 2/3 stays passing, not flagged")

# --- recovery is reported as an improvement
base3 = run_out([("a", "task", 1, 3)])
cur3  = run_out([("a", "task", 2, 3)])
cmp3 = m.compare_to_baseline(cur3, write_baseline(base3))
check(len(cmp3["improvements"]) == 1, "improvement: a query crossing fail->pass is flagged")

# --- self-compare shows no movement
cmp4 = m.compare_to_baseline(base, bp)
check(not cmp4["regressions"] and not cmp4["improvements"], "self-compare: zero movement")

# --- a baseline given as the results.json file works like the directory form
cmp5 = m.compare_to_baseline(cur, bp / "results.json")
check(len(cmp5["regressions"]) == 1, "baseline path accepts the results.json file directly")

# --- differing cohorts compare on the shared queries without crashing
big = run_out([("a", "task", 3, 3), ("b", "task_fix", 3, 3), ("new", "task", 3, 3)])
cmp6 = m.compare_to_baseline(big, bp)
check(cmp6["shared_queries"] == 2 and cmp6["only_in_current"] == ["new"],
      "cohort mismatch: shared set computed, extra query reported not crashed")

# --- the pure function never mutates its input
before = json.dumps(cur, sort_keys=True)
m.compare_to_baseline(cur, bp)
check(json.dumps(cur, sort_keys=True) == before, "compare_to_baseline leaves current output unmutated")

# --- mode selection: unavailable skill fails loudly (no score)

SCORE_KEYS = ("accuracy", "recall", "precise_passed", "family_passed",
              "precise_triggers", "passed")

def has_score_fields(path: Path) -> bool:
    if not path.is_file():
        return False
    try:
        data = json.loads(path.read_text())
    except json.JSONDecodeError:
        return False
    blob = json.dumps(data)
    if any(k in data or k in data.get("summary", {}) for k in SCORE_KEYS):
        return True
    # also catch nested result rows carrying precise/family trigger counts
    for r in data.get("results", []) if isinstance(data.get("results"), list) else []:
        if any(k in r for k in SCORE_KEYS):
            return True
    return "accuracy" in blob or "recall" in blob

def stage_home(*roots):
    home = Path(tempfile.mkdtemp())
    for root in roots or (".claude",):
        (home / root / "skills").mkdir(parents=True, exist_ok=True)
    return home

def stage_skill(root: Path, name: str = "demo",
                description: str = "demo skill for hermetic mode tests") -> Path:
    skill = root / name
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: {description}\n---\n\n# {name}\n"
    )
    return skill

def deploy_skill(home: Path, root: str, source: Path,
                 description: str | None = None) -> Path:
    dest = home / root / "skills" / source.name
    dest.mkdir(parents=True)
    text = source.joinpath("SKILL.md").read_text()
    if description is not None:
        lines = []
        for line in text.splitlines():
            lines.append(f"description: {description}" if line.startswith("description:") else line)
        text = "\n".join(lines) + "\n"
    (dest / "SKILL.md").write_text(text)
    return dest

def stage_eval_set(entries=None):
    d = Path(tempfile.mkdtemp())
    p = d / "demo.json"
    entries = entries or [{"query": "do the demo thing", "expected_skill": "demo"}]
    p.write_text(json.dumps(entries))
    return p

calls = {"uuid": 0, "deployed": 0}
DEPLOYED_STUB_SENTINEL = "SENTINEL_DEPLOYED_STUB_NO_SCORE"

def stub_uuid(*_a, **_k):
    calls["uuid"] += 1
    return {"mode": "uuid_fallback", "summary": {}}

def stub_deployed(*_a, **_k):
    calls["deployed"] += 1
    # Raise before main writes results.json: a normal return would need
    # precise/family summary fields for the deployed print/exit path.
    raise RuntimeError(DEPLOYED_STUB_SENTINEL)

def run_main(argv, home: Path):
    """Invoke main() under a staged HOME with mode runners stubbed."""
    old_argv, old_home = sys.argv, os.environ.get("HOME")
    old_uuid, old_dep = m.run_uuid_fallback, m.run_deployed_mode
    m.run_uuid_fallback = stub_uuid
    m.run_deployed_mode = stub_deployed
    # hermetic: never require a real worker binary for the force-uuid path
    old_which = shutil.which
    shutil.which = lambda *_a, **_k: "/usr/bin/true"
    sys.argv = ["run.py", *argv]
    os.environ["HOME"] = str(home)
    err = io.StringIO()
    try:
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            rc = m.main()
    finally:
        sys.argv = old_argv
        m.run_uuid_fallback = old_uuid
        m.run_deployed_mode = old_dep
        shutil.which = old_which
        if old_home is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = old_home
    return rc, err.getvalue()

def run_live(argv, home: Path, extra_env=None):
    """Invoke main() under a staged HOME with the real deployed worker path.

    Every inherited EVAL_DEEPSEEK_* variable is cleared before the case's own
    values are applied and restored afterwards, so a deterministic deepseek
    case never depends on the host gateway or an inherited provider setting.
    """
    old_argv, old_home = sys.argv, os.environ.get("HOME")
    saved = {}
    for key in [k for k in os.environ if k.startswith("EVAL_DEEPSEEK_")]:
        saved[key] = os.environ.pop(key)
    for key, value in (extra_env or {}).items():
        if key not in saved:
            saved[key] = os.environ.get(key)
        os.environ[key] = value
    sys.argv = ["run.py", *argv]
    os.environ["HOME"] = str(home)
    err = io.StringIO()
    try:
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            rc = m.main()
    finally:
        sys.argv = old_argv
        if old_home is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = old_home
        for key, value in saved.items():
            os.environ.pop(key, None)
            if value is not None:
                os.environ[key] = value
    return rc, err.getvalue()

# --- has_score_fields detects a real score (fail-branch control)
scored = Path(tempfile.mkdtemp()) / "results.json"
scored.write_text(json.dumps({"summary": {"precise_passed": 1}}))
check(has_score_fields(scored),
      "has_score_fields: detects precise_passed in summary")
check(not has_score_fields(Path(tempfile.mkdtemp()) / "missing.json"),
      "has_score_fields: missing file is not scored")

eval_set = stage_eval_set()
skill_src = stage_skill(Path(tempfile.mkdtemp()))

# (1) unavailable without --force-uuid → named failure, no score
home1 = stage_home(".claude")
results1 = Path(tempfile.mkdtemp()) / "out"
calls["uuid"] = calls["deployed"] = 0
rc1, err1 = run_main(
    ["--vendor", "claude", "--eval-set", str(eval_set), "--skill", "demo",
     "--skill-path", str(skill_src), "--results-dir", str(results1)],
    home1,
)
check(rc1 != 0, "unavailable: exits non-zero without --force-uuid")
check("unavailable" in err1.lower() and "demo" in err1,
      "unavailable: stderr names the unavailability and the skill")
check(not results1.exists(),
      "unavailable: creates no results directory")
check(calls["uuid"] == 0 and calls["deployed"] == 0,
      "unavailable: neither mode runner is called")

# (2) --force-uuid → uuid stub reached, no scored results.json
home2 = stage_home(".claude")
results2 = Path(tempfile.mkdtemp()) / "out"
calls["uuid"] = calls["deployed"] = 0
rc2, _err2 = run_main(
    ["--vendor", "claude", "--eval-set", str(eval_set), "--skill", "demo",
     "--skill-path", str(skill_src), "--results-dir", str(results2),
     "--force-uuid"],
    home2,
)
check(calls["uuid"] == 1, "force-uuid: records a run_uuid_fallback call")
check(calls["deployed"] == 0, "force-uuid: does not call run_deployed_mode")
check(not has_score_fields(results2 / "results.json"),
      "force-uuid: stubbed run leaves no scored results.json")
# Stubbed uuid payload has an empty summary; main treats missing passed/total
# as 0==0, so do not assert exit 0. Exit 2 is the preflight/unavailable path.
check(rc2 != 2, "force-uuid: stubbed uuid path is not a preflight failure")
uuid_record = json.loads((results2 / "results.json").read_text())
check(uuid_record.get("worker_effort") == "",
      "force-uuid: results.json records the empty worker_effort the uuid path applies")
check("\neffort:         <inherit>\n" in (results2 / "run.log").read_text(),
      "force-uuid: run.log names the same empty effort as results.json")
check(uuid_record.get("worker_model") == "opus",
      "force-uuid: results.json still records the resolved worker_model")

# (3) skill present under staged HOME → deployed stub reached
home3 = stage_home(".claude")
deployed = home3 / ".claude" / "skills" / "demo"
deployed.mkdir(parents=True)
(deployed / "SKILL.md").write_text(skill_src.joinpath("SKILL.md").read_text())
results3 = Path(tempfile.mkdtemp()) / "out"
calls["uuid"] = calls["deployed"] = 0
rc3, err3 = run_main(
    ["--vendor", "claude", "--eval-set", str(eval_set), "--skill", "demo",
     "--skill-path", str(skill_src), "--results-dir", str(results3)],
    home3,
)
check(calls["deployed"] == 1, "deployed: records a run_deployed_mode call")
check(calls["uuid"] == 0, "deployed: does not call run_uuid_fallback")
check(rc3 == 1 and DEPLOYED_STUB_SENTINEL in err3,
      "deployed: stub exits via sentinel before scoring")
check(not has_score_fields(results3 / "results.json"),
      "deployed: stubbed run leaves no scored results.json")

# (4) --force-uuid without a resolvable skill source → fail before results dir
home4 = stage_home(".claude")
results4 = Path(tempfile.mkdtemp()) / "out"
calls["uuid"] = calls["deployed"] = 0
rc4, err4 = run_main(
    ["--vendor", "claude", "--eval-set", str(eval_set), "--skill", "demo_no_default_path",
     "--results-dir", str(results4), "--force-uuid"],
    home4,
)
check(rc4 != 0, "force-uuid no-path: exits non-zero")
check("requires a skill source path" in err4,
      "force-uuid no-path: names the missing source path")
check("plugins/*/skills/" in err4,
      "force-uuid no-path: names the plugins/*/skills default")
check(not results4.exists(),
      "force-uuid no-path: creates no results directory")
check(calls["uuid"] == 0 and calls["deployed"] == 0,
      "force-uuid no-path: neither mode runner is called")

# --- hermetic per-vendor deployed worker path ------------------------------
#
# Test Integrity: the case that used to assert "an explicit --vendor cursor
# stops with an error before either mode runs" is superseded behaviour. The
# **Vendor parity** decision recorded in
# tasks/archive/tests_trigger-evals-cursor-vendor.md made Cursor a supported vendor, so
# the Cursor cases below replace it.

STUB = r'''#!/usr/bin/env python3
import json, os, pathlib, sys, time

argv = sys.argv[1:]
cursor = len(argv) > 1 and argv[1] == "--output-format"
deepseek = bool(argv) and argv[0] == "run"
query = argv[-1] if (cursor or deepseek) else (argv[1] if len(argv) > 1 else "")
home = os.environ.get("HOME", "")
xdg_config = os.environ.get("XDG_CONFIG_HOME", "")
native = home + ("/.cursor/skills/demo/SKILL.md" if cursor else "/.claude/skills/demo/SKILL.md")
compat = home + "/.claude/skills/demo/SKILL.md"
log = os.environ.get("STUB_LOG")
if log:
    skills_root = pathlib.Path(xdg_config, "opencode", "skills") if xdg_config else None
    skills = sorted(
        p.name for p in skills_root.iterdir() if p.is_dir()
    ) if skills_root is not None and skills_root.is_dir() else []
    with open(log, "a") as fh:
        fh.write(json.dumps({
            "argv": argv,
            "cwd": os.getcwd(),
            "home": home,
            "xdg_config": xdg_config,
            "opencode_env": sorted(
                k for k in os.environ
                if k == "OPENCODE" or k.startswith("OPENCODE_")
            ),
            "config_exists": bool(xdg_config) and pathlib.Path(
                xdg_config, "opencode", "opencode.json").is_file(),
            "skill_exists": bool(xdg_config) and pathlib.Path(
                xdg_config, "opencode", "skills", "demo", "SKILL.md").is_file(),
            "skills": skills,
        }) + "\n")

def emit(obj):
    print(json.dumps(obj), flush=True)

def claude_tool(name, payload):
    emit({"type": "stream_event", "event": {"type": "content_block_start", "content_block": {"type": "tool_use", "name": name}}})
    emit({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "input_json_delta", "partial_json": json.dumps(payload)}}})
    emit({"type": "stream_event", "event": {"type": "content_block_stop"}})
    emit({"type": "result", "is_error": False})

def cursor_tool(kind, args):
    emit({"type": "tool_call", "subtype": "started", "tool_call": {kind: {"args": args}}})
    emit({"type": "tool_call", "subtype": "completed", "tool_call": {kind: {"args": args, "result": {"success": {}}}}})
    emit({"type": "result", "subtype": "success", "is_error": False})

def deepseek_tool(tool, payload):
    emit({"type": "tool_use", "part": {
        "tool": tool,
        "state": {"status": "completed", "input": payload, "output": ""},
    }})

def deepseek_skill_file():
    return str(pathlib.Path(xdg_config, "opencode", "skills", "demo", "SKILL.md"))

if query == "load":
    if deepseek:
        deepseek_tool("skill", {"id": "demo"})
    elif cursor:
        cursor_tool("readToolCall", {"path": native})
    else:
        claude_tool("Skill", {"skill": "demo"})
elif query == "read":
    if deepseek:
        deepseek_tool("read", {"path": deepseek_skill_file()})
    elif cursor:
        cursor_tool("readToolCall", {"path": native})
    else:
        claude_tool("Read", {"file_path": native})
elif query == "compat":
    if deepseek:
        deepseek_tool("read", {"path": deepseek_skill_file()})
    elif cursor:
        cursor_tool("readToolCall", {"path": compat})
    else:
        claude_tool("Read", {"file_path": compat})
elif query == "other":
    if deepseek:
        deepseek_tool("read", {"path": "/tmp/other/file.py"})
    elif cursor:
        cursor_tool("readToolCall", {"path": "/tmp/other/file.py"})
    else:
        claude_tool("Read", {"file_path": "/tmp/other/file.py"})
elif query == "shell":
    if deepseek:
        deepseek_tool("shell", {"command": "true"})
    elif cursor:
        cursor_tool("shellToolCall", {"command": "true"})
    else:
        claude_tool("Bash", {"command": "true"})
elif query == "no_tool":
    if deepseek:
        emit({"type": "step_finish", "part": {"reason": "stop"}})
    else:
        emit({"type": "result", "subtype": "success", "is_error": False})
elif query == "result_error":
    if deepseek:
        emit({"type": "error", "error": "provider failure"})
    else:
        emit({"type": "result", "subtype": "success", "is_error": True})
    sys.exit(0)
elif query == "exit_nonzero":
    sys.exit(3)
elif query == "timeout":
    time.sleep(5)
    if deepseek:
        deepseek_tool("skill", {"id": "demo"})
elif query == "escape":
    path = os.environ.get("STUB_ESCAPE_PATH")
    if path:
        with open(path, "w") as fh:
            fh.write("escaped\n")
    emit({"type": "result", "is_error": False})
else:
    if deepseek:
        emit({"type": "step_finish", "part": {"reason": "stop"}})
    else:
        emit({"type": "result", "is_error": False})
'''

stub_dir = Path(tempfile.mkdtemp())
stub_path = stub_dir / "stub_worker.py"
stub_path.write_text(STUB)
stub_path.chmod(0o755)

HERMETIC = [
    {"query": "load", "expected_skill": "demo"},
    {"query": "read", "expected_skill": "demo"},
    {"query": "compat", "expected_skill": "demo"},
    {"query": "other", "expected_skill": None},
    {"query": "shell", "expected_skill": None},
    {"query": "no_tool", "expected_skill": None},
    {"query": "result_error", "expected_skill": None},
    {"query": "exit_nonzero", "expected_skill": None},
]
hermetic_set = stage_eval_set(HERMETIC)
hermetic_single = stage_eval_set([{"query": "load", "expected_skill": "demo"}])
hermetic_src = stage_skill(Path(tempfile.mkdtemp()))

def run_hermetic(vendor_name, root: str, extra_env=None):
    home = stage_home(root)
    deploy_skill(home, root, hermetic_src)
    results = Path(tempfile.mkdtemp()) / "out"
    log = Path(tempfile.mkdtemp()) / "stub.log"
    env = {"STUB_LOG": str(log)}
    env.update(extra_env or {})
    argv = ["--eval-set", str(hermetic_set),
            "--skill", "demo", "--skill-path", str(hermetic_src),
            "--results-dir", str(results), "--worker-bin", str(stub_path),
            "--runs-per-query", "1"]
    if vendor_name is not None:
        argv = ["--vendor", vendor_name, *argv]
    rc, err = run_live(argv, home, env)
    return home, results, log, rc, err

DEEPSEEK_ENV = {
    "EVAL_DEEPSEEK_BASE_URL": "https://provider-a.example/v1",
    "EVAL_DEEPSEEK_API_KEY": "placeholder-key",
    "EVAL_DEEPSEEK_MODEL": "deepseek-v41-flash-high",
}

for vendor_name, root, model, effort in (
    ("claude", ".claude", "opus", "high"),
    ("cursor", ".cursor", "auto", ""),
    (None, ".config/opencode", "deepseek/deepseek-v41-flash-high", ""),
):
    is_deepseek = vendor_name is None
    display = "deepseek" if is_deepseek else vendor_name
    home, results, log, rc, err = run_hermetic(
        vendor_name, root,
        {**DEEPSEEK_ENV,
         "OPENCODE_HOST_SENTINEL": "host-state",
         "OPENCODE_SESSION_ID": "host-session",
         "OPENCODE_CLIENT": "host-client",
         "OPENCODE_CONFIG": "/host/opencode.json",
         "OPENCODE_DISABLE_AUTOUPDATE": "0"} if is_deepseek else None,
    )
    data = json.loads((results / "results.json").read_text())
    by_query = {r["query"]: r["triggered_skill_per_run"][0] for r in data["results"]}
    run_log = (results / "run.log").read_text()

    check(data["vendor"] == display,
          f"{display}: results.json carries its vendor")
    check(data["worker_model"] == model,
          f"{display}: results.json carries its worker model")
    check(data.get("worker_effort") == effort,
          f"{display}: results.json carries its resolved worker_effort {effort!r}")
    check(bool(data.get("provider_identity")),
          f"{display}: results.json records the provider identity")
    check(f"effort:         {effort or '<inherit>'}" in run_log,
          f"{display}: run.log names the worker effort")
    check(f"provider_identity: {data.get('provider_identity')}" in run_log,
          f"{display}: run.log records the same provider identity")
    check(f"{root}/skills/demo" in run_log,
          f"{display}: the deployed-mode line names {root}/skills/demo")
    check(f"workers:        {m.vendor.default_parallel_workers(display)}" in run_log,
          f"{display}: --workers defaults to the resolved per-vendor default")

    check(by_query["load"] == "demo",
          f"{display}: a skill load records demo")
    check(by_query["read"] == "demo",
          f"{display}: a read of the native SKILL.md records demo")
    check(by_query["compat"] == "demo",
          f"{display}: a read of the compatibility SKILL.md records demo")
    check(by_query["other"] is None,
          f"{display}: a first read of another path records no skill")
    check(by_query["shell"] is None,
          f"{display}: a first shell call records no skill")
    check(by_query["no_tool"] is None,
          f"{display}: a clean exit with no tool call records no skill")
    check(by_query["result_error"] == m.WORKER_FAILED,
          f"{display}: an error result or event records a failed worker")
    check(by_query["exit_nonzero"] == m.WORKER_FAILED,
          f"{display}: a non-zero exit before any tool records a failed worker")

    lines = [json.loads(line) for line in log.read_text().splitlines() if line.strip()]
    cwds = [Path(entry["cwd"]).resolve() for entry in lines]
    check(len(cwds) == len(set(cwds)),
          f"{display}: every worker has its own directory")
    check(all(repo_root != cwd and repo_root not in cwd.parents for cwd in cwds),
          f"{display}: every worker directory lies outside the checkout")
    check(all(not cwd.exists() for cwd in cwds),
          f"{display}: every worker directory is gone after the run")
    check(all(
        not any(flag in entry["argv"] for flag in ("--permission-mode", "--force", "--yolo"))
        for entry in lines
    ), f"{display}: no argv carries a permission override")
    if is_deepseek:
        homes = [Path(entry["home"]).resolve() for entry in lines]
        check(all(home != Path.home().resolve() for home in homes),
              "deepseek: every worker runs under a fresh scratch home")
        check(all(not home.exists() for home in homes),
              "deepseek: every scratch home is gone after the run")
        check(all(entry["config_exists"] and entry["skill_exists"] for entry in lines),
              "deepseek: scratch home holds the provider config and deployed skill copy")
        host_only = {"OPENCODE_HOST_SENTINEL", "OPENCODE_SESSION_ID",
                     "OPENCODE_CLIENT", "OPENCODE_CONFIG"}
        check(all(not (host_only & set(entry["opencode_env"])) for entry in lines),
              "deepseek: host OPENCODE session/client/config state is stripped from the worker env")
        check(all(
            {"OPENCODE_DISABLE_AUTOUPDATE", "OPENCODE_DISABLE_CLAUDE_CODE",
             "OPENCODE_DISABLE_MODELS_FETCH"} <= set(entry["opencode_env"])
            and "OPENCODE_DISABLE_AUTOUPDATE=0" not in entry["opencode_env"]
            for entry in lines
        ), "deepseek: worker env carries the disable flags, not host values")
        check(bool(lines) and all(
            "--standalone" in entry["argv"] and "--format" in entry["argv"]
            and entry["argv"][entry["argv"].index("--format") + 1] == "json"
            and "--model" in entry["argv"]
            and entry["argv"][entry["argv"].index("--model") + 1]
            == "deepseek/deepseek-v41-flash-high"
            for entry in lines
        ), "deepseek: worker argv carries --standalone, --format json, and the resolved model")
    if display == "claude":
        check(bool(lines) and all(
            "--effort" in entry["argv"]
            and entry["argv"][entry["argv"].index("--effort") + 1] == "high"
            for entry in lines
        ), "claude: every deployed worker argv carries --effort high")
        check(bool(lines) and all(
            "--model" in entry["argv"]
            and entry["argv"][entry["argv"].index("--model") + 1] == "opus"
            for entry in lines
        ), "claude: every deployed worker argv carries --model opus")
    else:
        check(all("--effort" not in entry["argv"] for entry in lines),
              "cursor: no deployed worker argv carries --effort")
    if vendor_name == "cursor":
        ok = True
        for entry in lines:
            argv = entry["argv"]
            if "--output-format" not in argv or argv[argv.index("--output-format") + 1] != "stream-json":
                ok = False
            if "--trust" not in argv:
                ok = False
            if "--workspace" not in argv or argv[argv.index("--workspace") + 1] != entry["cwd"]:
                ok = False
        check(ok, "cursor: argv carries stream-json, --trust, and --workspace <worker dir>")

# --- Cursor drift warning over every skill root ----------------------------
drift_home = stage_home(".cursor", ".claude")
deploy_skill(drift_home, ".cursor", hermetic_src)
deploy_skill(drift_home, ".claude", hermetic_src,
             description="a different description")
drift_results = Path(tempfile.mkdtemp()) / "out"
drift_log = Path(tempfile.mkdtemp()) / "stub.log"
drift_rc, _drift_err = run_live(
    ["--vendor", "cursor", "--eval-set", str(hermetic_set), "--skill", "demo",
     "--skill-path", str(hermetic_src), "--results-dir", str(drift_results),
     "--worker-bin", str(stub_path), "--runs-per-query", "1"],
    drift_home,
    {"STUB_LOG": str(drift_log)},
)
drift_run_log = (drift_results / "run.log").read_text()
check("WARNING: deployed description differs from source" in drift_run_log,
      "cursor drift: warns about a differing copy")
check(".claude/skills/demo/SKILL.md" in drift_run_log,
      "cursor drift: names the differing compatibility copy")

# --- Cursor unavailability ignores a compatibility copy --------------------
missing_home = stage_home(".claude")
deploy_skill(missing_home, ".claude", hermetic_src)
missing_results = Path(tempfile.mkdtemp()) / "out"
missing_log = Path(tempfile.mkdtemp()) / "stub.log"
missing_rc, missing_err = run_live(
    ["--vendor", "cursor", "--eval-set", str(hermetic_set), "--skill", "demo",
     "--skill-path", str(hermetic_src), "--results-dir", str(missing_results),
     "--worker-bin", str(stub_path)],
    missing_home,
    {"STUB_LOG": str(missing_log)},
)
check(missing_rc != 0 and "unavailable" in missing_err.lower(),
      "cursor unavailable: exits non-zero naming the unavailability")
check(not (missing_results / "results.json").is_file(),
      "cursor unavailable: writes no scored results.json")
check(not missing_log.exists() or missing_log.read_text() == "",
      "cursor unavailable: starts no worker")

# --- Cursor rejects --force-uuid before any worker -------------------------
uuid_home = stage_home(".cursor")
deploy_skill(uuid_home, ".cursor", hermetic_src)
uuid_results = Path(tempfile.mkdtemp()) / "out"
uuid_log = Path(tempfile.mkdtemp()) / "stub.log"
uuid_rc, uuid_err = run_live(
    ["--vendor", "cursor", "--eval-set", str(hermetic_set), "--skill", "demo",
     "--skill-path", str(hermetic_src), "--results-dir", str(uuid_results),
     "--worker-bin", str(stub_path), "--force-uuid"],
    uuid_home,
    {"STUB_LOG": str(uuid_log)},
)
check(uuid_rc != 0 and "Claude-only" in uuid_err and "UUID-proxy" in uuid_err,
      "cursor --force-uuid: exits non-zero naming the UUID proxy as Claude-only")
check(not uuid_log.exists() or uuid_log.read_text() == "",
      "cursor --force-uuid: starts no worker")

# --- DeepSeek drift warning over its native deployed root ------------------
deepseek_drift_home = stage_home(".config/opencode")
deploy_skill(deepseek_drift_home, ".config/opencode", hermetic_src,
             description="a different description")
deepseek_drift_results = Path(tempfile.mkdtemp()) / "out"
deepseek_drift_log = Path(tempfile.mkdtemp()) / "stub.log"
run_live(
    ["--eval-set", str(hermetic_single), "--skill", "demo",
     "--skill-path", str(hermetic_src), "--results-dir",
     str(deepseek_drift_results), "--worker-bin", str(stub_path),
     "--runs-per-query", "1"],
    deepseek_drift_home,
    {"STUB_LOG": str(deepseek_drift_log), **DEEPSEEK_ENV},
)
deepseek_drift_run_log = (deepseek_drift_results / "run.log").read_text()
check("WARNING: deployed description differs from source" in deepseek_drift_run_log,
      "deepseek drift: warns about a differing deployed copy")
check(".config/opencode/skills/demo/SKILL.md" in deepseek_drift_run_log,
      "deepseek drift: names the native OpenCode copy")

# --- DeepSeek scratch staging copies every deployed family skill -----------
multi_home = stage_home(".config/opencode")
deploy_skill(multi_home, ".config/opencode", hermetic_src)
sibling_src = stage_skill(Path(tempfile.mkdtemp()), name="demo_sibling")
deploy_skill(multi_home, ".config/opencode", sibling_src)
multi_results = Path(tempfile.mkdtemp()) / "out"
multi_log = Path(tempfile.mkdtemp()) / "stub.log"
multi_rc, _multi_err = run_live(
    ["--eval-set", str(hermetic_single), "--skill", "demo",
     "--skill-path", str(hermetic_src), "--family", "demo,demo_sibling",
     "--results-dir", str(multi_results), "--worker-bin", str(stub_path),
     "--runs-per-query", "1"],
    multi_home,
    {"STUB_LOG": str(multi_log), **DEEPSEEK_ENV},
)
multi_entries = [
    json.loads(line) for line in multi_log.read_text().splitlines() if line.strip()
]
check(bool(multi_entries) and all(
    "demo" in entry["skills"] and "demo_sibling" in entry["skills"]
    for entry in multi_entries
), "deepseek multi-skill: scratch home stages every deployed family skill")

# --- DeepSeek unavailability, --force-uuid refusal, and timeout ------------
deepseek_missing_home = stage_home(".config/opencode")
deepseek_missing_results = Path(tempfile.mkdtemp()) / "out"
deepseek_missing_log = Path(tempfile.mkdtemp()) / "stub.log"
deepseek_missing_rc, deepseek_missing_err = run_live(
    ["--eval-set", str(hermetic_set), "--skill", "demo",
     "--skill-path", str(hermetic_src), "--results-dir",
     str(deepseek_missing_results), "--worker-bin", str(stub_path)],
    deepseek_missing_home,
    {"STUB_LOG": str(deepseek_missing_log), **DEEPSEEK_ENV},
)
check(deepseek_missing_rc != 0 and "unavailable" in deepseek_missing_err.lower(),
      "deepseek unavailable: exits non-zero naming the unavailability")
check("OpenCode root" in deepseek_missing_err
      and ".config/opencode/skills" in deepseek_missing_err,
      "deepseek unavailable: names the OpenCode skill root")
check("Claude-only" in deepseek_missing_err
      and "UUID-proxy" in deepseek_missing_err,
      "deepseek unavailable: names the Claude-only UUID proxy")
check(not (deepseek_missing_results / "results.json").is_file(),
      "deepseek unavailable: writes no scored results.json")
check(not deepseek_missing_log.exists() or deepseek_missing_log.read_text() == "",
      "deepseek unavailable: starts no worker")

deepseek_uuid_home = stage_home(".config/opencode")
deploy_skill(deepseek_uuid_home, ".config/opencode", hermetic_src)
deepseek_uuid_results = Path(tempfile.mkdtemp()) / "out"
deepseek_uuid_log = Path(tempfile.mkdtemp()) / "stub.log"
deepseek_uuid_rc, deepseek_uuid_err = run_live(
    ["--eval-set", str(hermetic_set), "--skill", "demo",
     "--skill-path", str(hermetic_src), "--results-dir",
     str(deepseek_uuid_results), "--worker-bin", str(stub_path),
     "--force-uuid"],
    deepseek_uuid_home,
    {"STUB_LOG": str(deepseek_uuid_log), **DEEPSEEK_ENV},
)
check(deepseek_uuid_rc != 0 and "Claude-only" in deepseek_uuid_err
      and "UUID-proxy" in deepseek_uuid_err,
      "deepseek --force-uuid: exits non-zero naming the UUID proxy as Claude-only")
check(not deepseek_uuid_log.exists() or deepseek_uuid_log.read_text() == "",
      "deepseek --force-uuid: starts no worker")

deepseek_timeout_home = stage_home(".config/opencode")
deploy_skill(deepseek_timeout_home, ".config/opencode", hermetic_src)
deepseek_timeout_results = Path(tempfile.mkdtemp()) / "out"
deepseek_timeout_log = Path(tempfile.mkdtemp()) / "stub.log"
deepseek_timeout_eval = stage_eval_set([{"query": "timeout", "expected_skill": None}])
deepseek_timeout_rc, deepseek_timeout_err = run_live(
    ["--eval-set", str(deepseek_timeout_eval), "--skill", "demo",
     "--skill-path", str(hermetic_src), "--results-dir",
     str(deepseek_timeout_results), "--worker-bin", str(stub_path),
     "--runs-per-query", "1", "--timeout", "1"],
    deepseek_timeout_home,
    {"STUB_LOG": str(deepseek_timeout_log), **DEEPSEEK_ENV},
)
deepseek_timeout_data = json.loads(
    (deepseek_timeout_results / "results.json").read_text())
deepseek_timeout_runs = deepseek_timeout_data["results"][0]["triggered_skill_per_run"]
check(deepseek_timeout_runs == [m.WORKER_FAILED],
      "deepseek timeout: a worker that outlives the timeout records a failed worker")

# --- DeepSeek provider-config refusal --------------------------------------
#
# The case leaves EVAL_DEEPSEEK_BASE_URL and EVAL_DEEPSEEK_API_KEY unset so the
# missing-variable refusal is exercised; hostile inherited values are cleared
# by run_live first, proving the refusal never depends on the host gateway.
deepseek_noconfig_home = stage_home(".config/opencode")
deploy_skill(deepseek_noconfig_home, ".config/opencode", hermetic_src)
deepseek_noconfig_results = Path(tempfile.mkdtemp()) / "out"
deepseek_noconfig_log = Path(tempfile.mkdtemp()) / "stub.log"
_saved_host = {
    key: os.environ.get(key)
    for key in ("EVAL_DEEPSEEK_BASE_URL", "EVAL_DEEPSEEK_API_KEY",
                "EVAL_DEEPSEEK_MODEL")
}
os.environ["EVAL_DEEPSEEK_BASE_URL"] = "https://host-gateway.example/v1"
os.environ["EVAL_DEEPSEEK_API_KEY"] = "host-key"
os.environ["EVAL_DEEPSEEK_MODEL"] = "host-model"
try:
    deepseek_noconfig_rc, deepseek_noconfig_msg = 0, ""
    try:
        deepseek_noconfig_rc, deepseek_noconfig_msg = run_live(
            ["--eval-set", str(hermetic_single), "--skill", "demo",
             "--skill-path", str(hermetic_src), "--results-dir",
             str(deepseek_noconfig_results), "--worker-bin", str(stub_path),
             "--runs-per-query", "1"],
            deepseek_noconfig_home,
            {"STUB_LOG": str(deepseek_noconfig_log)},
        )
    except SystemExit as exc:
        deepseek_noconfig_rc = 1
        deepseek_noconfig_msg = str(exc)
finally:
    for key, value in _saved_host.items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value
check(deepseek_noconfig_rc != 0
      and "EVAL_DEEPSEEK_BASE_URL" in deepseek_noconfig_msg
      and "EVAL_DEEPSEEK_API_KEY" in deepseek_noconfig_msg,
      "deepseek provider config: missing variables are refused by name")
check(not (deepseek_noconfig_results / "results.json").is_file(),
      "deepseek provider config: writes no scored results.json")
check(not deepseek_noconfig_log.exists()
      or deepseek_noconfig_log.read_text() == "",
      "deepseek provider config: starts no worker")

# --- DeepSeek cases are hermetic against host EVAL_DEEPSEEK_* settings ------
def deepseek_case_outcome():
    home = stage_home(".config/opencode")
    deploy_skill(home, ".config/opencode", hermetic_src)
    results = Path(tempfile.mkdtemp()) / "out"
    log = Path(tempfile.mkdtemp()) / "stub.log"
    rc, err = run_live(
        ["--eval-set", str(hermetic_single), "--skill", "demo",
         "--skill-path", str(hermetic_src), "--results-dir", str(results),
         "--worker-bin", str(stub_path), "--runs-per-query", "1"],
        home,
        {"STUB_LOG": str(log), **DEEPSEEK_ENV},
    )
    data = json.loads((results / "results.json").read_text())
    return (
        rc,
        data["vendor"],
        data["worker_model"],
        data["worker_effort"],
        data["provider_identity"],
        [r["triggered_skill_per_run"] for r in data["results"]],
    )

_saved_host = {
    key: os.environ.get(key)
    for key in ("EVAL_DEEPSEEK_BASE_URL", "EVAL_DEEPSEEK_API_KEY",
                "EVAL_DEEPSEEK_MODEL")
}
try:
    for key in _saved_host:
        os.environ.pop(key, None)
    unset_outcome = deepseek_case_outcome()
    os.environ["EVAL_DEEPSEEK_BASE_URL"] = "https://host-gateway.example/v1"
    os.environ["EVAL_DEEPSEEK_API_KEY"] = "host-key"
    os.environ["EVAL_DEEPSEEK_MODEL"] = "host-model"
    host_outcome = deepseek_case_outcome()
finally:
    for key, value in _saved_host.items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value
check(unset_outcome == host_outcome,
      "deepseek hermetic: the same case yields the same result with EVAL_DEEPSEEK_* unset and set to different values")
check("provider-a.example" in unset_outcome[4]
      and "host-gateway.example" not in unset_outcome[4]
      and unset_outcome[2] == "deepseek/deepseek-v41-flash-high",
      "deepseek hermetic: the fixed test provider and model win over host values")

# --- baseline vendor, model, and effort rule ------------------------------
#
# Every scenario that expects a comparison carries the run's worker_model in its
# baseline, and its worker_effort wherever the run's resolved effort is
# non-empty. MISSING leaves a field out of the baseline.
MISSING = object()

def baseline_run(current_vendor: str, baseline_vendor, worker_model=MISSING,
                 worker_effort=MISSING, provider_identity=MISSING):
    root = (".cursor" if current_vendor == "cursor"
            else ".config/opencode" if current_vendor == "deepseek"
            else ".claude")
    home = stage_home(root)
    deploy_skill(home, root, hermetic_src)
    base = {"mode": "deployed", "results": [
        {"query": "load", "expected_skill": "demo", "precise_triggers": 1,
         "runs": 1, "precise_pass": True}]}
    if baseline_vendor is not None:
        base["vendor"] = baseline_vendor
    if worker_model is not MISSING:
        base["worker_model"] = worker_model
    if worker_effort is not MISSING:
        base["worker_effort"] = worker_effort
    if provider_identity is not MISSING:
        base["provider_identity"] = provider_identity
    base_dir = write_baseline(base)
    results = Path(tempfile.mkdtemp()) / "out"
    log = Path(tempfile.mkdtemp()) / "stub.log"
    eval_path = stage_eval_set([{"query": "load", "expected_skill": "demo"}])
    env = {"STUB_LOG": str(log)}
    if current_vendor == "deepseek":
        env.update(DEEPSEEK_ENV)
    rc, err = run_live(
        ["--vendor", current_vendor, "--eval-set", str(eval_path),
         "--skill", "demo", "--skill-path", str(hermetic_src),
         "--results-dir", str(results), "--worker-bin", str(stub_path),
         "--runs-per-query", "1", "--baseline", str(base_dir)],
        home,
        env,
    )
    data = json.loads((results / "results.json").read_text())
    return rc, err, data

rc, err, data = baseline_run("cursor", "claude")
check(rc != 0 and "claude" in err and "cursor" in err,
      "baseline: a Cursor run given a Claude baseline exits non-zero naming both vendors")
check(data["vendor"] == "cursor" and "baseline_comparison" not in data,
      "baseline: the mismatched Cursor run keeps its vendor and no comparison")

rc, err, data = baseline_run("cursor", None)
check(rc != 0 and "claude" in err and "cursor" in err,
      "baseline: a missing vendor reads as claude and mismatches Cursor")
check(data["vendor"] == "cursor" and "baseline_comparison" not in data,
      "baseline: the missing-vendor Cursor run keeps its vendor and no comparison")

rc, err, data = baseline_run("claude", "cursor")
check(rc != 0 and "claude" in err and "cursor" in err,
      "baseline: a Claude run given a Cursor baseline exits non-zero naming both vendors")
check(data["vendor"] == "claude" and "baseline_comparison" not in data,
      "baseline: the mismatched Claude run keeps its vendor and no comparison")

rc, err, data = baseline_run("claude", None, worker_model="opus",
                             worker_effort="high")
check("baseline_comparison" in data,
      "baseline: a Claude run given a missing-vendor baseline compares")

rc, err, data = baseline_run("claude", "claude", worker_model="opus",
                             worker_effort="high")
check(rc == 0 and "baseline_comparison" in data,
      "baseline: a Claude baseline on the run's model and effort compares")

rc, err, data = baseline_run("claude", "claude", worker_model="sonnet",
                             worker_effort="high")
check(rc != 0 and "'sonnet'" in err and "'opus'" in err,
      "baseline: another worker_model exits non-zero naming both models")
check("baseline_comparison" not in data and data["worker_model"] == "opus",
      "baseline: the other-model run writes results with no comparison")

rc, err, data = baseline_run("claude", "claude", worker_model="opus",
                             worker_effort="medium")
check(rc != 0 and "'medium'" in err and "'high'" in err,
      "baseline: another worker_effort exits non-zero naming both efforts")
check("baseline_comparison" not in data and data["worker_effort"] == "high",
      "baseline: the other-effort run writes results with no comparison")

rc, err, data = baseline_run("claude", "claude", worker_effort="high")
check(rc != 0 and "'unknown'" in err and "'opus'" in err,
      "baseline: a missing worker_model reads as unknown, exits non-zero, and names both")
check("baseline_comparison" not in data,
      "baseline: the missing-model run writes results with no comparison")

rc, err, data = baseline_run("claude", "claude", worker_model="opus")
check(rc != 0 and "worker_effort ''" in err and "'high'" in err,
      "baseline: a missing worker_effort reads as empty and mismatches a high-effort run")

rc, err, data = baseline_run("cursor", "cursor", worker_model="auto")
check(rc == 0 and "baseline_comparison" in data,
      "baseline: a Cursor baseline with worker_model auto and no worker_effort compares")

# DeepSeek same-provider compares; a different provider identity or a
# cross-vendor baseline is refused naming both compared values.
_, _, ds_probe = baseline_run(
    "deepseek", "deepseek", worker_model="deepseek/deepseek-v41-flash-high",
    worker_effort="")
ds_identity = ds_probe.get("provider_identity")
check(bool(ds_identity) and "provider-a.example" in str(ds_identity),
      "deepseek baseline: results.json records the provider identity")
rc, err, data = baseline_run(
    "deepseek", "deepseek", worker_model="deepseek/deepseek-v41-flash-high",
    worker_effort="", provider_identity=ds_identity)
check(rc == 0 and "baseline_comparison" in data,
      "baseline: a same-vendor, same-provider deepseek baseline compares")
rc, err, data = baseline_run(
    "deepseek", "deepseek", worker_model="deepseek/deepseek-v41-flash-high",
    worker_effort="", provider_identity=ds_identity.replace(
        "provider-a.example", "provider-b.example"))
check(rc != 0 and "provider-a.example" in err and "provider-b.example" in err,
      "baseline: a different provider identity exits non-zero naming both identities")
check("baseline_comparison" not in data,
      "baseline: the different-provider deepseek run writes no comparison")
rc, err, data = baseline_run(
    "deepseek", "cursor", worker_model="deepseek/deepseek-v41-flash-high",
    worker_effort="", provider_identity=ds_identity)
check(rc != 0 and "deepseek" in err and "cursor" in err,
      "baseline: a deepseek run given a Cursor baseline exits non-zero naming both vendors")
check("baseline_comparison" not in data,
      "baseline: the cross-vendor deepseek run writes no comparison")

# --- escape guard: a worker writing into the checkout fails the run --------
escape_repo = Path(tempfile.mkdtemp())
(escape_repo / "tests" / "trigger_evals").mkdir(parents=True)
(escape_repo / "tests" / "lib").mkdir(parents=True)
for src, dest in (
    (run_dir / "run.py", escape_repo / "tests" / "trigger_evals" / "run.py"),
    (run_dir.parent / "lib" / "vendor.py", escape_repo / "tests" / "lib" / "vendor.py"),
    (run_dir.parent / "lib" / "micro_deploy.py", escape_repo / "tests" / "lib" / "micro_deploy.py"),
    (run_dir.parent / "lib" / "worker_io.py", escape_repo / "tests" / "lib" / "worker_io.py"),
):
    shutil.copy2(src, dest)
subprocess.run(["git", "init", "-q", str(escape_repo)], check=True)
subprocess.run(["git", "-C", str(escape_repo), "config", "user.email", "test@example.com"], check=True)
subprocess.run(["git", "-C", str(escape_repo), "config", "user.name", "Test"], check=True)
subprocess.run(["git", "-C", str(escape_repo), "add", "-A"], check=True)
subprocess.run(["git", "-C", str(escape_repo), "commit", "-q", "-m", "init"], check=True)

escape_home = stage_home(".claude")
deploy_skill(escape_home, ".claude", hermetic_src)
escape_results = Path(tempfile.mkdtemp()) / "out"
escape_log = Path(tempfile.mkdtemp()) / "stub.log"
escape_eval = stage_eval_set([{"query": "escape", "expected_skill": None}])
escape_file = escape_repo / "ESCAPE.txt"
env = os.environ.copy()
env["HOME"] = str(escape_home)
env["STUB_LOG"] = str(escape_log)
env["STUB_ESCAPE_PATH"] = str(escape_file)
escape_proc = subprocess.run(
    [sys.executable, str(escape_repo / "tests" / "trigger_evals" / "run.py"),
     "--vendor", "claude", "--eval-set", str(escape_eval), "--skill", "demo",
     "--skill-path", str(hermetic_src), "--results-dir", str(escape_results),
     "--worker-bin", str(stub_path), "--runs-per-query", "1"],
    capture_output=True, text=True, env=env,
)
check(escape_proc.returncode != 0,
      "escape guard: a worker write into the checkout fails the run")
check("ESCAPE.txt" in escape_proc.stderr,
      "escape guard: stderr names the changed path")
check(escape_file.is_file(),
      "escape guard: the stub really wrote into the checkout")

# --- hermetic git_review trigger-set schema check --------------------------
#
# Approach Route and register. requires every raw entry of the two-family
# set to carry an explicit expected_skill key and no should_trigger key, with
# both git_review and git_auto_review among the expected skills. The check
# reads the raw entries before run.py's normalize_eval_entry, so a
# should_trigger entry cannot slip through by being inferred instead.

def raw_set_error(path):
    """Return an error string when the raw set violates the schema, else None."""
    try:
        raw = json.loads(Path(path).read_text())
    except (OSError, json.JSONDecodeError) as exc:
        return f"cannot read the eval set: {exc}"
    if not isinstance(raw, list):
        return "the eval set is not a JSON array"
    seen = set()
    for i, entry in enumerate(raw):
        if "should_trigger" in entry:
            return f"entry {i} carries should_trigger, which the explicit form forbids"
        if "expected_skill" not in entry:
            return f"entry {i} lacks an explicit expected_skill key"
        if entry["expected_skill"] is not None:
            seen.add(entry["expected_skill"])
    for required in ("git_review", "git_auto_review"):
        if required not in seen:
            return f"the set never expects {required}"
    return None

git_set = run_dir / "git_review.json"
check(raw_set_error(git_set) is None,
      "git_review set: every raw entry carries expected_skill and no should_trigger")
check(git_set.is_file() and len(json.loads(git_set.read_text())) >= 1,
      "git_review set: the file exists and is non-empty")

mutated_dir = Path(tempfile.mkdtemp())
mutated = mutated_dir / "git_review.json"
raw_entries = json.loads(git_set.read_text())
raw_entries[0] = {"query": raw_entries[0]["query"], "should_trigger": True}
mutated.write_text(json.dumps(raw_entries))
check(raw_set_error(mutated) is not None,
      "git_review set: a should_trigger entry without expected_skill is rejected")

# --- the default source lookup finds a skill in any plugin, so family
#     auto-derivation covers the ai_dev families as well as wiki
task_src = m.default_skill_source("task")
check(task_src is not None and task_src.parent.parent.name == "ai_dev",
      "default source: finds the ai_dev task skill without --skill-path")
check(m.default_skill_source("wiki") is not None,
      "default source: still finds the knowledge_management wiki skill")
check(m.default_skill_source("no_such_skill_zz") is None,
      "default source: an unknown skill resolves to None")
task_family = m.auto_derive_family(task_src) if task_src else []
check("task" in task_family and "task_create" in task_family,
      "default source: task family auto-derives its task_* siblings")
review_src = m.default_skill_source("git_review")
review_family = m.auto_derive_family(review_src) if review_src else []
check("git_auto_review" in review_family and "git_review" in review_family,
      "default source: git_review family auto-derives git_auto_review")

print()
if fails:
    print(f"FAIL: {len(fails)} assertion(s) failed")
    sys.exit(1)
print("PASS: baseline regression detector + mode-selection + per-vendor worker guards")
PY
