#!/usr/bin/env python3
"""Coverage checks for the aggregate deterministic gate (tests/run_all.sh).

Run:

    python3 tests/lib/test_run_all_gate.py

The live checks compare the gate's `--list` output against the harness
directories, eval files, and tests/lib/test_* files on disk, so a harness that
joins the tree without joining the gate fails here. The synthetic checks stage
one scratch harness per entrypoint shape, each with its own eval file and
counter, and prove the declaration cases: a declared eval file runs only
through its entrypoint, an undeclared one is listed as a surface the gate runs,
an entrypoint-less harness runs the eval file its declaration names, and a
harness with an eval file and no declaration fails the gate by name.

The live checks always run the repository's own tests/run_all.sh. Set
RUN_ALL_GATE to point the synthetic checks at a copy of the gate, such as an
inverted-declaration copy used to prove the fail branch, and that override
governs only the scratch copies synthetic_listing and fail_closed_tree stage:

    RUN_ALL_GATE=/tmp/run_all-inverted.sh python3 tests/lib/test_run_all_gate.py
"""

from __future__ import annotations

import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass

THIS = pathlib.Path(__file__).resolve().parent
REPO_ROOT = THIS.parents[1]
TESTS = REPO_ROOT / "tests"
GATE = (TESTS / "run_all.sh").resolve()
SCRATCH_GATE = pathlib.Path(
    os.environ.get("RUN_ALL_GATE", str(GATE))
).resolve()
SELECTION_HELPER = (THIS / "surface_selection.py").resolve()

sys.path.insert(0, str(THIS))
import surface_selection  # noqa: E402

PASS = 0
FAIL = 0


def check(label: str, condition: bool) -> None:
    global PASS, FAIL
    if condition:
        PASS += 1
        print(f"  ok   {label}")
    else:
        FAIL += 1
        print(f"  FAIL {label}")


def disk_harnesses() -> list[str]:
    """Every immediate tests/ child the gate's discovery rule covers."""
    names = []
    for entry in sorted(TESTS.iterdir()):
        if not entry.is_dir() or entry.name == "lib":
            continue
        if (entry / "run_all.sh").is_file():
            names.append(entry.name)
        elif (entry / "script_tests" / "run.sh").is_file():
            names.append(entry.name)
        elif (entry / "evals" / "test_run.py").is_file():
            names.append(entry.name)
        elif (entry / "evals" / "test_grade.py").is_file():
            names.append(entry.name)
    return names


def disk_lib_files() -> list[str]:
    return sorted(
        path.relative_to(REPO_ROOT).as_posix()
        for path in THIS.glob("test_*")
        if path.is_file()
    )


def disk_eval_files() -> list[str]:
    return sorted(
        path.relative_to(REPO_ROOT).as_posix()
        for pattern in ("test_run.py", "test_grade.py")
        for path in TESTS.glob(f"*/evals/{pattern}")
        if path.is_file()
    )


def parse_listing(text: str) -> tuple[list[str], dict[str, list[str]]]:
    """Split the gate's `--list` output into entries and their files."""
    entries: list[str] = []
    files: dict[str, list[str]] = {}
    current = None
    for line in text.splitlines():
        if not line.strip():
            continue
        if line[0].isspace():
            if current is not None:
                files[current].append(line.strip())
            continue
        current = line.strip()
        entries.append(current)
        files.setdefault(current, [])
    return entries, files


def compare(label: str, expected: list[str], actual: list[str]) -> list[str]:
    """Name every member either side is missing."""
    problems = []
    for name in expected:
        if name not in actual:
            problems.append(f"{label}: missing {name}")
    for name in actual:
        if name not in expected:
            problems.append(f"{label}: unexpected {name}")
    return problems


def run_gate(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(GATE), *args],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
    )


def run_scratch_gate(
    root: pathlib.Path, *args: str
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", "tests/run_all.sh", *args],
        cwd=root,
        capture_output=True,
        text=True,
    )


SCRIPT_DIR = 'SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"\n'

COUNTER_EVAL = (
    "from pathlib import Path\n"
    "\n"
    "counter = Path(__file__).with_name('counter')\n"
    "with counter.open('a', encoding='utf-8') as handle:\n"
    "    handle.write('run\\n')\n"
)


@dataclass(frozen=True)
class Case:
    name: str
    label: str
    entrypoint: str | None
    declared: bool = True
    counter: bool = True
    executable: bool = False


# One scratch harness per entrypoint shape. A declared harness names its eval
# file in covered-by-entrypoint, so the gate must run the file only through
# the entrypoint. The comment and here-doc shapes invoke nothing, so their
# declarations stay empty and their eval files stay gate-run surfaces. A
# harness shaped only by its eval file has no entrypoint to cover it, so a
# declaration naming that file must not suppress the run either.
CASES = [
    Case(
        "launcher",
        "launcher options",
        SCRIPT_DIR
        + 'nice -n 10 python3 "$SCRIPT_DIR/evals/test_run.py"\n'
        + "exit 0\n",
    ),
    Case(
        "direct",
        "direct execution",
        SCRIPT_DIR + '"$SCRIPT_DIR/evals/test_run.py"\n' + "exit 0\n",
        executable=True,
    ),
    Case(
        "var_path",
        "a variable-held path",
        SCRIPT_DIR
        + 'SCRIPT="$SCRIPT_DIR/evals/test_run.py"\n'
        + 'python3 "$SCRIPT"\n'
        + "exit 0\n",
    ),
    Case(
        "xargs",
        "xargs",
        SCRIPT_DIR
        + 'printf \'%s\\n\' "$SCRIPT_DIR/evals/test_run.py" | xargs python3\n'
        + "exit 0\n",
    ),
    Case(
        "literal",
        "a literal interpreter invocation",
        SCRIPT_DIR + 'python3 "$SCRIPT_DIR/evals/test_run.py"\n' + "exit 0\n",
    ),
    Case(
        "variable",
        "an interpreter held in a variable",
        SCRIPT_DIR
        + "PYTHON=python3\n"
        + '"$PYTHON" "$SCRIPT_DIR/evals/test_run.py"\n'
        + "exit 0\n",
    ),
    Case(
        "loop",
        "a for loop over the file",
        SCRIPT_DIR
        + 'for f in "$SCRIPT_DIR"/evals/test_run.py; do python3 "$f"; done\n'
        + "exit 0\n",
    ),
    Case(
        "loop_multiline",
        "a for loop split across lines",
        SCRIPT_DIR
        + 'for f in "$SCRIPT_DIR"/evals/test_run.py\n'
        + "do\n"
        + '    python3 "$f"\n'
        + "done\n"
        + "exit 0\n",
    ),
    Case(
        "semicolon",
        "a name followed by a semicolon",
        SCRIPT_DIR + 'python3 "$SCRIPT_DIR/evals/test_run.py";\n' + "exit 0\n",
    ),
    Case(
        "arith_command",
        "an arithmetic command before a real invocation",
        SCRIPT_DIR
        + "shift=1\n"
        + "(( shift = 1 << 3 ))\n"
        + 'python3 "$SCRIPT_DIR/evals/test_run.py"\n'
        + "exit 0\n",
    ),
    Case(
        "arith_multiline",
        "an arithmetic expression continued across lines",
        SCRIPT_DIR
        + "shift=$((1 +\n"
        + "    2 << 3))\n"
        + 'python3 "$SCRIPT_DIR/evals/test_run.py"\n'
        + "exit 0\n",
    ),
    Case(
        "reserved_then",
        "an invocation behind then",
        SCRIPT_DIR
        + 'if [ -d . ]; then python3 "$SCRIPT_DIR/evals/test_run.py"; fi\n'
        + "exit 0\n",
    ),
    Case(
        "reserved_do",
        "an invocation behind do",
        SCRIPT_DIR
        + 'i=0; while [ "$i" -eq 0 ]; do i=1; '
        + 'python3 "$SCRIPT_DIR/evals/test_run.py"; done\n'
        + "exit 0\n",
    ),
    Case(
        "reserved_group",
        "an invocation inside a brace group",
        SCRIPT_DIR + '{ python3 "$SCRIPT_DIR/evals/test_run.py"; }\n' + "exit 0\n",
    ),
    Case(
        "reserved_bang",
        "an invocation behind a negation",
        SCRIPT_DIR + '! python3 "$SCRIPT_DIR/evals/test_run.py"\n' + "exit 0\n",
    ),
    Case(
        "comment",
        "a comment-only entrypoint",
        "# The unit tests live in evals/test_run.py and are not run here.\n"
        + "exit 0\n",
        declared=False,
        counter=False,
    ),
    Case(
        "heredoc",
        "a here-doc usage line",
        "cat <<'USAGE'\n"
        + 'python3 "$SCRIPT_DIR/evals/test_run.py"\n'
        + "USAGE\n"
        + "exit 0\n",
        declared=False,
        counter=False,
    ),
    Case(
        "eval_only",
        "an entrypoint-less harness",
        None,
    ),
]


def stage_case(tests: pathlib.Path, case: Case) -> None:
    harness = tests / case.name
    (harness / "evals").mkdir(parents=True)
    if case.entrypoint is not None:
        entry = harness / "run_all.sh"
        entry.write_text(case.entrypoint, encoding="utf-8")
        entry.chmod(0o755)
    body = COUNTER_EVAL
    if case.executable:
        body = "#!/usr/bin/env python3\n" + body
    eval_file = harness / "evals" / "test_run.py"
    eval_file.write_text(body, encoding="utf-8")
    if case.executable:
        eval_file.chmod(0o755)
    declaration = harness / "evals" / "covered-by-entrypoint"
    declaration.write_text(
        "test_run.py\n" if case.declared else "", encoding="utf-8"
    )


def counter_lines(tests: pathlib.Path, name: str) -> int:
    counter = tests / name / "evals" / "counter"
    if not counter.is_file():
        return 0
    return len(counter.read_text(encoding="utf-8").splitlines())


def synthetic_listing(
    cases: list[Case],
) -> tuple[int, dict[str, list[str]], dict[str, tuple[int, int, bool]]]:
    """Stage one scratch harness per case, list it, and run each counter case."""
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        tests = root / "tests"
        (tests / "lib").mkdir(parents=True)
        shutil.copy(SCRATCH_GATE, tests / "run_all.sh")
        shutil.copy(SELECTION_HELPER, tests / "lib" / "surface_selection.py")
        for case in cases:
            stage_case(tests, case)
        listed = run_scratch_gate(root, "--list")
        _, files = parse_listing(listed.stdout)
        runs: dict[str, tuple[int, int, bool]] = {}
        for case in cases:
            if not case.counter:
                continue
            before = {
                other.name: counter_lines(tests, other.name)
                for other in cases
                if other.counter
            }
            result = run_scratch_gate(root, "--surface", case.name)
            only_self = all(
                counter_lines(tests, other.name) == before[other.name]
                for other in cases
                if other.counter and other.name != case.name
            )
            runs[case.name] = (
                result.returncode,
                counter_lines(tests, case.name),
                only_self,
            )
    return listed.returncode, files, runs


def fail_closed_tree() -> tuple[
    subprocess.CompletedProcess[str], subprocess.CompletedProcess[str]
]:
    """A scratch tree with one eval file and no coverage declaration."""
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        tests = root / "tests"
        (tests / "lib").mkdir(parents=True)
        shutil.copy(SCRATCH_GATE, tests / "run_all.sh")
        shutil.copy(SELECTION_HELPER, tests / "lib" / "surface_selection.py")
        harness = tests / "undeclared"
        (harness / "evals").mkdir(parents=True)
        (harness / "run_all.sh").write_text("exit 0\n", encoding="utf-8")
        (harness / "evals" / "test_run.py").write_text(
            'print("unit")\n', encoding="utf-8"
        )
        listed = run_scratch_gate(root, "--list")
        full = run_scratch_gate(root)
    return listed, full


HARNESS_SCRIPT = (
    "#!/usr/bin/env bash\n"
    "HERE=\"$(cd \"$(dirname \"${BASH_SOURCE[0]}\")\" && pwd)\"\n"
    "printf 'ran\\n' > \"$HERE/ran\"\n"
    "exit 0\n"
)


def git_run(
    root: pathlib.Path, *args: str, check: bool = True
) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ)
    env.update(
        {
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "test@example.com",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "test@example.com",
        }
    )
    proc = subprocess.run(
        ["git", *args],
        cwd=root,
        capture_output=True,
        text=True,
        env=env,
    )
    if check and proc.returncode != 0:
        raise RuntimeError(
            f"git {' '.join(args)} failed in {root}: {proc.stderr}"
        )
    return proc


def stage_gate_tree(
    root: pathlib.Path,
    harnesses: tuple[str, ...] = ("alpha", "beta"),
    packages: tuple[str, ...] = ("pkg-a", "pkg-b"),
) -> None:
    tests = root / "tests"
    (tests / "lib").mkdir(parents=True)
    shutil.copy(SCRATCH_GATE, tests / "run_all.sh")
    shutil.copy(SELECTION_HELPER, tests / "lib" / "surface_selection.py")
    for name in harnesses:
        harness = tests / name
        harness.mkdir(parents=True)
        (harness / "run_all.sh").write_text(HARNESS_SCRIPT, encoding="utf-8")
    if packages:
        manifest = root / "harness-plugins" / "opencode_v2" / "package.json"
        manifest.parent.mkdir(parents=True)
        manifest.write_text(
            json.dumps({"workspaces": list(packages)}), encoding="utf-8"
        )


def init_git_repo(root: pathlib.Path) -> str:
    git_run(root, "init", "-q")
    git_run(root, "symbolic-ref", "HEAD", "refs/heads/main")
    git_run(root, "add", "-A")
    git_run(root, "commit", "-q", "-m", "base")
    return git_run(root, "rev-parse", "HEAD").stdout.strip()


def parse_report(text: str) -> dict[str, object]:
    report: dict[str, object] = {"changed": []}
    for line in text.splitlines():
        if not line.strip():
            continue
        key, sep, value = line.partition(": ")
        if not sep:
            continue
        if key == "changed":
            report["changed"].append(value)
        else:
            report[key] = value
    return report


def selector_unit_cases() -> None:
    harnesses = [
        "deployment",
        "git_auto_review",
        "git_checkout",
        "git_commit",
        "git_review",
        "task",
        "task_auto_check",
        "update_features",
    ]
    packages = [
        "charter-guardrail",
        "macro-loop",
        "request-concurrency-queue",
        "slash-skill-autocomplete",
    ]
    relation = {
        "git_checkout": ["git_checkout"],
        "git_commit": ["git_commit"],
        "git_review": ["git_auto_review", "git_review"],
        "task": ["task", "task_auto_check", "update_features"],
        "docs_writer": ["update_features"],
        "orphan_skill": [],
    }

    def expect(label, paths, harnesses_sel, packages_sel, forced, reason):
        selection = surface_selection.select_surfaces(
            paths, harnesses, packages, relation
        )
        actual = (
            set(selection.harnesses),
            set(selection.packages),
            selection.lint,
            selection.forced,
            selection.reason,
        )
        expected = (
            set(harnesses_sel),
            set(packages_sel),
            True,
            forced,
            reason,
        )
        check(label, actual == expected)
        if actual != expected:
            print(f"       expected {expected}")
            print(f"       actual   {actual}")

    full_h = set(harnesses)
    full_p = set(packages)

    for path, reason in (
        ("tests/lib/test_run_all_gate.py", "tests/lib"),
        ("tests/run_all.sh", "tests/run_all.sh"),
        ("Makefile", "Makefile"),
        ("toolchain.conf", "toolchain.conf"),
        ("scripts/lint_frontmatter.py", "scripts"),
    ):
        expect(
            f"selector: {path} forces full ({reason})",
            [path],
            full_h,
            full_p,
            True,
            reason,
        )

    expect(
        "selector: tests/<name>/** selects that harness only",
        ["tests/git_commit/script_tests/run.sh"],
        {"git_commit"},
        set(),
        False,
        None,
    )
    expect(
        "selector: deployment/** selects the deployment harness",
        ["deployment/deployment.sh"],
        {"deployment"},
        set(),
        False,
        None,
    )
    expect(
        "selector: harness-plugins/<harness>/<package>/** selects that package",
        ["harness-plugins/opencode_v2/macro-loop/src/index.ts"],
        set(),
        {"macro-loop"},
        False,
        None,
    )
    for config in ("package.json", "bun.lock", "tsconfig.json"):
        expect(
            f"selector: harness workspace {config} selects every package",
            [f"harness-plugins/opencode_v2/{config}"],
            set(),
            full_p,
            False,
            None,
        )
    expect(
        "selector: skill exercised by one harness selects its own harness",
        ["plugins/ai_dev/skills/git_commit/SKILL.md"],
        {"git_commit"},
        set(),
        False,
        None,
    )
    expect(
        "selector: skill exercised by several harnesses forces full (shared-skill)",
        ["plugins/ai_dev/skills/git_review/SKILL.md"],
        full_h,
        full_p,
        True,
        "shared-skill",
    )
    expect(
        "selector: task skill shared across harnesses forces full",
        ["plugins/ai_dev/skills/task/SKILL.md"],
        full_h,
        full_p,
        True,
        "shared-skill",
    )
    expect(
        "selector: skill whose one related harness has a different name selects that harness",
        ["plugins/ai_dev/skills/docs_writer/SKILL.md"],
        {"update_features"},
        set(),
        False,
        None,
    )
    expect(
        "selector: skill with no harness forces full",
        ["plugins/ai_dev/skills/orphan_skill/SKILL.md"],
        full_h,
        full_p,
        True,
        "skill-without-harness",
    )
    expect(
        "selector: plugins/<plugin>/** outside a skill forces full",
        ["plugins/ai_dev/README.md"],
        full_h,
        full_p,
        True,
        "plugin",
    )
    expect(
        "selector: styles/** forces full with reason styles",
        ["styles/natural-language.md"],
        full_h,
        full_p,
        True,
        "styles",
    )
    expect(
        "selector: root markdown doc is lint only",
        ["README.md"],
        set(),
        set(),
        False,
        None,
    )
    expect(
        "selector: docs/ path is lint only",
        ["docs/guide.txt"],
        set(),
        set(),
        False,
        None,
    )
    expect(
        "selector: unknown path forces full",
        ["weird/unknown.bin"],
        full_h,
        full_p,
        True,
        "unknown-path",
    )
    expect(
        "selector: unknown harness path forces full",
        ["tests/no_such_harness/run_all.sh"],
        full_h,
        full_p,
        True,
        "unknown-path",
    )
    expect(
        "selector: unknown package path forces full",
        ["harness-plugins/opencode_v2/no-such-package/src/x.ts"],
        full_h,
        full_p,
        True,
        "unknown-path",
    )
    expect(
        "selector: empty changed set forces full",
        [],
        full_h,
        full_p,
        True,
        "empty-changed-set",
    )
    expect(
        "selector: docs plus harness keeps the focused selection",
        ["README.md", "tests/git_commit/script_tests/run.sh"],
        {"git_commit"},
        set(),
        False,
        None,
    )


def live_skill_harness_cases() -> None:
    harnesses = surface_selection.discover_harnesses(REPO_ROOT)
    skills = surface_selection._skill_dirs(REPO_ROOT)
    relation = surface_selection.discover_skill_harnesses(REPO_ROOT, harnesses)
    expected = {
        "format_markdown": "deployment",
        "guardrail": "guardrail_audit",
    }
    for skill, harness in expected.items():
        skill_dir = skills.get(skill)
        check(
            f"live skill relation maps {skill} to its single harness {harness}",
            skill_dir is not None and relation.get(skill, []) == [harness],
        )
        if skill_dir is None:
            continue
        selection = surface_selection.select_surfaces(
            [f"{skill_dir}/SKILL.md"], harnesses, [], relation
        )
        check(
            f"live selection for {skill} selects its single harness {harness}",
            selection.harnesses == (harness,) and not selection.forced,
        )
    shared = {
        "wiki": {"task_auto_check", "wiki"},
        "wiki_fix": {"task_auto_check", "wiki"},
        "wiki_import": {"task_auto_check", "wiki"},
        "wiki_wrapup": {"task_auto_check", "wiki"},
        "task_select": {"task", "task_auto_check"},
        "git_review": {"git_auto_review", "git_review"},
        "task": {
            "skill_doctor",
            "task",
            "task_auto_check",
            "task_create",
            "task_fix",
            "update_features",
        },
    }
    for skill, expected_harnesses in shared.items():
        skill_dir = skills.get(skill)
        actual = set(relation.get(skill, []))
        check(
            f"live shared skill relation maps {skill} to {sorted(expected_harnesses)}",
            skill_dir is not None and expected_harnesses <= actual,
        )
        if skill_dir is None:
            continue
        selection = surface_selection.select_surfaces(
            [f"{skill_dir}/SKILL.md"], harnesses, [], relation
        )
        check(
            f"live selection for shared {skill} forces shared-skill",
            selection.forced and selection.reason == "shared-skill",
        )


def integration_cases() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        stage_gate_tree(root)
        base = init_git_repo(root)
        git_run(root, "update-ref", "refs/remotes/origin/main", base)
        git_run(
            root,
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        )
        git_run(root, "branch", "measure-base", base)
        git_run(root, "checkout", "-q", "-b", "feature")
        git_run(root, "branch", "--set-upstream-to=measure-base", "feature")
        (root / "tests" / "alpha" / "run_all.sh").write_text(
            HARNESS_SCRIPT + "# changed\n", encoding="utf-8"
        )
        gamma = root / "tests" / "gamma"
        gamma.mkdir()
        (gamma / "run_all.sh").write_text(HARNESS_SCRIPT, encoding="utf-8")

        listed = run_scratch_gate(root, "--changed", "--list-selected")
        report = parse_report(listed.stdout)
        check(
            "integration: --list-selected resolves the upstream merge-base",
            listed.returncode == 0 and report.get("base") == base,
        )
        check(
            "integration: --list-selected includes tracked and untracked changes",
            report.get("changed")
            == ["tests/alpha/run_all.sh", "tests/gamma/run_all.sh"],
        )
        check(
            "integration: --list-selected reports the focused harnesses",
            report.get("harness") == "alpha,gamma",
        )
        check(
            "integration: --list-selected reports no packages and no forcing",
            report.get("packages") == "none"
            and report.get("lint") == "yes"
            and report.get("forced") == "none",
        )
        check(
            "integration: --list-selected runs no surface",
            not (root / "tests" / "alpha" / "ran").exists()
            and not (gamma / "ran").exists(),
        )

        changed = run_scratch_gate(root, "--changed")
        check(
            "integration: --changed runs only the selected harnesses",
            changed.returncode == 0
            and (root / "tests" / "alpha" / "ran").exists()
            and (gamma / "ran").exists()
            and not (root / "tests" / "beta" / "ran").exists(),
        )
        check(
            "integration: --changed prints the report before surfaces",
            changed.stdout.startswith(
                f"base: {base}\n"
                "changed: tests/alpha/run_all.sh\n"
                "changed: tests/gamma/run_all.sh\n"
            ),
        )

    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        stage_gate_tree(root)
        base = init_git_repo(root)
        git_run(root, "update-ref", "refs/remotes/origin/main", base)
        git_run(
            root,
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        )
        (root / "tests" / "alpha" / "run_all.sh").write_text(
            HARNESS_SCRIPT + "# main change\n", encoding="utf-8"
        )
        listed = run_scratch_gate(root, "--changed", "--list-selected")
        report = parse_report(listed.stdout)
        check(
            "integration: HEAD on the default branch forces full (default-branch)",
            listed.returncode == 0
            and report.get("base") == base
            and report.get("forced") == "default-branch"
            and report.get("harness") == "alpha,beta"
            and report.get("packages") == "pkg-a,pkg-b",
        )
        changed = run_scratch_gate(root, "--changed")
        check(
            "integration: HEAD on main runs every surface",
            changed.returncode == 0
            and (root / "tests" / "alpha" / "ran").exists()
            and (root / "tests" / "beta" / "ran").exists(),
        )

    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        stage_gate_tree(root)
        base = init_git_repo(root)
        git_run(root, "update-ref", "refs/remotes/origin/main", base)
        git_run(
            root,
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        )
        git_run(root, "checkout", "-q", "-b", "feature")
        (root / "tests" / "alpha" / "run_all.sh").write_text(
            HARNESS_SCRIPT + "# change\n", encoding="utf-8"
        )
        listed = run_scratch_gate(
            root, "--changed", "no-such-ref", "--list-selected"
        )
        report = parse_report(listed.stdout)
        check(
            "integration: an unresolvable explicit base forces full",
            listed.returncode == 0
            and report.get("base") == "unresolved"
            and report.get("forced") == "base-unresolved"
            and report.get("harness") == "alpha,beta",
        )

    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        stage_gate_tree(root)
        init_git_repo(root)
        git_run(root, "checkout", "-q", "-b", "feature")
        (root / "tests" / "alpha" / "run_all.sh").write_text(
            HARNESS_SCRIPT + "# change\n", encoding="utf-8"
        )
        listed = run_scratch_gate(root, "--changed", "--list-selected")
        report = parse_report(listed.stdout)
        check(
            "integration: a default branch no route resolves forces full",
            listed.returncode == 0
            and report.get("base") == "unresolved"
            and report.get("forced") == "base-unresolved",
        )

    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        bare = root / "origin.git"
        bare.mkdir()
        git_run(bare, "init", "--bare", "-q")
        git_run(bare, "symbolic-ref", "HEAD", "refs/heads/main")
        work = root / "work"
        work.mkdir()
        stage_gate_tree(work)
        base = init_git_repo(work)
        git_run(work, "remote", "add", "origin", str(bare))
        git_run(work, "push", "-q", "origin", "main")
        git_run(work, "update-ref", "refs/remotes/origin/main", base)
        git_run(work, "remote", "set-url", "origin", str(root / "missing-origin.git"))
        check(
            "integration: companion repo has no origin/HEAD symref",
            git_run(
                work,
                "symbolic-ref",
                "--quiet",
                "refs/remotes/origin/HEAD",
                check=False,
            ).returncode
            != 0,
        )
        git_run(work, "checkout", "-q", "-b", "feature")
        (work / "tests" / "alpha" / "run_all.sh").write_text(
            HARNESS_SCRIPT + "# change\n", encoding="utf-8"
        )
        listed = run_scratch_gate(work, "--changed", "--list-selected")
        report = parse_report(listed.stdout)
        check(
            "integration: a local remote-tracking main ref resolves the default branch fallback",
            listed.returncode == 0
            and report.get("base") == base
            and report.get("forced") == "none"
            and report.get("harness") == "alpha",
        )

    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp)
        stage_gate_tree(root, harnesses=("alpha", "beta"), packages=())
        solo = root / "plugins" / "ai_dev" / "skills" / "alpha"
        shared = root / "plugins" / "ai_dev" / "skills" / "shared"
        solo.mkdir(parents=True)
        shared.mkdir(parents=True)
        (solo / "SKILL.md").write_text("# alpha skill\n", encoding="utf-8")
        (shared / "SKILL.md").write_text("# shared\n", encoding="utf-8")
        alpha_refs = root / "tests" / "alpha" / "script_tests"
        alpha_refs.mkdir(parents=True)
        (alpha_refs / "run.sh").write_text(
            "echo plugins/ai_dev/skills/alpha/SKILL.md\n"
            "echo plugins/ai_dev/skills/shared/SKILL.md\n",
            encoding="utf-8",
        )
        beta_refs = root / "tests" / "beta" / "evals"
        beta_refs.mkdir(parents=True)
        (beta_refs / "fixture.sh").write_text(
            "echo plugins/ai_dev/skills/shared\n", encoding="utf-8"
        )
        base = init_git_repo(root)
        git_run(root, "update-ref", "refs/remotes/origin/main", base)
        git_run(
            root,
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        )
        git_run(root, "checkout", "-q", "-b", "feature")
        untracked = root / "tests" / "beta" / "script_tests"
        untracked.mkdir(parents=True)
        (untracked / "untracked.sh").write_text(
            "echo plugins/ai_dev/skills/alpha/SKILL.md\n", encoding="utf-8"
        )
        (solo / "SKILL.md").write_text("# alpha changed\n", encoding="utf-8")
        listed = run_scratch_gate(root, "--changed", "--list-selected")
        report = parse_report(listed.stdout)
        check(
            "integration: skill relation ignores untracked harness files",
            listed.returncode == 0
            and report.get("harness") == "alpha,beta"
            and report.get("forced") == "none",
        )
        git_run(root, "checkout", "--", "plugins/ai_dev/skills/alpha/SKILL.md")
        (shared / "SKILL.md").write_text("# shared changed\n", encoding="utf-8")
        listed = run_scratch_gate(root, "--changed", "--list-selected")
        report = parse_report(listed.stdout)
        check(
            "integration: a skill referenced by two harnesses forces shared-skill",
            listed.returncode == 0
            and report.get("forced") == "shared-skill"
            and report.get("harness") == "alpha,beta",
        )


def main() -> int:
    result = run_gate("--list")
    check("bash tests/run_all.sh --list exits 0", result.returncode == 0)

    entries, files = parse_listing(result.stdout)
    check("listing names lib exactly once", entries.count("lib") == 1)

    expected_harnesses = disk_harnesses()
    listed_harnesses = [name for name in entries if name != "lib"]
    problems = compare("harness", expected_harnesses, listed_harnesses)
    check(
        "listing matches every harness directory on disk",
        not problems,
    )
    for problem in problems:
        print(f"       {problem}")

    expected_lib = disk_lib_files()
    listed_lib = files.get("lib", [])
    problems = compare("lib file", expected_lib, listed_lib)
    check(
        "listing matches every tests/lib/test_* file on disk",
        not problems,
    )
    for problem in problems:
        print(f"       {problem}")

    listed_paths = [path for rows in files.values() for path in rows]
    missing_eval = [
        path for path in disk_eval_files() if listed_paths.count(path) != 1
    ]
    check(
        "listing names each eval file on disk exactly once",
        not missing_eval,
    )
    for path in missing_eval:
        print(f"       eval file: {path} is not named exactly once")

    narrowed = run_gate("--list", "--surface", "lib")
    narrowed_entries, _ = parse_listing(narrowed.stdout)
    check(
        "--surface lib narrows the listing to lib",
        narrowed.returncode == 0 and narrowed_entries == ["lib"],
    )

    unknown = run_gate("--surface", "no_such_surface")
    check("an unknown surface is rejected", unknown.returncode == 2)

    exit_code, synthetic, runs = synthetic_listing(CASES)
    check("a scratch tree listing exits 0", exit_code == 0)

    for case in CASES:
        eval_path = f"tests/{case.name}/evals/test_run.py"
        entry_path = f"tests/{case.name}/run_all.sh"
        check(
            f"{case.label} names its eval file exactly once",
            sum(rows.count(eval_path) for rows in synthetic.values()) == 1,
        )
        if case.entrypoint is None:
            continue
        check(
            f"{case.label} names its entrypoint under its surface",
            entry_path in synthetic.get(case.name, []),
        )

    for case in CASES:
        if case.counter:
            continue
        eval_path = f"tests/{case.name}/evals/test_run.py"
        check(
            f"{case.label} lists its eval file as a gate-run surface",
            eval_path in synthetic.get(case.name, []),
        )

    for case in CASES:
        if not case.counter:
            continue
        returncode, lines, only_self = runs[case.name]
        check(f"{case.label} runs its surface cleanly", returncode == 0)
        check(
            f"{case.label} invokes its eval file exactly once",
            lines == 1,
        )
        check(
            f"{case.label} runs only its own surface",
            only_self,
        )

    listed, full = fail_closed_tree()
    declaration = "tests/undeclared/evals/covered-by-entrypoint"
    for label, result in (("--list", listed), ("a run", full)):
        check(
            f"{label} fails on a harness with an eval file and no declaration",
            result.returncode != 0,
        )
        check(
            f"{label} names the harness and the declaration it must create",
            "undeclared" in result.stderr and declaration in result.stderr,
        )
    check(
        "the fail-closed step stops the listing before it prints",
        listed.stdout == "",
    )
    check(
        "the fail-closed step stops the run before any surface runs",
        full.stdout == "",
    )

    missing = compare("harness", ["alpha", "beta"], ["alpha"])
    check(
        "compare reports a harness that is on disk but not listed",
        missing == ["harness: missing beta"],
    )
    extra = compare("harness", ["alpha"], ["alpha", "beta"])
    check(
        "compare reports a listed harness that is not on disk",
        extra == ["harness: unexpected beta"],
    )
    missing_file = compare("lib file", ["tests/lib/test_a.py"], [])
    check(
        "compare reports a lib file that is on disk but not listed",
        missing_file == ["lib file: missing tests/lib/test_a.py"],
    )

    selector_unit_cases()
    live_skill_harness_cases()
    integration_cases()

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
