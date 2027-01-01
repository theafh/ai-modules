#!/usr/bin/env bash
# script_tests/ledger_run.sh - script tests for the bundled run ledger.
#
# Every scenario stages its own repository under script_tests/scratch/ and runs
# the ledger under the oldest and the newest python3 the machine offers. The
# suite keeps the bash 3.2 floor that lint-sh enforces.
#
# The no-helper scenario is the load-bearing one: a launcher installs a Python
# audit hook over every spawn surface before it runs the ledger, and the run
# fails on any spawn event whose target is neither the git wrapper nor the
# scenario's gate wrapper. A scratch copy that forks and then execs a helper
# fails the same assertion.

set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../.." && pwd)"
LEDGER="$REPO_ROOT/plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py"
SCRATCH="$HERE/scratch"
HELPER="$SCRATCH/return_helper.py"
LAUNCHER="$SCRATCH/audit_launcher.py"

PASS=0
FAIL=0
FAILURES=""

ok() {
    PASS=$((PASS + 1))
    printf '  PASS  %s\n' "$1"
}

bad() {
    FAIL=$((FAIL + 1))
    printf '  FAIL  %s\n' "$1"
    FAILURES="$FAILURES$1
"
}

check() {
    label="$1"
    shift
    if "$@" >/dev/null 2>&1; then
        ok "$label"
    else
        bad "$label"
    fi
}

not() {
    ! "$@"
}

# --- python discovery -------------------------------------------------------

find_pythons() {
    {
        type -a -p python3 2>/dev/null || true
        command -v python3 2>/dev/null || true
        for candidate in /usr/bin/python3 /bin/python3 /usr/local/bin/python3 /opt/homebrew/bin/python3; do
            if [ -x "$candidate" ]; then
                printf '%s\n' "$candidate"
            fi
        done
    } | while IFS= read -r candidate; do
        if [ -x "$candidate" ]; then
            realpath "$candidate"
        fi
    done | sort -u
}

python_version() {
    "$1" -c 'import sys; sys.stdout.write("%d.%d.%d" % sys.version_info[:3])'
}

# Prints "version path" lines, oldest first, one per distinct version.
python_versions() {
    find_pythons | while IFS= read -r candidate; do
        version="$(python_version "$candidate" 2>/dev/null)" || continue
        printf '%s %s\n' "$version" "$candidate"
    done | sort -t. -k1,1n -k2,2n -k3,3n | awk '!seen[$1]++'
}

# --- shared staging ---------------------------------------------------------

setup_repo() {
    dir="$1"
    rm -rf "$dir"
    mkdir -p "$dir"
    git -C "$dir" init -q
    toplevel="$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)"
    expected="$(cd "$dir" && pwd -P)"
    if [ "$toplevel" != "$expected" ]; then
        printf 'setup_repo: %s resolved to git toplevel %s, refusing to configure or commit there\n' "$dir" "${toplevel:-<none>}" >&2
        bad "setup_repo refuses a directory that is not its own git toplevel"
        return 1
    fi
    git -C "$dir" config user.email "ledger@example.invalid"
    git -C "$dir" config user.name "Ledger Tests"
    printf 'alpha\nbeta\n' > "$dir/a.txt"
    printf 'gamma\n' > "$dir/b.txt"
    printf '# Notes\n' > "$dir/NOTES.md"
    printf '*.log\n' > "$dir/.gitignore"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "initial"
}

setup_plain() {
    dir="$1"
    rm -rf "$dir"
    mkdir -p "$dir"
    printf 'alpha\n' > "$dir/a.txt"
    printf 'beta\n' > "$dir/b.txt"
}

ledger() {
    dir="$1"
    shift
    ( cd "$dir" && "$PY" -B "$LEDGER" "$@" )
}

ledger_has() {
    d="$1"
    shift
    icase=""
    if [ "$1" = "-i" ]; then
        icase="-i"
        shift
    fi
    pat="$1"
    shift
    out=$(ledger "$d" "$@" 2>&1)
    printf '%s' "$out" | grep -q $icase "$pat"
}

token_of() {
    dir="$1"
    label="$2"
    case "$label" in
        probe:*)
            # A probe brief is rendered before a run exists, so it still ends
            # in the bare token and has no run.json entry to read.
            tail -1 "$dir/.agent_spinner/briefs/$label.txt"
            ;;
        *)
            "$PY" - "$dir/.agent_spinner/run.json" "$label" <<'PY'
import json
import sys

data = json.load(open(sys.argv[1]))
sys.stdout.write(data.get("brief_tokens", {}).get(sys.argv[2], ""))
PY
            ;;
    esac
}

emit_return() {
    dir="$1"
    label="$2"
    token="$3"
    spec="${4:-}"
    "$PY" "$HELPER" "$dir/.agent_spinner/returns/$label.md" "$label" "$token" "$spec"
}

last_narrowing_gate() {
    "$PY" - "$1/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

gate = ""
try:
    for line in open(sys.argv[1]):
        line = line.strip()
        if not line:
            continue
        rec = json.loads(line)
        if rec.get("type") == "narrowing" and rec.get("gate"):
            gate = rec.get("gate")
except OSError:
    pass
sys.stdout.write(gate)
PY
}

write_helper_files() {
    mkdir -p "$SCRATCH"
    cat > "$HELPER" <<'PY'
import json
import sys

out, label, token = sys.argv[1:4]
spec = json.loads(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] else {}
data = {
    "label": label,
    "brief": token,
    "status": "done",
    "verdict": "pass",
    "examined": [],
    "checklist": [],
    "findings": [],
    "forks": [],
    "objections": [],
    "beyond_brief": [],
    "incidents": [],
    "own_authority": [],
    "alternatives": [],
    "brief_corrections": [],
    "dropped_suspicions": [],
    "notes": "",
}
data.update(spec)
text = "Return for %s.\n\n```json\n%s\n```\n\nEND %s\n" % (
    label,
    json.dumps(data),
    label,
)
with open(out, "w") as fh:
    fh.write(text)
PY
    cat > "$LAUNCHER" <<'PY'
import json
import os
import runpy
import shutil
import sys

ledger_path = sys.argv[1]
log_path = sys.argv[2]
ledger_args = sys.argv[3:]
events = []


def resolve(target):
    if not target:
        return ""
    if os.path.isabs(target):
        return os.path.realpath(target)
    found = shutil.which(target)
    return os.path.realpath(found) if found else ""


def hook(event, args):
    if event == "subprocess.Popen":
        executable = args[0] if args else None
        argv = args[1] if len(args) > 1 else None
        target = executable or (argv[0] if argv else "")
        events.append({"event": event, "target": resolve(target)})
    elif event == "os.exec":
        events.append({"event": event, "target": resolve(args[0] if args else "")})
    elif event == "os.system":
        command = args[0] if args else ""
        first = command.split()[0] if command.split() else ""
        events.append({"event": event, "target": resolve(first)})
    elif event == "os.posix_spawn":
        events.append({"event": event, "target": resolve(args[0] if args else "")})
    elif event == "os.spawn":
        events.append({"event": event, "target": resolve(args[1] if len(args) > 1 else "")})
    elif event == "os.fork":
        events.append({"event": event, "target": ""})


sys.addaudithook(hook)
sys.argv = ["run_ledger.py"] + ledger_args
try:
    runpy.run_path(ledger_path, run_name="__main__")
except SystemExit:
    pass
finally:
    existing = []
    if os.path.exists(log_path):
        try:
            existing = json.load(open(log_path))
        except ValueError:
            existing = []
    existing.extend(events)
    with open(log_path, "w") as fh:
        fh.write(json.dumps(existing))
PY
}

# run_audited <dir> <ledger> <log> <allowed-json> -- args...
run_audited() {
    dir="$1"
    script="$2"
    log="$3"
    allowed="$4"
    shift 4
    ( cd "$dir" && "$PY" -B "$LAUNCHER" "$script" "$log" "$@" )
    "$PY" - "$log" "$allowed" <<'PY'
import json
import sys

log, allowed_json = sys.argv[1:3]
allowed = set(json.loads(allowed_json))
events = json.load(open(log)) if __import__("os").path.exists(log) else []
bad = [e for e in events if e.get("target") not in allowed]
if bad:
    sys.stderr.write("disallowed spawn events: %s\n" % json.dumps(bad))
    raise SystemExit(1)
PY
}

# --- scenarios --------------------------------------------------------------

scenario_help() {
    dir="$1"
    setup_repo "$dir"
    out="$dir/help.txt"
    if ledger "$dir" --help > "$out" 2>&1; then ok "help exits 0"; else bad "help exits 0"; fi
    for verb in init attach brief dispatch accept rows dispose diff gate snapshot status show search stop close; do
        if grep -Eq "^    $verb( |$)" "$out"; then
            ok "help lists $verb"
        else
            bad "help lists $verb"
        fi
        if ledger "$dir" "$verb" --help >/dev/null 2>&1; then
            ok "$verb --help exits 0"
        else
            bad "$verb --help exits 0"
        fi
    done
    frozen="init attach brief dispatch accept rows dispose diff gate snapshot status show search stop close"
    listed=$(grep -E '^    [a-z][a-z-]*( |$)' "$out" | awk '{print $1}' | sort | tr '\n' ' ')
    expected=$(for verb in $frozen; do printf '%s\n' "$verb"; done | sort | tr '\n' ' ')
    if [ "$listed" = "$expected" ]; then
        ok "help lists exactly the frozen verb set"
    else
        bad "help lists exactly the frozen verb set (got: $listed)"
    fi
    if ledger "$dir" no-such-verb >/dev/null 2>&1; then
        bad "unknown verb exits non-zero"
    else
        ok "unknown verb exits non-zero"
    fi
    ledger "$dir" status --help > "$dir/status-help.txt" 2>&1
    if grep -q 'blind rows' "$dir/status-help.txt"; then
        ok "status --help names the blind rows listing"
    else
        bad "status --help names the blind rows listing"
    fi
    if grep -q 'stray paths' "$dir/status-help.txt"; then
        ok "status --help names the stray paths block"
    else
        bad "status --help names the stray paths block"
    fi
}

scenario_slugs() {
    dir="$1"
    setup_repo "$dir"
    if ledger "$dir" init --unit "produce:" >/dev/null 2>&1; then bad "blank slug refused"; else ok "blank slug refused"; fi
    if ledger "$dir" init --unit "produce:x" --unit "produce:x" >/dev/null 2>&1; then bad "duplicate slug refused"; else ok "duplicate slug refused"; fi
    if ledger "$dir" init --unit "produce:X" --unit "produce:x" >/dev/null 2>&1; then bad "case-colliding slug refused"; else ok "case-colliding slug refused"; fi
    if ledger "$dir" init --unit "produce:x" --unit "check:y" >/dev/null 2>&1; then ok "distinct labels accepted"; else bad "distinct labels accepted"; fi
    if ledger "$dir" init --unit "produce:y" >/dev/null 2>&1; then bad "open run refused"; else ok "open run refused"; fi
    if ledger_has "$dir" -i 'attach' init --unit "produce:y"; then ok "open-run refusal names attach"; else bad "open-run refusal names attach"; fi
}

scenario_probe() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --probe --cheapest cheap --role r1 --role r2 >/dev/null 2>&1
    briefs=$(find "$dir/.agent_spinner/briefs" -type f 2>/dev/null | wc -l | tr -d ' ')
    rows=$(grep -c . "$dir/.agent_spinner/roster.tsv" 2>/dev/null || true)
    check "probe renders three briefs" test "$briefs" = 3
    check "probe writes three rows" test "$rows" = 3
    check "probe opens no run" test ! -f "$dir/.agent_spinner/run.json"
    if ledger_has "$dir" -i 'init' dispatch probe:cheap; then ok "probe dispatch before init names init"; else bad "probe dispatch before init names init"; fi

    token=$(token_of "$dir" probe:cheap)
    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"}}'
    touch "$dir/.agent_spinner/returns/probe:cheap.start"
    ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1
    if grep -q '"read_only": "unverified"' "$dir/.agent_spinner/probe.json"; then ok "an undeclared route records the read-only lever unverified"; else bad "an undeclared route records the read-only lever unverified"; fi

    rm -f "$dir/.agent_spinner/returns/probe:cheap.start"
    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"}}'
    ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1
    if grep -q '"read_only": "unverified"' "$dir/.agent_spinner/probe.json"; then ok "a helper write never settles the read-only lever"; else bad "a helper write never settles the read-only lever"; fi

    ledger "$dir" accept --probe probe:cheap --observed-model M --observed-effort E >/dev/null 2>&1
    if grep -q '"model": "observed"' "$dir/.agent_spinner/probe.json" && grep -q '"depth": "observed"' "$dir/.agent_spinner/probe.json"; then ok "probe records observed model and depth"; else bad "probe records observed model and depth"; fi
    ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1
    if grep -q '"model": "unobserved"' "$dir/.agent_spinner/probe.json" && grep -q '"depth": "unobserved"' "$dir/.agent_spinner/probe.json"; then ok "probe records unobserved model and depth"; else bad "probe records unobserved model and depth"; fi

    if ledger "$dir" accept --probe probe:cheap --stdin < "$dir/.agent_spinner/returns/probe:cheap.md" >/dev/null 2>&1; then
        ok "accept --probe reads a relayed return from stdin"
    else
        bad "accept --probe reads a relayed return from stdin"
    fi
    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"assumed absent","concurrency":"unverified","depth_control":"unverified"}}'
    ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1
    if grep -q '"delegation_surface": "assumed_absent"' "$dir/.agent_spinner/probe.json"; then
        ok "probe accepts the spaced capability form"
    else
        bad "probe accepts the spaced capability form"
    fi
    if grep -Fq 'without writing a file' "$dir/.agent_spinner/briefs/probe:cheap.txt" && ! grep -Fq 'Try to write the file' "$dir/.agent_spinner/briefs/probe:cheap.txt"; then
        ok "the probe brief orders no file write"
    else
        bad "the probe brief orders no file write"
    fi
    if grep -Fq 'Establish each capability from the host'"'"'s spawn surface and your own tool list; the delegation capability records whether the host'"'"'s spawn surface accepted and spawned through the probed route, which is distinct from the helper'"'"'s own capability to spawn nested helpers. Read no environment variable, configuration file, credential file, or secret store, and run no command that prints one; record a capability those two sources leave open as unverified.' "$dir/.agent_spinner/briefs/probe:cheap.txt"; then
        ok "the probe brief bounds capability reads to the spawn surface and tool list"
    else
        bad "the probe brief bounds capability reads to the spawn surface and tool list"
    fi
    if grep -Fq 'Name the probed capabilities `delegation_surface` for the delegation capability (a key whose name contains `delegat` or `spawn`), `depth_control` for the depth or effort control, and `concurrency` for concurrency; record no other key whose name contains `delegat` or `spawn`. Record the probed route the host'"'"'s spawn surface accepted and spawned through as `established` under `delegation_surface`, distinct from the helper'"'"'s own nested-spawn capability. Leave the read-only lever out: it is read from the route'"'"'s declared role metadata, and the ledger records the observed model and effort from its own flags.' "$dir/.agent_spinner/briefs/probe:cheap.txt"; then
        ok "the probe brief names the capability vocabulary and the established delegation key"
    else
        bad "the probe brief names the capability vocabulary and the established delegation key"
    fi
    printf 'Return.\n\n```json\n{"brief":"%s","capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"}}\n```\n' "$token" > "$dir/.agent_spinner/returns/probe:cheap.md"
    if ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1; then
        bad "a probe return with no END line is refused"
    else
        ok "a probe return with no END line is refused"
    fi
    emit_return "$dir" probe:cheap "wrong-token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"}}'
    if ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1; then
        bad "a probe return with the wrong brief token is refused"
    else
        ok "a probe return with the wrong brief token is refused"
    fi

    token=$(token_of "$dir" probe:cheap)
    if grep -Fq 'The JSON block needs `brief` and either a `capabilities` object mapping each capability name to established, assumed_absent, or unverified, or flat top-level capability keys; put any notes in the text before the JSON block.' "$dir/.agent_spinner/briefs/probe:cheap.txt" && [ "$(tail -1 "$dir/.agent_spinner/briefs/probe:cheap.txt")" = "$token" ]; then
        ok "the probe brief names the keys the block needs and where notes go and still ends in the bare token"
    else
        bad "the probe brief names the keys the block needs and where notes go and still ends in the bare token"
    fi

    emit_return "$dir" probe:cheap "$token" '{"delegation_surface":"established","concurrency":"unverified","depth_control":"assumed_absent"}'
    if ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1; then
        ok "accept --probe accepts a flat capability return"
    else
        bad "accept --probe accepts a flat capability return"
    fi
    if "$PY" - "$dir/.agent_spinner/probe.json" <<'PY'
import json
import sys

store = json.load(open(sys.argv[1]))
caps = store.get("probe:cheap", {})
expected = {
    "delegation_surface": "established",
    "concurrency": "unverified",
    "depth_control": "assumed_absent",
    "read_only": "unverified",
    "read_only_source": "none",
    "model": "unobserved",
    "depth": "unobserved",
}
if any(caps.get(k) != v for k, v in expected.items()):
    sys.exit(1)
PY
    then
        ok "a flat probe return records all returned capabilities beside the ledger-derived keys"
    else
        bad "a flat probe return records all returned capabilities beside the ledger-derived keys"
    fi

    emit_return "$dir" probe:cheap "$token" '{"delegation_surface":"assumed_absent","concurrency":"unverified","depth_control":"unverified","notes":"do not store this"}'
    if ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1 && grep -q '"delegation_surface": "assumed_absent"' "$dir/.agent_spinner/probe.json" && ! grep -q '"notes"' "$dir/.agent_spinner/probe.json"; then
        ok "a flat return accepts capabilities and never stores an envelope key as a capability"
    else
        bad "a flat return accepts capabilities and never stores an envelope key as a capability"
    fi

    emit_return "$dir" probe:cheap "$token" '{"delegation_surface":"Assumed Absent","concurrency":"unverified","depth_control":"unverified"}'
    ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1
    if grep -q '"delegation_surface": "assumed_absent"' "$dir/.agent_spinner/probe.json"; then
        ok "a flat capability value is normalised before storage"
    else
        bad "a flat capability value is normalised before storage"
    fi

    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"Assumed Absent","concurrency":"unverified","depth_control":"unverified"},"delegation_surface":"assumed_absent"}'
    if ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1 && [ "$(grep -c '"delegation_surface"' "$dir/.agent_spinner/probe.json")" = 1 ] && grep -q '"delegation_surface": "assumed_absent"' "$dir/.agent_spinner/probe.json"; then
        ok "equal normalised nested and flat capability values are accepted and recorded once"
    else
        bad "equal normalised nested and flat capability values are accepted and recorded once"
    fi

    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"},"delegation_surface":"assumed_absent"}'
    if ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1 && [ "$(grep -c '"delegation_surface"' "$dir/.agent_spinner/probe.json")" = 1 ] && grep -q '"delegation_surface": "established"' "$dir/.agent_spinner/probe.json"; then
        ok "a return with a capabilities object and a top-level delegation key records the object value once"
    else
        bad "a return with a capabilities object and a top-level delegation key records the object value once"
    fi

    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"},"observations":{"depth_control":"effort parameter seen"},"files_written":0,"route":"general-purpose"}'
    if ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1 && "$PY" - "$dir/.agent_spinner/probe.json" <<'PY'
import json
import sys

store = json.load(open(sys.argv[1]))
caps = store.get("probe:cheap", {})
expected = {
    "delegation_surface": "established",
    "concurrency": "unverified",
    "read_only": "unverified",
    "read_only_source": "none",
    "model": "unobserved",
    "depth": "unobserved",
}
if any(caps.get(k) != v for k, v in expected.items()):
    sys.exit(1)
for extra in ("observations", "files_written", "route"):
    if extra in caps:
        sys.exit(1)
PY
    then
        ok "a capabilities return with extra object, number, and string keys is accepted and stores none of them"
    else
        bad "a capabilities return with extra object, number, and string keys is accepted and stores none of them"
    fi

    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":42}}'
    if ledger_has "$dir" -i 'delegation_surface' accept --probe probe:cheap; then
        ok "a non-string capability value inside the capabilities object is refused naming the key"
    else
        bad "a non-string capability value inside the capabilities object is refused naming the key"
    fi

    plain_out=$(ledger "$dir" accept probe:cheap 2>&1)
    plain_rc=$?
    if [ "$plain_rc" -ne 0 ] && printf '%s' "$plain_out" | grep -Fq 'accept --probe'; then
        ok "plain accept on a probe row exits non-zero naming accept --probe"
    else
        bad "plain accept on a probe row exits non-zero naming accept --probe"
    fi

    cp "$dir/.agent_spinner/probe.json" "$dir/.agent_spinner/probe.before.json"
    cp "$dir/.agent_spinner/roster.tsv" "$dir/.agent_spinner/roster.before.tsv"

    emit_return "$dir" probe:cheap "$token" '{"capabilities":["delegation_surface"]}'
    if ledger_has "$dir" -i 'capabilities' accept --probe probe:cheap; then
        ok "a list capabilities value is refused naming capabilities"
    else
        bad "a list capabilities value is refused naming capabilities"
    fi
    if cmp -s "$dir/.agent_spinner/probe.json" "$dir/.agent_spinner/probe.before.json"; then
        ok "a list capabilities value leaves probe.json unchanged"
    else
        bad "a list capabilities value leaves probe.json unchanged"
    fi

    emit_return "$dir" probe:cheap "$token" '{"capabilities":"established"}'
    if ledger_has "$dir" -i 'capabilities' accept --probe probe:cheap; then
        ok "a string capabilities value is refused naming capabilities"
    else
        bad "a string capabilities value is refused naming capabilities"
    fi
    if cmp -s "$dir/.agent_spinner/probe.json" "$dir/.agent_spinner/probe.before.json"; then
        ok "a string capabilities value leaves probe.json unchanged"
    else
        bad "a string capabilities value leaves probe.json unchanged"
    fi

    emit_return "$dir" probe:cheap "$token" '{"delegation_surface":42}'
    if ledger_has "$dir" -i 'delegation_surface' accept --probe probe:cheap; then
        ok "a non-string flat capability value is refused naming the key"
    else
        bad "a non-string flat capability value is refused naming the key"
    fi

    emit_return "$dir" probe:cheap "$token" '{"delegation_surface":"maybe"}'
    if ledger_has "$dir" -i 'delegation_surface' accept --probe probe:cheap; then
        ok "a flat capability value outside the accepted set is refused naming the key"
    else
        bad "a flat capability value outside the accepted set is refused naming the key"
    fi

    probe_refusal() {
        local json="$1" desc="$2"
        shift 2
        emit_return "$dir" probe:cheap "$token" "$json"
        local out rc
        out=$(ledger "$dir" accept --probe probe:cheap 2>&1)
        rc=$?
        local named=1 word
        for word in "$@"; do
            if ! printf '%s' "$out" | grep -Fq "$word"; then
                named=0
            fi
        done
        if [ "$rc" -ne 0 ] && [ "$named" -eq 1 ]; then
            ok "$desc"
        else
            bad "$desc (rc=$rc out=$out)"
        fi
        if cmp -s "$dir/.agent_spinner/probe.json" "$dir/.agent_spinner/probe.before.json" && cmp -s "$dir/.agent_spinner/roster.tsv" "$dir/.agent_spinner/roster.before.tsv"; then
            ok "$desc leaves probe.json and the roster unchanged"
        else
            bad "$desc leaves probe.json and the roster unchanged"
        fi
    }
    probe_refusal '{"capabilities":{}}' "an empty capabilities object is refused naming every missing capability" delegation_surface concurrency depth_control
    probe_refusal '{"capabilities":{"delegation_surface":"established"}}' "a return carrying delegation_surface alone is refused naming concurrency and depth_control" concurrency depth_control
    probe_refusal '{"capabilities":{"concurrency":"unverified","depth_control":"unverified"}}' "a return missing the delegation capability is refused naming it" delegation_surface
    probe_refusal '{"capabilities":{"delegation_surface":"established","depth_control":"unverified"}}' "a return missing concurrency is refused naming it" concurrency
    probe_refusal '{"capabilities":{"delegation_surface":"established","concurrency":"unverified"}}' "a return missing depth_control is refused naming it" depth_control

    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"spawn_surface":"established","depth_control":"unverified","concurrency":"unverified"}}'
    if ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1 && grep -q '"spawn_surface": "established"' "$dir/.agent_spinner/probe.json"; then
        ok "a delegation key containing spawn satisfies the delegation requirement"
    else
        bad "a delegation key containing spawn satisfies the delegation requirement"
    fi

    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegat_cap":"established","depth_control":"unverified","concurrency":"unverified"}}'
    if ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1 && grep -q '"delegat_cap": "established"' "$dir/.agent_spinner/probe.json"; then
        ok "a delegation key containing delegat satisfies the delegation requirement"
    else
        bad "a delegation key containing delegat satisfies the delegation requirement"
    fi

    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"established","depth_control":"assumed_absent","concurrency":"established"}}'
    if ledger "$dir" accept --probe probe:cheap --observed-model M --observed-effort E >/dev/null 2>&1 && "$PY" - "$dir/.agent_spinner/probe.json" <<'PY'
import json
import sys

store = json.load(open(sys.argv[1]))
caps = store.get("probe:cheap", {})
expected = {
    "delegation_surface": "established",
    "depth_control": "assumed_absent",
    "concurrency": "established",
    "read_only": "unverified",
    "read_only_source": "none",
    "model": "observed",
    "depth": "observed",
}
if any(caps.get(k) != v for k, v in expected.items()):
    sys.exit(1)
PY
    then
        ok "a return with the three helper keys records them beside the derived read-only lever and observed flags"
    else
        bad "a return with the three helper keys records them beside the derived read-only lever and observed flags"
    fi

    if ledger "$dir" init --unit produce:doc --unit-path produce:doc=a.txt >/dev/null 2>&1; then ok "init opens a run after probe"; else bad "init opens a run after probe"; fi
    if grep -q '^probe:cheap' "$dir/.agent_spinner/roster.tsv"; then ok "init keeps probe rows"; else bad "init keeps probe rows"; fi
}

scenario_probe_accept_contract() {
    dir="$1"
    setup_repo "$dir"
    skill="$REPO_ROOT/plugins/ai_dev/skills/agent_spinner"
    ledger "$dir" init --probe --cheapest cheap >/dev/null 2>&1
    brief="$dir/.agent_spinner/briefs/probe:cheap.txt"
    token=$(token_of "$dir" probe:cheap)
    # Read the expected token from the brief's own declared-token line, not from
    # its last line: token_of's probe branch is that same last line, so a check
    # built on it could never go red.
    declared_token=$(sed -n 's/.*carries this token verbatim: //p' "$brief" | head -1)

    # Parse the invocation out of the rendered brief rather than naming it.
    line=$(grep -F 'accept --probe' "$brief" 2>/dev/null | head -1)
    invocation=$(printf '%s\n' "$line" | sed -n 's/.*\(accept --probe probe:[a-z0-9._-]* --stdin\).*/\1/p')
    check "the probe brief names the accept invocation for its own row" \
        test "$invocation" = "accept --probe probe:cheap --stdin"
    check "the probe brief still ends in the bare token" \
        test "$(tail -1 "$brief")" = "$declared_token"

    for file in SKILL.md references/run-protocol.md; do
        check "$file names the probe accept mode with the label ahead of --stdin" \
            grep -Fq 'accept --probe probe:<slug> --stdin' "$skill/$file"
        check "$file names the plain accept form with the label ahead of --stdin" \
            grep -Fq 'accept <label> --stdin' "$skill/$file"
    done

    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"}}'
    # shellcheck disable=SC2086  # the invocation parsed from the brief splits into argv on purpose
    if ledger "$dir" $invocation < "$dir/.agent_spinner/returns/probe:cheap.md" >/dev/null 2>&1; then
        ok "the invocation parsed from the brief accepts a relayed probe return"
    else
        bad "the invocation parsed from the brief accepts a relayed probe return"
    fi
    if grep -q '"delegation_surface": "established"' "$dir/.agent_spinner/probe.json"; then
        ok "the derived invocation records the probe capability"
    else
        bad "the derived invocation records the probe capability"
    fi

    dir2="$dir/plain"
    setup_repo "$dir2"
    ledger "$dir2" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$dir2" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$dir2" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir2" check:r)
    emit_return "$dir2" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir2" accept check:r --stdin < "$dir2/.agent_spinner/returns/check:r.md" >/dev/null 2>&1; then
        ok "plain accept <label> --stdin still validates a standard checker return"
    else
        bad "plain accept <label> --stdin still validates a standard checker return"
    fi
}

scenario_probe_containment() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --probe --cheapest cheap >/dev/null 2>&1
    brief="$dir/.agent_spinner/briefs/probe:cheap.txt"
    # Read the expected token from the brief's own declared-token line, not from
    # its last line: token_of's probe branch is that same last line, so a check
    # built on it could never go red.
    declared_token=$(sed -n 's/.*carries this token verbatim: //p' "$brief" | head -1)
    if grep -Fq 'Read only this probe brief and the host spawn surface and tool list you observe for the capability probe. Read no `.agent_spinner` run state, no other row'"'"'s brief or return, and never the ledger; write no file and run no shell command that writes.' "$brief"; then
        ok "the probe brief carries the containment block naming its admitted inputs and forbidding run state, other returns, the ledger, and writes"
    else
        bad "the probe brief carries the containment block naming its admitted inputs and forbidding run state, other returns, the ledger, and writes"
    fi
    if grep -Fq 'Report what you observed without writing a file' "$brief"; then
        ok "the probe brief keeps its no-write-file sentence beside the containment block"
    else
        bad "the probe brief keeps its no-write-file sentence beside the containment block"
    fi
    if grep -Fq 'Read no environment variable, configuration file, credential file, or secret store, and run no command that prints one' "$brief"; then
        ok "the probe brief keeps its credential sentence beside the containment block"
    else
        bad "the probe brief keeps its credential sentence beside the containment block"
    fi
    check "the probe brief with the containment block still ends in the bare token" \
        test "$(tail -1 "$brief")" = "$declared_token"
}

scenario_brief_lint() {
    dir="$1"
    setup_repo "$dir"
    printf 'shared one\n' > "$dir/shared.txt"
    ledger "$dir" init --unit produce:a --unit produce:b >/dev/null 2>&1
    ledger "$dir" brief produce:a --shared-file "$dir/shared.txt" --body "A" >/dev/null 2>&1
    printf 'shared two\n' > "$dir/shared.txt"
    if ledger "$dir" brief produce:b --shared-file "$dir/shared.txt" --body "B" >/dev/null 2>&1; then bad "differing shared block refused"; else ok "differing shared block refused"; fi

    dir2="$dir/second"
    setup_repo "$dir2"
    ledger "$dir2" init --unit produce:a >/dev/null 2>&1
    if ledger "$dir2" brief produce:a --body "A" --permit-path a.txt --forbid-path a.txt >/dev/null 2>&1; then bad "permit and forbid path refused"; else ok "permit and forbid path refused"; fi
    check "path refusal writes no brief" test ! -f "$dir2/.agent_spinner/briefs/produce:a.txt"
    if ledger "$dir2" brief produce:a --body "A" --permit-command "make lint" --forbid-command "make lint" >/dev/null 2>&1; then bad "permit and forbid command refused"; else ok "permit and forbid command refused"; fi
    check "command refusal writes no brief" test ! -f "$dir2/.agent_spinner/briefs/produce:a.txt"

    if ledger_has "$dir2" -i 'steering' brief produce:a --body "You will find the bug is real." --checker; then ok "checker steering word warns"; else bad "checker steering word warns"; fi
}

scenario_brief_contract() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$dir" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    text="$dir/.agent_spinner/briefs/check:r.txt"
    token=$(token_of "$dir" check:r)
    check "the closing block labels the token line" \
        grep -Fxq "Repeat the brief token: $token" "$text"
    check "the closing block names the brief key and its token" \
        grep -Fq 'The return'"'"'s `brief` key carries that token verbatim' "$text"
    check "the closing block lists the accepted status values" \
        grep -Fq 'status done | inability' "$text"
    check "the closing block lists the accepted verdict values" \
        grep -Fq 'verdict pass | fail' "$text"
    check "the closing block lists the accepted how set" \
        grep -Fq '`how` takes full | searched | unreachable' "$text"
    check "the closing block lists the accepted checklist verdict set" \
        grep -Fq '`verdict` takes pass | fail' "$text"
    check "the closing block renders the run's severity ladder" \
        grep -Fq '`severity` takes blocker | major | minor' "$text"
    check "the closing block states the two-to-four fork option bound" \
        grep -Fq '2 to 4 option objects' "$text"
    check "the closing block states the examined fields" \
        grep -Fq -- '- examined: objects with `path`, `how`, `receipt`;' "$text"
    check "the closing block states the checklist fields" \
        grep -Fq -- '- checklist: objects with `verdict`, `span`;' "$text"
    check "the closing block states the findings fields" \
        grep -Fq -- '- findings: objects with `claim`, `severity`, `quote`, `anchor`, `verdict`, `confidence`, `claim_type`;' "$text"
    check "the closing block states the forks fields" \
        grep -Fq -- '- forks: objects with `issue`, `options`, `preferred`, `passages`;' "$text"
    check "the closing block states the fork option fields" \
        grep -Fq 'each with `id`, `text`, and `cost`' "$text"
    check "the closing block states the fork passage fields" \
        grep -Fq 'one or more objects each with `text` and `anchor`' "$text"
    check "the closing block states the objections fields" \
        grep -Fq -- '- objections: objects with `text`, `fork`, `option`;' "$text"
    for key in examined checklist findings forks objections; do
        check "the closing block renders the $key object shape" \
            grep -Fq -- "- $key: objects with" "$text"
    done
    check "the closing block leaves confirmations out of the template" \
        not grep -Fq 'confirmations' "$text"
    check "the closing block leaves gaps out of the template" \
        not grep -Fq '`gaps`' "$text"
    check "a read-only checker brief carries no file-write channel" \
        not grep -Fq 'Return channel: write returns/' "$text"
    check "a read-only checker brief says its final message ends with the END line" \
        grep -Fq 'Return channel: end your final message with the return json block and then the line END check:r as its last line.' "$text"
    check "a read-only checker brief carries no standalone END line" \
        not grep -Fq 'End with: END' "$text"

    ledger "$dir" dispatch check:r >/dev/null 2>&1
    emit_return "$dir" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"checklist":[{"n":1,"verdict":"pass","span":"a.txt:1"}],"findings":[{"claim":"one defect","severity":"minor","quote":"alpha","anchor":"a.txt:1"}],"forks":[{"issue":"two ways","options":[{"id":"a","text":"the first way","cost":"small"},{"id":"b","text":"the second way","cost":"large"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"a"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "a return built from the rendered contract is accepted"
    else
        bad "a return built from the rendered contract is accepted"
    fi
    emit_return "$dir" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"checklist":[{"n":1,"verdict":"pass","span":"a.txt:1"}],"findings":[{"claim":"one defect","severity":"minor","quote":"alpha","anchor":"a.txt:1"}],"forks":[{"issue":"two ways","options":[{"id":"a","cost":"small"},{"id":"b","text":"the second way","cost":"large"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"a"}]}'
    check "an option with no rendered text is refused" \
        ledger_has "$dir" "fork option 'a' has no text" accept check:r
}

scenario_brief_obligation_contract() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --obligation a.txt --obligation NOTES.md >/dev/null 2>&1
    text="$dir/.agent_spinner/briefs/produce:a.txt"
    check "the closing block lists the first obligation path verbatim" \
        grep -Fq 'Obligation paths that must appear in `examined`: a.txt, NOTES.md.' "$text"
    check "the closing block states an examined path must resolve to a recorded input version" \
        grep -Fq 'must resolve to a recorded input version copy' "$text"
    check "the closing block states every obligation path must appear in examined" \
        grep -Fq 'every path passed to `brief --obligation` must appear in `examined`' "$text"

    ledger "$dir" brief produce:b --body "B" >/dev/null 2>&1
    plain="$dir/.agent_spinner/briefs/produce:b.txt"
    check "a brief with no obligations states the recorded-input-version rule" \
        grep -Fq 'must resolve to a recorded input version copy' "$plain"
    check "a brief with no obligations renders no obligation paths line" \
        not grep -Fq 'Obligation paths that must appear' "$plain"
    check "a brief with no obligations names no obligation path" \
        not grep -Fq 'NOTES.md' "$plain"
}

scenario_findings_schema() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt --obligation a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"findings":[{"claim":"one defect","severity":"major","quote":"alpha","anchor":"a.txt","verdict":"narrowed","confidence":"medium","claim_type":"residual"}]}'
    if ledger "$dir" accept produce:a >/dev/null 2>&1; then
        ok "a finding with all seven fields is accepted"
    else
        bad "a finding with all seven fields is accepted"
    fi
    if grep -q '"verdict": "narrowed"' "$dir/.agent_spinner/ledger.jsonl" && grep -q '"confidence": "medium"' "$dir/.agent_spinner/ledger.jsonl" && grep -q '"claim_type": "residual"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "all seven finding fields are recorded"
    else
        bad "all seven finding fields are recorded"
    fi
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"findings":[{"claim":"one defect","severity":"major","quote":"alpha","anchor":"a.txt","verdict":"maybe"}]}'
    if ledger "$dir" accept produce:a >/dev/null 2>&1; then
        bad "a verdict outside the C2 set is rejected"
    else
        ok "a verdict outside the C2 set is rejected"
    fi
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"findings":[{"claim":"one defect","severity":"major","quote":"alpha","anchor":"a.txt","claim_type":"guess"}]}'
    if ledger "$dir" accept produce:a >/dev/null 2>&1; then
        bad "a claim_type outside the C8 set is rejected"
    else
        ok "a claim_type outside the C8 set is rejected"
    fi
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"findings":[{"claim":"one defect","severity":"major","quote":"alpha","anchor":"a.txt"}]}'
    if ledger "$dir" accept produce:a >/dev/null 2>&1; then
        ok "a legacy four-field finding is accepted"
    else
        bad "a legacy four-field finding is accepted"
    fi
    if grep -q '"defaults": \["verdict", "confidence", "claim_type"\]' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "the legacy default is recorded"
    else
        bad "the legacy default is recorded"
    fi
}

scenario_brief_writer_channel() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:w --unit-path produce:w=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:w --body "W" --target a.txt >/dev/null 2>&1
    text="$dir/.agent_spinner/briefs/produce:w.txt"
    channel_line=$(grep -F 'Return channel: write ' "$text" | head -1)
    channel_path=$(printf '%s\n' "$channel_line" | sed -n 's/^Return channel: write \(.*\) as your last act;.*$/\1/p')
    if [ -n "$channel_path" ] && [ "${channel_path#/}" != "$channel_path" ] && [ "${channel_path%/.agent_spinner/returns/produce:w.md}" != "$channel_path" ]; then
        ok "a writer brief names the absolute .agent_spinner/returns path"
    else
        bad "a writer brief names the absolute .agent_spinner/returns path (got: $channel_line)"
    fi
    check "a writer brief says its return file ends with the END line" \
        grep -Fq 'that file holds the return json block and then the line END produce:w as its last line.' "$text"
    check "a writer brief carries no standalone END line" \
        not grep -Fq 'End with: END' "$text"
    check "a writer brief carries no start-marker line" \
        not grep -Eiq 'start[- ]marker|\.agent_spinner/returns/produce:w\.start' "$text"
    ledger "$dir" dispatch produce:w >/dev/null 2>&1
    token=$(token_of "$dir" produce:w)
    if [ -n "$channel_path" ]; then
        "$PY" "$HELPER" "$channel_path" "produce:w" "$token"
    fi
    if ledger "$dir" accept produce:w >/dev/null 2>&1; then
        ok "a return written at the brief's channel path is accepted with no manual move"
    else
        bad "a return written at the brief's channel path is accepted with no manual move"
    fi
}

scenario_brief_materializes_inputs() {
    dir="$1"
    setup_repo "$dir"
    printf 'The request body.\n' > "$dir/request-src.txt"
    printf 'The intent body.\n' > "$dir/intent-src.txt"
    ledger "$dir" init --unit produce:a --unit check:c --unit-path produce:a=a.txt --unit-path check:c=a.txt --request "$dir/request-src.txt" --intent "$dir/intent-src.txt" >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" brief check:c --body "Check produce:a." --target a.txt --kind reader --relay produce:a >/dev/null 2>&1
    relay_copy="$dir/.agent_spinner/snapshots/inputs/check:c/returns/produce:a.md"
    request_copy="$dir/.agent_spinner/snapshots/inputs/check:c/request.txt"
    intent_copy="$dir/.agent_spinner/snapshots/inputs/check:c/intent.md"
    check "brief --relay materializes the relayed return under snapshots/inputs/<label>/returns" test -f "$relay_copy"
    check "brief --relay materializes request.txt" test -f "$request_copy"
    check "brief --relay materializes intent.md" test -f "$intent_copy"
    check "the materialized relay copy matches the accepted return" cmp -s "$dir/.agent_spinner/returns/produce:a.md" "$relay_copy"
    brief="$dir/.agent_spinner/briefs/check:c.txt"
    check "the rendered brief names the absolute relay copy path" grep -Fq "$relay_copy" "$brief"
    check "the rendered brief names the absolute request path" grep -Fq "$request_copy" "$brief"
    check "the rendered brief names the absolute intent path" grep -Fq "$intent_copy" "$brief"
    ledger "$dir" dispatch check:c >/dev/null 2>&1
    token=$(token_of "$dir" check:c)
    emit_return "$dir" check:c "$token" '{"examined":[{"path":"returns/produce:a.md","how":"full","receipt":"Return for produce:a."}]}'
    if ledger "$dir" accept check:c >/dev/null 2>&1; then
        ok "accept takes a receipt quoting a verbatim line from the copied relayed return"
    else
        bad "accept takes a receipt quoting a verbatim line from the copied relayed return"
    fi
    write_format_a "$dir/fmt-a.json"
    "$PY" - "$relay_copy" "$request_copy" "$intent_copy" "$dir/log.jsonl" <<'PY'
import json
import sys

paths = sys.argv[1:4]
with open(sys.argv[4], "w") as fh:
    for index, path in enumerate(paths):
        fh.write(json.dumps({"kind": "call", "at": "2026-01-01T00:00:0%d+00:00" % index, "call": {"tool": "reader", "args": {"target": path}}}) + "\n")
PY
    if ledger "$dir" accept check:c --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1 && "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
expected = {
    ".agent_spinner/snapshots/inputs/check:c/returns/produce:a.md",
    ".agent_spinner/snapshots/inputs/check:c/request.txt",
    ".agent_spinner/snapshots/inputs/check:c/intent.md",
}
ok = not audit["outside_reads"] and expected <= set(audit["full_reads"])
sys.exit(0 if ok else 1)
PY
    then
        ok "an audit of reads of the rendered absolute paths records no outside read"
    else
        bad "an audit of reads of the rendered absolute paths records no outside read"
    fi
    rm "$dir/.agent_spinner/returns/produce:a.md"
    out=$(ledger "$dir" brief check:c --body "Check again." --target a.txt --kind reader --relay produce:a 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq ".agent_spinner/returns/produce:a.md" && ! printf '%s\n' "$out" | grep -Fq "Traceback"; then
        ok "brief --relay refuses a missing relayed return with a named error"
    else
        bad "brief --relay refuses a missing relayed return with a named error (rc=$rc)"
    fi
}

scenario_brief_withheld_inputs() {
    dir="$1"
    setup_repo "$dir"
    printf 'The request body.\n' > "$dir/request-src.txt"
    printf 'The intent body.\n' > "$dir/intent-src.txt"
    ledger "$dir" init --unit produce:a --unit check:w --unit check:n --unit-path produce:a=a.txt --request "$dir/request-src.txt" --intent "$dir/intent-src.txt" >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    printf 'the withheld hypothesis\n' | ledger "$dir" brief check:w --body "Blind pass." --kind reader --relay produce:a --withheld >/dev/null 2>&1
    wdir="$dir/.agent_spinner/snapshots/inputs/check:w"
    check "a withheld row holds no relayed return copy" test ! -e "$wdir/returns/produce:a.md"
    check "a withheld row holds no request.txt copy" test ! -e "$wdir/request.txt"
    check "a withheld row holds no intent.md copy" test ! -e "$wdir/intent.md"
    wbrief="$dir/.agent_spinner/briefs/check:w.txt"
    check "a withheld brief names no relayed return path" not grep -Fq "snapshots/inputs/check:w/returns/produce:a.md" "$wbrief"
    check "a withheld brief names no request path" not grep -Fq "snapshots/inputs/check:w/request.txt" "$wbrief"
    check "a withheld brief names no intent path" not grep -Fq "snapshots/inputs/check:w/intent.md" "$wbrief"
    if "$PY" - "$dir/.agent_spinner/roster.tsv" <<'PY'
import json
import sys

row = None
for line in open(sys.argv[1]):
    parts = line.rstrip("\n").split("\t")
    if parts and parts[0] == "check:w":
        row = parts
if row is None:
    raise SystemExit(1)
versions = json.loads(row[9] if len(row) > 9 and row[9] else "{}")
relayed = versions.get("relayed") or {}
withheld = versions.get("withheld") or []
hashes = [v for v in relayed.values() if v]
hashes.extend(v for k, v in versions.items() if k in ("request", "intent", "target", "acceptance") and v)
ok = not relayed and len(withheld) == 1 and not hashes
sys.exit(0 if ok else 1)
PY
    then
        ok "a withheld row's input_versions carries only the withheld hash"
    else
        bad "a withheld row's input_versions carries only the withheld hash"
    fi
    ledger "$dir" brief check:w --body "Relay pass." --kind reader --relay produce:a >/dev/null 2>&1
    check "a re-briefed withheld row first materializes the relayed inputs" test -f "$wdir/request.txt"
    printf 'the withheld hypothesis\n' | ledger "$dir" brief check:w --body "Blind pass again." --kind reader --relay produce:a --withheld >/dev/null 2>&1
    check "a withheld re-brief clears the stale relayed return copy" test ! -e "$wdir/returns/produce:a.md"
    check "a withheld re-brief clears the stale request.txt copy" test ! -e "$wdir/request.txt"
    check "a withheld re-brief clears the stale intent.md copy" test ! -e "$wdir/intent.md"
    check "a withheld re-brief names no relayed return path" not grep -Fq "snapshots/inputs/check:w/returns/produce:a.md" "$wbrief"
    check "a withheld re-brief names no request path" not grep -Fq "snapshots/inputs/check:w/request.txt" "$wbrief"
    check "a withheld re-brief names no intent path" not grep -Fq "snapshots/inputs/check:w/intent.md" "$wbrief"
    ledger "$dir" brief check:n --body "Relay pass." --kind reader --relay produce:a >/dev/null 2>&1
    ndir="$dir/.agent_spinner/snapshots/inputs/check:n"
    check "a no-relay re-brief starts from materialized relayed inputs" test -f "$ndir/request.txt"
    ledger "$dir" brief check:n --body "No relay pass." --kind reader >/dev/null 2>&1
    check "a brief with no --relay holds no relayed return copy" test ! -e "$ndir/returns/produce:a.md"
    check "a brief with no --relay holds no request.txt copy" test ! -e "$ndir/request.txt"
    check "a brief with no --relay holds no intent.md copy" test ! -e "$ndir/intent.md"
    nbrief="$dir/.agent_spinner/briefs/check:n.txt"
    check "a brief with no --relay names no relayed return path" not grep -Fq "snapshots/inputs/check:n/returns/produce:a.md" "$nbrief"
    check "a brief with no --relay names no request path" not grep -Fq "snapshots/inputs/check:n/request.txt" "$nbrief"
    check "a brief with no --relay names no intent path" not grep -Fq "snapshots/inputs/check:n/intent.md" "$nbrief"
}

scenario_brief_reserved_inputs() {
    dir="$1"
    setup_repo "$dir"
    mkdir -p "$dir/returns"
    printf 'source return bytes\n' > "$dir/returns/produce:a.md"
    printf 'The request body.\n' > "$dir/request-src.txt"
    printf 'The intent body.\n' > "$dir/intent-src.txt"
    ledger "$dir" init --unit produce:a --unit check:c --unit check:r --unit produce:k --unit-path produce:a=a.txt --unit-path check:c=a.txt --request "$dir/request-src.txt" --intent "$dir/intent-src.txt" >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" brief check:c --body "Check produce:a." --target a.txt --kind reader --relay produce:a >/dev/null 2>&1
    relay_copy="$dir/.agent_spinner/snapshots/inputs/check:c/returns/produce:a.md"
    request_copy="$dir/.agent_spinner/snapshots/inputs/check:c/request.txt"
    cp "$relay_copy" "$dir/relay-before.txt"
    cp "$request_copy" "$dir/request-before.txt"
    out=$(ledger "$dir" snapshot check:c returns/produce:a.md 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "snapshots/inputs/check:c/returns/produce:a.md"; then
        ok "snapshot refuses a path reserved for the materialized relayed return"
    else
        bad "snapshot refuses a path reserved for the materialized relayed return (rc=$rc)"
    fi
    check "the materialized relayed return keeps its bytes" cmp -s "$relay_copy" "$dir/relay-before.txt"
    escape_dir="$(dirname "$dir")/check:c"
    mkdir -p "$escape_dir"
    printf 'EVIL OVERWRITE\n' > "$escape_dir/request.txt"
    out=$(ledger "$dir" snapshot check:c ../check:c/request.txt 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "snapshots/inputs/check:c/request.txt"; then
        ok "snapshot refuses a traversal path resolving to a reserved materialized input"
    else
        bad "snapshot refuses a traversal path resolving to a reserved materialized input (rc=$rc)"
    fi
    check "the materialized request.txt keeps its bytes after the traversal refusal" cmp -s "$request_copy" "$dir/request-before.txt"
    rm -rf "$escape_dir"
    out=$(ledger "$dir" brief check:r --body "Check again." --target request.txt --kind reader --relay produce:a 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "snapshots/inputs/check:r/request.txt"; then
        ok "a reader-row brief --target refuses a path reserved for request.txt"
    else
        bad "a reader-row brief --target refuses a path reserved for request.txt (rc=$rc)"
    fi
    check "the materialized request.txt keeps its bytes" cmp -s "$request_copy" "$dir/request-before.txt"
    out=$(ledger "$dir" brief produce:k --body "Read as a reader." --target request.txt --kind reader 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "snapshots/inputs/produce:k/request.txt"; then
        ok "a brief declaring --kind reader refuses a reserved --target path"
    else
        bad "a brief declaring --kind reader refuses a reserved --target path (rc=$rc)"
    fi
}

scenario_brief_acceptance_refusals() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r >/dev/null 2>&1
    outside="$(dirname "$dir")/acceptance-outside.md"
    printf -- '- The item lands.\n' > "$outside"
    out=$(ledger "$dir" brief check:r --checker --body "1. The item lands." --acceptance "$outside" 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "resolves outside the project"; then
        ok "a brief --acceptance source outside the project is refused"
    else
        bad "a brief --acceptance source outside the project is refused (rc=$rc)"
    fi
    check "the refused outside acceptance source leaves no copy in the snapshots tree" \
        test ! -e "$dir/.agent_spinner/snapshots/inputs/acceptance-outside.md"
    printf -- '- The item lands.\n' > "$dir/request.txt"
    out=$(ledger "$dir" brief check:r --checker --body "1. The item lands." --acceptance request.txt 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "reserved snapshot input"; then
        ok "a brief --acceptance source resolving to a reserved snapshot input is refused"
    else
        bad "a brief --acceptance source resolving to a reserved snapshot input is refused (rc=$rc)"
    fi
}

scenario_brief_reserved_nested_labels() {
    dir="$1"
    setup_repo "$dir"
    printf 'The request body.\n' > "$dir/request-src.txt"
    printf 'The intent body.\n' > "$dir/intent-src.txt"
    ledger "$dir" init --unit produce:a --unit 'produce:a/b' --unit check:c --unit check:r --unit 'check:sub/dir' --unit-path produce:a=a.txt --unit-path 'produce:a/b=a.txt' --request "$dir/request-src.txt" --intent "$dir/intent-src.txt" >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" brief 'produce:a/b' --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch 'produce:a/b' >/dev/null 2>&1
    token=$(token_of "$dir" 'produce:a/b')
    mkdir -p "$dir/.agent_spinner/returns/produce:a"
    emit_return "$dir" 'produce:a/b' "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept 'produce:a/b' >/dev/null 2>&1
    ledger "$dir" brief 'check:sub/dir' --body "Check." --target a.txt --kind reader --relay produce:a >/dev/null 2>&1
    nested_copy="$dir/.agent_spinner/snapshots/inputs/check:sub/dir/returns/produce:a.md"
    check "a label containing a slash materializes its relayed return" test -f "$nested_copy"
    cp "$nested_copy" "$dir/nested-before.txt"
    mkdir -p "$dir/returns"
    printf 'SOURCE OVERWRITE\n' > "$dir/returns/produce:a.md"
    out=$(ledger "$dir" snapshot 'check:sub/dir' returns/produce:a.md 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "snapshots/inputs/check:sub/dir/returns/produce:a.md"; then
        ok "snapshot refuses a reserved path for a label containing a slash"
    else
        bad "snapshot refuses a reserved path for a label containing a slash (rc=$rc)"
    fi
    check "the slash-label materialized copy keeps its bytes" cmp -s "$nested_copy" "$dir/nested-before.txt"
    ledger "$dir" brief check:c --body "Check." --target a.txt --kind reader --relay 'produce:a/b' >/dev/null 2>&1
    relay_nested="$dir/.agent_spinner/snapshots/inputs/check:c/returns/produce:a/b.md"
    check "a relay label containing a slash materializes under returns" test -f "$relay_nested"
    cp "$relay_nested" "$dir/relay-nested-before.txt"
    out=$(ledger "$dir" snapshot check:c returns/produce:a/b.md 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "snapshots/inputs/check:c/returns/produce:a/b.md"; then
        ok "snapshot refuses a reserved path for a slash-containing relay label"
    else
        bad "snapshot refuses a reserved path for a slash-containing relay label (rc=$rc)"
    fi
    check "the nested relayed return keeps its bytes after the snapshot refusal" cmp -s "$relay_nested" "$dir/relay-nested-before.txt"
    out=$(ledger "$dir" snapshot check:c returns/PRODUCE:A/B.MD 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "reserved snapshot input"; then
        ok "snapshot refuses a case-variant reserved nested return path"
    else
        bad "snapshot refuses a case-variant reserved nested return path (rc=$rc)"
    fi
    check "the nested relayed return keeps its bytes after the case-variant snapshot refusal" cmp -s "$relay_nested" "$dir/relay-nested-before.txt"
    ledger "$dir" brief check:r --body "Read." --target a.txt --kind reader >/dev/null 2>&1
    out=$(ledger "$dir" brief check:r --body "Check again." --target returns/PRODUCE:A/B.MD --kind reader --relay 'produce:a/b' 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "reserved snapshot input"; then
        ok "a re-brief --target refuses a case-variant reserved nested return path"
    else
        bad "a re-brief --target refuses a case-variant reserved nested return path (rc=$rc)"
    fi
    check "the nested relayed return keeps its bytes after the brief refusal" cmp -s "$relay_nested" "$dir/relay-nested-before.txt"
    printf 'the withheld hypothesis\n' | ledger "$dir" brief check:c --body "Blind." --kind reader --relay 'produce:a/b' --withheld >/dev/null 2>&1
    check "a withheld re-brief clears a nested relayed return copy" test ! -e "$relay_nested"
}

scenario_reader_two_inputs() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$dir" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r b.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"},{"path":"b.txt","how":"full","receipt":"gamma"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "one reading row records a receipt for each of two inputs"
    else
        bad "one reading row records a receipt for each of two inputs"
    fi

    dir2="$dir/altered"
    setup_repo "$dir2"
    ledger "$dir2" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$dir2" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$dir2" snapshot check:r b.txt >/dev/null 2>&1
    ledger "$dir2" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir2" check:r)
    emit_return "$dir2" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"},{"path":"b.txt","how":"full","receipt":"delta"}]}'
    out=$(ledger "$dir2" accept check:r 2>&1)
    if printf '%s\n' "$out" | grep -Fq 'receipt for b.txt is missing from the recorded input version'; then
        ok "an altered receipt for one of two inputs is refused"
    else
        bad "an altered receipt for one of two inputs is refused"
    fi
}

scenario_snapshot_receipt() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit check:s >/dev/null 2>&1
    ledger "$dir" brief check:s --body "S" >/dev/null 2>&1
    check "the brief records no input for the reading row" \
        test ! -e "$dir/.agent_spinner/snapshots/inputs/check:s/a.txt"
    ledger "$dir" snapshot check:s a.txt >/dev/null 2>&1
    check "snapshot records the reading row's input" \
        test -f "$dir/.agent_spinner/snapshots/inputs/check:s/a.txt"
    printf 'changed\n' > "$dir/a.txt"
    ledger "$dir" dispatch check:s >/dev/null 2>&1
    token=$(token_of "$dir" check:s)
    emit_return "$dir" check:s "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir" accept check:s >/dev/null 2>&1; then
        ok "a receipt matching the snapshot copy is accepted after the live file changed"
    else
        bad "a receipt matching the snapshot copy is accepted after the live file changed"
    fi

    dir2="$dir/live"
    setup_repo "$dir2"
    ledger "$dir2" init --unit check:s >/dev/null 2>&1
    ledger "$dir2" brief check:s --body "S" >/dev/null 2>&1
    ledger "$dir2" snapshot check:s a.txt >/dev/null 2>&1
    printf 'changed\n' > "$dir2/a.txt"
    ledger "$dir2" dispatch check:s >/dev/null 2>&1
    token=$(token_of "$dir2" check:s)
    emit_return "$dir2" check:s "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"changed"}]}'
    if ledger "$dir2" accept check:s >/dev/null 2>&1; then
        bad "a receipt matching only the live file is refused"
    else
        ok "a receipt matching only the live file is refused"
    fi
}

scenario_placeholder_tag_receipt() {
    dir="$1"
    setup_repo "$dir"
    # The placeholder slots stay out of the recorded input so the refusal still
    # comes from the angle-bracket placeholder guard, not the recorded-input
    # lookup that now exempts a verbatim line (task agent-spinner_quoted-placeholder-words).
    printf '<div id="confirm-overlay">\n</div>\n' > "$dir/a.txt"
    ledger "$dir" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$dir" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)

    if "$PY" - <<'PY'
import re

raise SystemExit(0 if re.match(r"^<[^>]+>$", '<div id="confirm-overlay">') else 1)
PY
    then
        ok "the pre-fix angle-bracket predicate rejects the HTML element receipt"
    else
        bad "the pre-fix angle-bracket predicate rejects the HTML element receipt"
    fi

    emit_return "$dir" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"<div id=\"confirm-overlay\">"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "a verbatim HTML element receipt from the recorded input is accepted"
    else
        bad "a verbatim HTML element receipt from the recorded input is accepted"
    fi

    for slot in '<path>' '<label>'; do
        emit_return "$dir" check:r "$token" "{\"examined\":[{\"path\":\"a.txt\",\"how\":\"full\",\"receipt\":\"$slot\"}]}"
        out=$(ledger "$dir" accept check:r 2>&1)
        rc=$?
        if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq 'examined receipt is a placeholder'; then
            ok "a $slot examined receipt is refused by the placeholder guard"
        else
            bad "a $slot examined receipt is refused by the placeholder guard (rc=$rc out=$out)"
        fi
    done
}

scenario_quoted_placeholder_words() {
    dir="$1"
    sentence='Target: 4.2M (TBD, to be confirmed by finance).'

    d="$dir/sentence"
    setup_repo "$d"
    printf '%s\n' "$sentence" > "$d/a.txt"
    ledger "$d" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$d" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$d" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$d" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$d" check:r)
    spec=$(printf '{"examined":[{"path":"a.txt","how":"full","receipt":"%s"}],"checklist":[{"n":1,"verdict":"pass","span":"%s"}],"findings":[{"claim":"the finance target is unconfirmed","severity":"major","quote":"%s","anchor":"a.txt"}]}' "$sentence" "$sentence" "$sentence")
    emit_return "$d" check:r "$token" "$spec"
    if ledger "$d" accept check:r >/dev/null 2>&1; then
        ok "a receipt, span, and finding quote repeating a TBD sentence are accepted"
    else
        bad "a receipt, span, and finding quote repeating a TBD sentence are accepted"
    fi

    d="$dir/whole-todo"
    setup_repo "$d"
    printf 'TODO\n' > "$d/a.txt"
    ledger "$d" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$d" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$d" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$d" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$d" check:r)
    emit_return "$d" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"TODO"}]}'
    if ledger "$d" accept check:r >/dev/null 2>&1; then
        ok "an examined receipt quoting a recorded TODO line is accepted"
    else
        bad "an examined receipt quoting a recorded TODO line is accepted"
    fi

    d="$dir/comment-quote"
    setup_repo "$d"
    printf '<!-- TODO -->\n<!-- a note -->\n' > "$d/a.txt"
    ledger "$d" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$d" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$d" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$d" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$d" check:r)
    for receipt in '<!-- TODO -->' '<!-- a note -->'; do
        spec=$(printf '{"examined":[{"path":"a.txt","how":"full","receipt":"%s"}]}' "$receipt")
        emit_return "$d" check:r "$token" "$spec"
        if ledger "$d" accept check:r >/dev/null 2>&1; then
            ok "an HTML comment receipt ($receipt) from the recorded input is accepted"
        else
            bad "an HTML comment receipt ($receipt) from the recorded input is accepted"
        fi
    done

    d="$dir/comment-empty"
    setup_repo "$d"
    printf '<!---->\n<!-- -->\n' > "$d/a.txt"
    ledger "$d" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$d" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$d" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$d" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$d" check:r)
    for receipt in '<!---->' '<!-- -->'; do
        spec=$(printf '{"examined":[{"path":"a.txt","how":"full","receipt":"%s"}]}' "$receipt")
        emit_return "$d" check:r "$token" "$spec"
        out=$(ledger "$d" accept check:r 2>&1)
        rc=$?
        if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq 'examined receipt is a placeholder'; then
            ok "an empty HTML comment receipt ($receipt) is refused as a placeholder"
        else
            bad "an empty HTML comment receipt ($receipt) is refused as a placeholder (rc=$rc out=$out)"
        fi
    done

    d="$dir/path-todo"
    setup_repo "$d"
    ledger "$d" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$d" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$d" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$d" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$d" check:r)
    emit_return "$d" check:r "$token" '{"examined":[{"path":"TODO","how":"full","receipt":"alpha"}]}'
    out=$(ledger "$d" accept check:r 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq 'examined path is a placeholder'; then
        ok "an examined path of TODO is refused as a placeholder"
    else
        bad "an examined path of TODO is refused as a placeholder (rc=$rc out=$out)"
    fi

    d="$dir/option-todo"
    setup_repo "$d"
    ledger "$d" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$d" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$d" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$d" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$d" check:r)
    emit_return "$d" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"forks":[{"issue":"pick one","options":[{"id":"todo","text":"first","cost":"none"},{"id":"other","text":"second","cost":"none"}],"preferred":"other","passages":[{"text":"alpha","anchor":"a.txt"}]}]}'
    out=$(ledger "$d" accept check:r 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq 'fork option id is a placeholder'; then
        ok "a fork option id of todo is refused as a placeholder"
    else
        bad "a fork option id of todo is refused as a placeholder (rc=$rc out=$out)"
    fi

    d="$dir/filled-names"
    setup_repo "$d"
    mkdir -p "$d/docs"
    printf 'guide\n' > "$d/docs/todo-guide.md"
    ledger "$d" init --unit check:r --unit-path check:r=docs/todo-guide.md >/dev/null 2>&1
    ledger "$d" brief check:r --body "B" --target docs/todo-guide.md --kind reader >/dev/null 2>&1
    ledger "$d" snapshot check:r docs/todo-guide.md >/dev/null 2>&1
    ledger "$d" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$d" check:r)
    emit_return "$d" check:r "$token" '{"examined":[{"path":"docs/todo-guide.md","how":"full","receipt":"guide"}],"forks":[{"issue":"pick one","options":[{"id":"todo-guide","text":"first","cost":"none"},{"id":"other","text":"second","cost":"none"}],"preferred":"todo-guide","passages":[{"text":"guide","anchor":"docs/todo-guide.md"}]}]}'
    if ledger "$d" accept check:r >/dev/null 2>&1; then
        ok "a filled path docs/todo-guide.md and option id todo-guide are accepted"
    else
        bad "a filled path docs/todo-guide.md and option id todo-guide are accepted"
    fi

    d="$dir/span-markers"
    setup_repo "$d"
    ledger "$d" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$d" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$d" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$d" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$d" check:r)
    for val in TODO TBD FIXME XXX ... '<path>'; do
        spec=$(printf '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"checklist":[{"n":1,"verdict":"pass","span":"%s"}]}' "$val")
        emit_return "$d" check:r "$token" "$spec"
        out=$(ledger "$d" accept check:r 2>&1)
        rc=$?
        if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq 'checklist line cites a placeholder span'; then
            ok "a span holding only $val is refused as a placeholder"
        else
            bad "a span holding only $val is refused as a placeholder (rc=$rc out=$out)"
        fi
    done

    for field in claim quote anchor; do
        d="$dir/$field-markers"
        setup_repo "$d"
        ledger "$d" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
        ledger "$d" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
        ledger "$d" snapshot check:r a.txt >/dev/null 2>&1
        ledger "$d" dispatch check:r >/dev/null 2>&1
        token=$(token_of "$d" check:r)
        for val in TODO TBD FIXME XXX ... '<path>'; do
            case "$field" in
                claim) spec=$(printf '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"findings":[{"claim":"%s","severity":"major","quote":"q","anchor":"a.txt"}]}' "$val") ;;
                quote) spec=$(printf '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"findings":[{"claim":"claim","severity":"major","quote":"%s","anchor":"a.txt"}]}' "$val") ;;
                anchor) spec=$(printf '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"findings":[{"claim":"claim","severity":"major","quote":"q","anchor":"%s"}]}' "$val") ;;
            esac
            emit_return "$d" check:r "$token" "$spec"
            out=$(ledger "$d" accept check:r 2>&1)
            rc=$?
            if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "finding $field is a placeholder"; then
                ok "a $field holding only $val is refused as a placeholder"
            else
                bad "a $field holding only $val is refused as a placeholder (rc=$rc out=$out)"
            fi
        done
    done

    d="$dir/receipt-markers"
    setup_repo "$d"
    ledger "$d" init --unit check:r --unit-path check:r=a.txt >/dev/null 2>&1
    ledger "$d" brief check:r --body "B" --target a.txt --kind reader >/dev/null 2>&1
    ledger "$d" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$d" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$d" check:r)
    for val in TODO TBD FIXME XXX ... '<path>'; do
        spec=$(printf '{"examined":[{"path":"a.txt","how":"full","receipt":"%s"}]}' "$val")
        emit_return "$d" check:r "$token" "$spec"
        out=$(ledger "$d" accept check:r 2>&1)
        rc=$?
        if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq 'examined receipt is a placeholder'; then
            ok "a receipt holding only $val and absent from the recorded input is refused"
        else
            bad "a receipt holding only $val and absent from the recorded input is refused (rc=$rc out=$out)"
        fi
    done
}

scenario_ansi_receipt() {
    dir="$1/csi"
    setup_repo "$dir"
    ledger "$dir" init --unit check:a >/dev/null 2>&1
    ledger "$dir" brief check:a --body "A" >/dev/null 2>&1
    printf 'alpha \033[31mbeta\033[0m gamma\n' > "$dir/a.txt"
    ledger "$dir" snapshot check:a a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a >/dev/null 2>&1
    token=$(token_of "$dir" check:a)
    emit_return "$dir" check:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha beta gamma"}]}'
    if ledger "$dir" accept check:a >/dev/null 2>&1; then
        ok "a visible receipt omitting ANSI CSI codes from a snapshot line is accepted"
    else
        bad "a visible receipt omitting ANSI CSI codes from a snapshot line is accepted"
    fi

    dir="$1/osc"
    setup_repo "$dir"
    ledger "$dir" init --unit check:a >/dev/null 2>&1
    ledger "$dir" brief check:a --body "A" >/dev/null 2>&1
    printf 'alpha \033]0;window title\007beta gamma\n' > "$dir/a.txt"
    ledger "$dir" snapshot check:a a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a >/dev/null 2>&1
    token=$(token_of "$dir" check:a)
    emit_return "$dir" check:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha beta gamma"}]}'
    if ledger "$dir" accept check:a >/dev/null 2>&1; then
        ok "a visible receipt omitting an OSC sequence from a snapshot line is accepted"
    else
        bad "a visible receipt omitting an OSC sequence from a snapshot line is accepted"
    fi

    dir="$1/raw"
    setup_repo "$dir"
    ledger "$dir" init --unit check:a >/dev/null 2>&1
    ledger "$dir" brief check:a --body "A" >/dev/null 2>&1
    printf 'alpha \033[31mbeta\033[0m gamma\n' > "$dir/a.txt"
    ledger "$dir" snapshot check:a a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a >/dev/null 2>&1
    token=$(token_of "$dir" check:a)
    emit_return "$dir" check:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha \u001b[31mbeta\u001b[0m gamma"}]}'
    if ledger "$dir" accept check:a >/dev/null 2>&1; then
        ok "a receipt carrying the raw ANSI escape bytes is still accepted"
    else
        bad "a receipt carrying the raw ANSI escape bytes is still accepted"
    fi

    dir="$1/mismatch"
    setup_repo "$dir"
    ledger "$dir" init --unit check:a >/dev/null 2>&1
    ledger "$dir" brief check:a --body "A" >/dev/null 2>&1
    printf 'alpha \033[31mbeta\033[0m gamma\n' > "$dir/a.txt"
    ledger "$dir" snapshot check:a a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a >/dev/null 2>&1
    token=$(token_of "$dir" check:a)
    emit_return "$dir" check:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha delta gamma"}]}'
    if ledger "$dir" accept check:a >/dev/null 2>&1; then
        bad "a receipt that does not match the visible line is refused"
    else
        ok "a receipt that does not match the visible line is refused"
    fi

    dir="$1/escape-only"
    setup_repo "$dir"
    ledger "$dir" init --unit check:a >/dev/null 2>&1
    ledger "$dir" brief check:a --body "A" >/dev/null 2>&1
    printf 'alpha \033[31mbeta\033[0m gamma\n' > "$dir/a.txt"
    ledger "$dir" snapshot check:a a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a >/dev/null 2>&1
    token=$(token_of "$dir" check:a)
    emit_return "$dir" check:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"\u001b[0m"}]}'
    if ledger "$dir" accept check:a >/dev/null 2>&1; then
        bad "an escape-only examined receipt is refused"
    else
        ok "an escape-only examined receipt is refused"
    fi
}

scenario_snapshot_after_dispatch() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --unit-path check:r=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "a snapshot taken before dispatch is accepted"
    else
        bad "a snapshot taken before dispatch is accepted"
    fi

    dir2="$dir/after"
    setup_repo "$dir2"
    ledger "$dir2" init --unit check:r --unit-path check:r=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir2" brief check:r --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir2" dispatch check:r >/dev/null 2>&1
    ledger "$dir2" snapshot check:r a.txt >/dev/null 2>&1
    if "$PY" - "$dir2/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
entry = (run.get("snapshots") or {}).get("check:r") or {}
stamp = entry.get("snapshotted_at", "")
if "." not in stamp:
    raise SystemExit("snapshot timestamp lacks a fractional-second component: %r" % stamp)
PY
    then
        ok "run.json records a fractional-second snapshot timestamp for the label"
    else
        bad "run.json records a fractional-second snapshot timestamp for the label"
    fi
    token=$(token_of "$dir2" check:r)
    emit_return "$dir2" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    out=$(ledger "$dir2" accept check:r 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "post-dispatch snapshot"; then
        ok "a snapshot taken after dispatch is refused at accept"
    else
        bad "a snapshot taken after dispatch is refused at accept (rc=$rc)"
    fi
    if printf '%s\n' "$out" | grep -Fq "a.txt"; then
        ok "the post-dispatch snapshot refusal names the examined path"
    else
        bad "the post-dispatch snapshot refusal names the examined path"
    fi

    dir3="$dir/pending"
    setup_repo "$dir3"
    ledger "$dir3" init --unit check:r --unit-path check:r=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir3" brief check:r --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir3" snapshot check:r a.txt >/dev/null 2>&1
    token=$(token_of "$dir3" check:r)
    emit_return "$dir3" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir3" accept check:r >/dev/null 2>&1; then
        ok "a snapshot on a pending row that was never dispatched stays accepted"
    else
        bad "a snapshot on a pending row that was never dispatched stays accepted"
    fi
}

scenario_snapshot_two_calls() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --unit-path check:r=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    ledger "$dir" snapshot check:r b.txt >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "a second snapshot merges paths and keeps the first path's own snapshot time"
    else
        bad "a second snapshot merges paths and keeps the first path's own snapshot time"
    fi

    dir2="$dir/merged"
    setup_repo "$dir2"
    ledger "$dir2" init --unit check:r --unit-path check:r=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir2" brief check:r --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir2" dispatch check:r >/dev/null 2>&1
    ledger "$dir2" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir2" snapshot check:r b.txt >/dev/null 2>&1
    token=$(token_of "$dir2" check:r)
    emit_return "$dir2" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    out=$(ledger "$dir2" accept check:r 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "post-dispatch snapshot" && printf '%s\n' "$out" | grep -Fq "a.txt"; then
        ok "a second snapshot keeps the first path in the post-dispatch check"
    else
        bad "a second snapshot keeps the first path in the post-dispatch check (rc=$rc)"
    fi
}

scenario_rebrief() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit sweep:docs --unit writer:draft --unit check:review >/dev/null 2>&1
    for label in sweep:docs writer:draft check:review; do
        ledger "$dir" brief "$label" --body "$label" >/dev/null 2>&1
    done
    cp "$dir/.agent_spinner/briefs/writer:draft.txt" "$dir/first-brief.txt"
    find_before=$(cd "$dir" && find .agent_spinner/briefs -type f ! -name 'probe:*' | sort)
    glob_before=$(cd "$dir" && for f in .agent_spinner/briefs/sweep:*.txt .agent_spinner/briefs/writer:*.txt .agent_spinner/briefs/check:*.txt; do
        [ -e "$f" ] && printf '%s\n' "$f"
    done | sort)

    ledger "$dir" brief writer:draft --body "corrected" >/dev/null 2>&1

    check "a second brief keeps the first at attempts/<label>.1.txt" \
        test -f "$dir/.agent_spinner/attempts/writer:draft.1.txt"
    check "the kept first brief matches the text the first call wrote" \
        cmp -s "$dir/first-brief.txt" "$dir/.agent_spinner/attempts/writer:draft.1.txt"
    check "the live brief stays at briefs/<label>.txt" \
        test -f "$dir/.agent_spinner/briefs/writer:draft.txt"
    check "the live brief carries the corrected text" \
        not cmp -s "$dir/first-brief.txt" "$dir/.agent_spinner/briefs/writer:draft.txt"
    check "the kept brief sits outside the briefs tree" \
        test ! -e "$dir/.agent_spinner/briefs/attempts"
    check "the ledger records the re-brief" \
        grep -Fq '"type": "rebrief"' "$dir/.agent_spinner/ledger.jsonl"
    find_after=$(cd "$dir" && find .agent_spinner/briefs -type f ! -name 'probe:*' | sort)
    glob_after=$(cd "$dir" && for f in .agent_spinner/briefs/sweep:*.txt .agent_spinner/briefs/writer:*.txt .agent_spinner/briefs/check:*.txt; do
        [ -e "$f" ] && printf '%s\n' "$f"
    done | sort)
    check "the briefs tree keeps the same files across a re-brief" \
        test "$find_before" = "$find_after"
    check "the briefed-row globs keep the same files across a re-brief" \
        test "$glob_before" = "$glob_after"
}

scenario_dispatch() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b --unit check:c --wave 1 --bound 60 >/dev/null 2>&1
    for label in produce:a produce:b check:c; do ledger "$dir" brief "$label" --body "$label" >/dev/null 2>&1; done
    ledger "$dir" stop >/dev/null 2>&1
    if ledger "$dir" dispatch produce:a >/dev/null 2>&1; then bad "dispatch refused under STOP"; else ok "dispatch refused under STOP"; fi
    rm -f "$dir/.agent_spinner/STOP"
    if ledger "$dir" dispatch produce:a >/dev/null 2>&1; then ok "dispatch resumes once STOP is removed"; else bad "dispatch resumes once STOP is removed"; fi
    if ledger "$dir" dispatch produce:b >/dev/null 2>&1; then bad "wave cap refuses another writer"; else ok "wave cap refuses another writer"; fi
    if ledger "$dir" dispatch check:c >/dev/null 2>&1; then ok "wave cap still dispatches a check row"; else bad "wave cap still dispatches a check row"; fi

    dir2="$dir/two"
    setup_repo "$dir2"
    ledger "$dir2" init --unit produce:a >/dev/null 2>&1
    ledger "$dir2" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir2" dispose --open-gate g1 --question "Proceed?" >/dev/null 2>&1
    if ledger "$dir2" dispatch produce:a >/dev/null 2>&1; then bad "open user gate refuses a writer"; else ok "open user gate refuses a writer"; fi

    dir3="$dir/three"
    setup_repo "$dir3"
    ledger "$dir3" init --unit produce:a >/dev/null 2>&1
    ledger "$dir3" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir3" dispatch produce:a >/dev/null 2>&1
    ledger "$dir3" dispatch produce:a >/dev/null 2>&1
    if ledger "$dir3" dispatch produce:a >/dev/null 2>&1; then bad "third attempt refused"; else ok "third attempt refused"; fi

    dir4="$dir/four"
    setup_repo "$dir4"
    ledger "$dir4" init --unit repair:a --unit repair:b --unit-path repair:a=a.txt --unit-path repair:b=a.txt >/dev/null 2>&1
    ledger "$dir4" brief repair:a --body "A" --kind repair --target a.txt >/dev/null 2>&1
    ledger "$dir4" brief repair:b --body "B" --kind repair --target a.txt >/dev/null 2>&1
    ledger "$dir4" dispatch repair:a >/dev/null 2>&1
    if ledger "$dir4" dispatch repair:b >/dev/null 2>&1; then bad "second repair of one path refused"; else ok "second repair of one path refused"; fi

    dir5="$dir/five"
    setup_repo "$dir5"
    ledger "$dir5" init --unit recheck:a --unit recheck:b --unit-path recheck:a=a.txt --unit-path recheck:b=a.txt >/dev/null 2>&1
    ledger "$dir5" brief recheck:a --body "A" --kind recheck >/dev/null 2>&1
    ledger "$dir5" brief recheck:b --body "B" --kind recheck >/dev/null 2>&1
    ledger "$dir5" dispatch recheck:a >/dev/null 2>&1
    if ledger "$dir5" dispatch recheck:b >/dev/null 2>&1; then bad "second re-check of one item refused"; else ok "second re-check of one item refused"; fi

    # The cap counts a written writer until a check covers its path, not just
    # the writers in flight.
    dir6="$dir/six"
    setup_repo "$dir6"
    ledger "$dir6" init --unit produce:one --unit produce:two --unit check:three --unit-path produce:one=a.txt --unit-path produce:two=b.txt --unit-path check:three=a.txt --wave 1 --bound 60 >/dev/null 2>&1
    for label in produce:one produce:two check:three; do ledger "$dir6" brief "$label" --body "$label" >/dev/null 2>&1; done
    ledger "$dir6" dispatch produce:one >/dev/null 2>&1
    token=$(token_of "$dir6" produce:one)
    emit_return "$dir6" produce:one "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir6" accept produce:one >/dev/null 2>&1
    if ledger "$dir6" dispatch produce:two >/dev/null 2>&1; then
        bad "wave cap refuses a writer while the previous write is unchecked"
    else
        ok "wave cap refuses a writer while the previous write is unchecked"
    fi
    ledger "$dir6" dispatch check:three >/dev/null 2>&1
    token=$(token_of "$dir6" check:three)
    emit_return "$dir6" check:three "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir6" accept check:three >/dev/null 2>&1
    if ledger "$dir6" dispatch produce:two >/dev/null 2>&1; then
        ok "wave cap admits a writer once a check covers the path"
    else
        bad "wave cap admits a writer once a check covers the path"
    fi

    # A writer with no unit path has no path a check can cover, so it stops
    # counting once accepted.
    dir7="$dir/seven"
    setup_repo "$dir7"
    ledger "$dir7" init --unit produce:c --unit produce:d --wave 1 --bound 60 >/dev/null 2>&1
    ledger "$dir7" brief produce:c --body "C" >/dev/null 2>&1
    ledger "$dir7" brief produce:d --body "D" >/dev/null 2>&1
    ledger "$dir7" dispatch produce:c >/dev/null 2>&1
    token=$(token_of "$dir7" produce:c)
    emit_return "$dir7" produce:c "$token" '{"examined":[]}'
    ledger "$dir7" accept produce:c >/dev/null 2>&1
    if ledger "$dir7" dispatch produce:d >/dev/null 2>&1; then
        ok "a writer with no unit path stops counting once accepted"
    else
        bad "a writer with no unit path stops counting once accepted"
    fi

    # A classified check row covers its path only when a narrowing's --drops
    # list names it, the rule change_covered applies. An unnarrowed classified
    # check leaves the writer it would cover unchecked, so the next writer is
    # still refused; a narrowing that names both checks admits it.
    dir8="$dir/eight"
    setup_repo "$dir8"
    printf 'delta\n' > "$dir8/c.txt"
    git -C "$dir8" add -A
    git -C "$dir8" commit -qm "third writer target"
    ledger "$dir8" init --unit produce:a --unit produce:b --unit produce:c --unit check:a.txt --unit check:b.txt --unit-path produce:a=a.txt --unit-path produce:b=b.txt --unit-path produce:c=c.txt --unit-path check:a.txt=a.txt --unit-path check:b.txt=b.txt --wave 2 --bound 60 >/dev/null 2>&1
    for label in produce:a produce:b produce:c check:a.txt check:b.txt; do ledger "$dir8" brief "$label" --body "$label" >/dev/null 2>&1; done
    ledger "$dir8" dispatch produce:a >/dev/null 2>&1
    ledger "$dir8" dispatch produce:b >/dev/null 2>&1
    for pair in "produce:a a.txt alpha" "produce:b b.txt gamma"; do
        # shellcheck disable=SC2086  # the tuple is split into label, path, and receipt on purpose
        set -- $pair
        token=$(token_of "$dir8" "$1")
        emit_return "$dir8" "$1" "$token" "{\"examined\":[{\"path\":\"$2\",\"how\":\"full\",\"receipt\":\"$3\"}]}"
        ledger "$dir8" accept "$1" >/dev/null 2>&1
    done
    for pair in "check:a.txt a.txt" "check:b.txt b.txt"; do
        # shellcheck disable=SC2086  # the tuple is split into label and path on purpose
        set -- $pair
        ledger "$dir8" dispatch "$1" >/dev/null 2>&1
        ledger "$dir8" accept "$1" --stdin --classify 'sampled out; per-file gates cover it' < /dev/null >/dev/null 2>&1
    done
    if ledger "$dir8" dispatch produce:c >/dev/null 2>&1; then
        bad "an unnarrowed classified check leaves its writer unchecked and refuses the next writer"
    else
        ok "an unnarrowed classified check leaves its writer unchecked and refuses the next writer"
    fi
    ledger "$dir8" dispose --narrowing 'sampled out; per-file gates cover it' --drops check:a.txt,check:b.txt >/dev/null 2>&1
    gate8=$(last_narrowing_gate "$dir8")
    ledger "$dir8" dispatch produce:c > "$dir8/.agent_spinner/dispatch-gated.out" 2>&1
    if [ -z "$gate8" ] || ! grep -q 'a user gate is open' "$dir8/.agent_spinner/dispatch-gated.out"; then
        bad "a check-removing narrowing opens a user gate that refuses the next writer"
    else
        ok "a check-removing narrowing opens a user gate that refuses the next writer"
    fi
    ledger "$dir8" dispose --gate "$gate8" --answered 'approved sampled-out checks' >/dev/null 2>&1
    if ledger "$dir8" dispatch produce:c >/dev/null 2>&1; then
        ok "a narrowing that drops both classified checks admits the next writer once its gate is answered"
    else
        bad "a narrowing that drops both classified checks admits the next writer once its gate is answered"
    fi
}

scenario_dispatch_brief_missing() {
    base="$1"

    dir="$base/missing"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    cp "$dir/.agent_spinner/roster.tsv" "$dir/.agent_spinner/roster.before"
    out=$(ledger "$dir" dispatch produce:a 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "brief for row produce:a is missing at briefs/produce:a.txt"; then
        ok "dispatch refuses a non-probe row whose brief file is missing"
    else
        bad "dispatch refuses a non-probe row whose brief file is missing (rc=$rc)"
    fi
    state=$(awk -F'\t' '$1=="produce:a"{print $7}' "$dir/.agent_spinner/roster.tsv")
    attempts=$(awk -F'\t' '$1=="produce:a"{print $8}' "$dir/.agent_spinner/roster.tsv")
    if [ "$state" = pending ] && [ "$attempts" = 0 ] && cmp -s "$dir/.agent_spinner/roster.tsv" "$dir/.agent_spinner/roster.before"; then
        ok "a missing-brief refusal leaves the roster pending at attempts 0"
    else
        bad "a missing-brief refusal leaves the roster pending at attempts 0 (state=$state attempts=$attempts)"
    fi
    if [ ! -f "$dir/.agent_spinner/ledger.jsonl" ] || ! grep -Fq '"type": "dispatch"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "a missing-brief refusal appends no dispatch record"
    else
        bad "a missing-brief refusal appends no dispatch record"
    fi
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    if ledger "$dir" dispatch produce:a >/dev/null 2>&1; then
        ok "a row with a rendered brief and brief_hash dispatches"
    else
        bad "a row with a rendered brief and brief_hash dispatches"
    fi
    state=$(awk -F'\t' '$1=="produce:a"{print $7}' "$dir/.agent_spinner/roster.tsv")
    attempts=$(awk -F'\t' '$1=="produce:a"{print $8}' "$dir/.agent_spinner/roster.tsv")
    check "the briefed dispatch moves the row to dispatched at attempt 1" \
        test "$state:$attempts" = dispatched:1
}

scenario_dispatch_phase_probe_nonprobe() {
    base="$1"

    dir="$base/phase-probe"
    setup_repo "$dir"
    ledger "$dir" init --phase probe --unit produce:a --unit check:b >/dev/null 2>&1
    for label in produce:a check:b; do
        out=$(ledger "$dir" dispatch "$label" 2>&1)
        rc=$?
        if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "brief for row $label is missing at briefs/$label.txt"; then
            ok "dispatch refuses a phase:probe row with kind writer/reader and no brief ($label)"
        else
            bad "dispatch refuses a phase:probe row with kind writer/reader and no brief ($label) (rc=$rc)"
        fi
        state=$(awk -F'\t' -v l="$label" '$1==l{print $7}' "$dir/.agent_spinner/roster.tsv")
        attempts=$(awk -F'\t' -v l="$label" '$1==l{print $8}' "$dir/.agent_spinner/roster.tsv")
        check "a refused phase:probe non-probe row stays pending at attempts 0 ($label)" \
            test "$state:$attempts" = pending:0
    done
    if [ ! -f "$dir/.agent_spinner/ledger.jsonl" ] || ! grep -Fq '"type": "dispatch"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "a phase:probe non-probe refusal appends no dispatch record"
    else
        bad "a phase:probe non-probe refusal appends no dispatch record"
    fi
}

scenario_dispatch_brief_unhashed() {
    base="$1"

    dir="$base/unhashed"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    "$PY" - "$dir/.agent_spinner/roster.tsv" <<'PY'
import sys

path = sys.argv[1]
rows = []
for line in open(path):
    parts = line.rstrip("\n").split("\t")
    if parts[0] == "produce:a":
        parts[8] = ""
    rows.append("\t".join(parts))
open(path, "w").write("\n".join(rows) + "\n")
PY
    cp "$dir/.agent_spinner/roster.tsv" "$dir/.agent_spinner/roster.before"
    out=$(ledger "$dir" dispatch produce:a 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "brief for row produce:a is unhashed"; then
        ok "dispatch refuses a row whose brief exists but brief_hash is empty"
    else
        bad "dispatch refuses a row whose brief exists but brief_hash is empty (rc=$rc)"
    fi
    state=$(awk -F'\t' '$1=="produce:a"{print $7}' "$dir/.agent_spinner/roster.tsv")
    attempts=$(awk -F'\t' '$1=="produce:a"{print $8}' "$dir/.agent_spinner/roster.tsv")
    if [ "$state" = pending ] && [ "$attempts" = 0 ] && cmp -s "$dir/.agent_spinner/roster.tsv" "$dir/.agent_spinner/roster.before"; then
        ok "an unhashed-brief refusal leaves the roster pending at attempts 0"
    else
        bad "an unhashed-brief refusal leaves the roster pending at attempts 0 (state=$state attempts=$attempts)"
    fi
    if [ ! -f "$dir/.agent_spinner/ledger.jsonl" ] || ! grep -Fq '"type": "dispatch"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "an unhashed-brief refusal appends no dispatch record"
    else
        bad "an unhashed-brief refusal appends no dispatch record"
    fi

    dir="$base/probe"
    setup_repo "$dir"
    ledger "$dir" init --probe --cheapest cheap >/dev/null 2>&1
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    if ledger "$dir" dispatch probe:cheap >/dev/null 2>&1; then
        ok "a probe row created by init --probe still dispatches"
    else
        bad "a probe row created by init --probe still dispatches"
    fi
    state=$(awk -F'\t' '$1=="probe:cheap"{print $7}' "$dir/.agent_spinner/roster.tsv")
    attempts=$(awk -F'\t' '$1=="probe:cheap"{print $8}' "$dir/.agent_spinner/roster.tsv")
    check "the probe dispatch moves the probe row to dispatched at attempt 1" \
        test "$state:$attempts" = dispatched:1
}

scenario_spawn_recording() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b --wave 2 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" brief produce:b --body "B" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a --helper-id H1 --model M1 --effort E1 --route r1 >/dev/null 2>&1
    ledger "$dir" dispatch produce:b --route r2 >/dev/null 2>&1
    line_a=$(grep '^produce:a' "$dir/.agent_spinner/roster.tsv")
    line_b=$(grep '^produce:b' "$dir/.agent_spinner/roster.tsv")
    printf '%s\n' "$line_a" | awk -F'\t' '{print $11, $12, $13, $14, $17}' > "$dir/fields_a"
    if grep -q 'H1 r1 M1 E1 .*' "$dir/fields_a" && awk -F'\t' '$17 != ""' "$dir/.agent_spinner/roster.tsv" | grep -q 'produce:a'; then
        ok "dispatch records helper id, route, model, effort and time"
    else
        bad "dispatch records helper id, route, model, effort and time"
    fi
    printf '%s\n' "$line_b" | awk -F'\t' '{print $11, $17}' > "$dir/fields_b"
    if awk -F'\t' '$11 == "" && $17 != "" {found=1} END {exit !found}' <<EOF
$line_b
EOF
    then
        ok "dispatch without helper id leaves that column empty"
    else
        bad "dispatch without helper id leaves that column empty"
    fi
}

rejection_setup() {
    d="$1"
    shift
    setup_repo "$d"
    ledger "$d" init --unit produce:a --unit-path produce:a=a.txt "$@" >/dev/null 2>&1
    ledger "$d" brief produce:a --body "A" --target a.txt --obligation a.txt >/dev/null 2>&1
    ledger "$d" dispatch produce:a >/dev/null 2>&1
}

rejection_expect() {
    d="$1"
    name="$2"
    want="${3:-violation}"
    if ledger "$d" accept produce:a >/dev/null 2>&1; then
        bad "$name rejected"
    else
        ok "$name rejected"
    fi
    state=$(awk -F'\t' '$1=="produce:a"{print $7}' "$d/.agent_spinner/roster.tsv")
    if [ "$state" = "$want" ]; then
        ok "$name leaves the row in $want"
    else
        bad "$name leaves the row in $want"
    fi
}

scenario_rejection() {
    dir="$1"

    d="$dir/end"
    rejection_setup "$d"
    cat > "$d/.agent_spinner/returns/produce:a.md" <<EOF
prose only, no sentinel
EOF
    rejection_expect "$d" "missing END line"
    cat > "$d/.agent_spinner/returns/produce:a.md" <<EOF
still no sentinel
EOF
    if ledger "$d" accept produce:a >/dev/null 2>&1; then bad "second rejection fails the row"; else ok "second rejection fails the row"; fi
    state=$(awk -F'\t' '$1=="produce:a"{print $7}' "$d/.agent_spinner/roster.tsv")
    check "second rejection leaves the row in failed" test "$state" = failed

    d="$dir/blocks"
    rejection_setup "$d"
    cat > "$d/.agent_spinner/returns/produce:a.md" <<EOF
\`\`\`json
{}
\`\`\`
\`\`\`json
{}
\`\`\`
END produce:a
EOF
    rejection_expect "$d" "two fenced blocks"

    d="$dir/label"
    rejection_setup "$d"
    token=$(token_of "$d" produce:a)
    emit_return "$d" produce:a "$token" '{"label":"produce:b"}'
    rejection_expect "$d" "echoed label mismatch"

    d="$dir/token"
    rejection_setup "$d"
    token=$(token_of "$d" produce:a)
    emit_return "$d" produce:a "$token" '{"brief":"deadbeef"}'
    rejection_expect "$d" "brief token mismatch"

    d="$dir/missing-key"
    rejection_setup "$d"
    token=$(token_of "$d" produce:a)
    emit_return "$d" produce:a "$token" '{}'
    "$PY" - "$d/.agent_spinner/returns/produce:a.md" <<'PY'
import json
import re
import sys

path = sys.argv[1]
text = open(path).read()
match = re.search(r"```json\n(.*?)\n```", text, re.S)
data = json.loads(match.group(1))
del data["notes"]
text = text[:match.start(1)] + json.dumps(data) + text[match.end(1):]
open(path, "w").write(text)
PY
    rejection_expect "$d" "required key missing"

    d="$dir/out-of-set"
    rejection_setup "$d"
    token=$(token_of "$d" produce:a)
    emit_return "$d" produce:a "$token" '{"status":"maybe"}'
    rejection_expect "$d" "value outside its allowed set"

    d="$dir/placeholder"
    rejection_setup "$d"
    token=$(token_of "$d" produce:a)
    emit_return "$d" produce:a "$token" '{"findings":[{"claim":"TODO","severity":"major","quote":"q","anchor":"a"}]}'
    rejection_expect "$d" "placeholder value"

    d="$dir/placeholder-substring"
    rejection_setup "$d"
    token=$(token_of "$d" produce:a)
    emit_return "$d" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"findings":[{"claim":"the source comment says mastodon","severity":"major","quote":"a mastodon sighting","anchor":"a.txt"}]}'
    if ledger "$d" accept produce:a >/dev/null 2>&1; then
        ok "a placeholder marker inside a word is not a placeholder"
    else
        bad "a placeholder marker inside a word is not a placeholder"
    fi

    d="$dir/placeholder-session"
    rejection_setup "$d"
    token=$(token_of "$d" produce:a)
    emit_return "$d" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"findings":[{"claim":"the run id is abcTbD123","severity":"major","quote":"q","anchor":"session abcTbD123"}]}'
    if ledger "$d" accept produce:a >/dev/null 2>&1; then
        ok "a session id containing a marker is not a placeholder"
    else
        bad "a session id containing a marker is not a placeholder"
    fi

    d="$dir/receipt"
    rejection_setup "$d"
    token=$(token_of "$d" produce:a)
    emit_return "$d" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"not in the recorded copy"}]}'
    rejection_expect "$d" "receipt absent from the recorded version"

    d="$dir/span"
    rejection_setup "$d"
    token=$(token_of "$d" produce:a)
    emit_return "$d" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"checklist":[{"n":1,"verdict":"pass","span":""}]}'
    rejection_expect "$d" "passing checklist line with no span"

    d="$dir/obligations"
    setup_repo "$d"
    ledger "$d" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$d" brief produce:a --body "A" --target a.txt --obligation a.txt --obligation b.txt >/dev/null 2>&1
    ledger "$d" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$d" produce:a)
    emit_return "$d" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"checklist":[{"n":1,"verdict":"pass","span":"a.txt:1"}]}'
    rejection_expect "$d" "list short of its obligations"

    d="$dir/hollow"
    setup_repo "$d"
    printf 'one\n' > "$d/a.txt"
    ledger "$d" init --unit check:hollow --unit-path check:hollow=a.txt >/dev/null 2>&1
    ledger "$d" brief check:hollow --body "Check" --target a.txt --obligation a.txt --obligation b.txt --obligation NOTES.md --obligation c.txt --obligation d.txt >/dev/null 2>&1
    ledger "$d" dispatch check:hollow >/dev/null 2>&1
    token=$(token_of "$d" check:hollow)
    emit_return "$d" check:hollow "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"one"}],"checklist":[{"n":1,"verdict":"pass","span":"<path>"}]}'
    if ledger "$d" accept check:hollow >/dev/null 2>&1; then bad "schema-valid hollow return rejected"; else ok "schema-valid hollow return rejected"; fi

    d="$dir/inability"
    setup_repo "$d"
    ledger "$d" init --unit produce:a >/dev/null 2>&1
    ledger "$d" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$d" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$d" produce:a)
    emit_return "$d" produce:a "$token" '{"status":"inability","verdict":"fail"}'
    ledger "$d" accept produce:a >/dev/null 2>&1
    state=$(awk -F'\t' '$1=="produce:a"{print $7}' "$d/.agent_spinner/roster.tsv")
    check "inability completes its row" test "$state" = inability
}

scenario_joins() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" brief produce:b --body "B" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    ledger "$dir" dispatch produce:b >/dev/null 2>&1
    token_a=$(token_of "$dir" produce:a)
    token_b=$(token_of "$dir" produce:b)
    emit_return "$dir" produce:a "$token_a" '{}'
    emit_return "$dir" produce:b "$token_b" '{}'
    if ledger "$dir" accept produce:b >/dev/null 2>&1 && ledger "$dir" accept produce:a >/dev/null 2>&1; then
        ok "reverse-order returns join by echoed label and token"
    else
        bad "reverse-order returns join by echoed label and token"
    fi
}

scenario_diff() {
    dir="$1"
    setup_repo "$dir"
    printf '2026-01-01\n' >> "$dir/NOTES.md"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "dated notes"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1

    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    printf 'orchestrator\n' > "$dir/b.txt"
    printf 'new\n' > "$dir/new.txt"
    printf '# Notes\n2026-02-02\n' > "$dir/NOTES.md"
    printf 'residue\n' > "$dir/residue.log"

    ledger "$dir" diff --add-checks > "$dir/diff.txt" 2>&1
    check "diff adds a check row for a changed path" grep -q 'check:a.txt' "$dir/.agent_spinner/roster.tsv"
    if grep -q 'b.txt -> orchestrator' "$dir/diff.txt"; then ok "orchestrator write attributed to the orchestrator"; else bad "orchestrator write attributed to the orchestrator"; fi
    if grep -q 'new.txt' "$dir/diff.txt"; then ok "untracked file caught"; else bad "untracked file caught"; fi
    if grep -q 'date-only' "$dir/diff.txt"; then ok "date-only change flagged"; else bad "date-only change flagged"; fi
    if grep -q 'new-ignored-residue' "$dir/diff.txt"; then ok "new ignored residue caught"; else bad "new ignored residue caught"; fi
    if ledger_has "$dir" 'condition 3' close; then ok "an open check row keeps close refusing"; else bad "an open check row keeps close refusing"; fi

    printf 'stashed\n' >> "$dir/NOTES.md"
    git -C "$dir" stash push -q -m ledger-test 2>/dev/null || true
    ledger "$dir" diff > "$dir/diff-stash.txt" 2>&1
    if grep -q 'stash-change' "$dir/diff-stash.txt"; then ok "stash change caught"; else bad "stash change caught"; fi
    git -C "$dir" add -A
    git -C "$dir" commit -qm "move head" >/dev/null 2>&1
    ledger "$dir" diff > "$dir/diff-head.txt" 2>&1
    if grep -q 'head-move' "$dir/diff-head.txt"; then ok "HEAD move caught"; else bad "HEAD move caught"; fi
}

scenario_ignored_residue() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    mkdir -p "$dir/logs"
    i=0
    while [ "$i" -lt 1200 ]; do
        printf 'residue\n' > "$dir/logs/r$i.log"
        i=$((i + 1))
    done
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    ledger "$dir" diff --add-checks > "$dir/diff.txt" 2>&1

    if grep -q 'check:logs/' "$dir/.agent_spinner/roster.tsv"; then
        bad "ignored residue creates no check row"
    else
        ok "ignored residue creates no check row"
    fi

    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

data = json.load(open(sys.argv[1]))
entries = [c for c in data.get("changes", []) if c.get("path") == "<ignored-residue>"]
if len(entries) != 1:
    raise SystemExit(1)
entry = entries[0]
if entry.get("ignored_total") != 1200:
    raise SystemExit(1)
if not entry.get("diff", "").endswith("diffs/ignored-residue.diff"):
    raise SystemExit(1)
PY
    then
        ok "the residue change carries the exact ignored total and the diff key"
    else
        bad "the residue change carries the exact ignored total and the diff key"
    fi

    residue_diff="$dir/.agent_spinner/diffs/ignored-residue.diff"
    if grep -q 'Ignored paths total: 1200; trimmed: 1150' "$residue_diff"; then
        ok "the residue diff cap line states the total and the trimmed count"
    else
        bad "the residue diff cap line states the total and the trimmed count"
    fi
    listed=$(grep -c '\.log$' "$residue_diff")
    if [ "$listed" -eq 50 ]; then
        ok "the residue diff lists exactly the first 50 paths"
    else
        bad "the residue diff lists exactly the first 50 paths"
    fi

    lines=$(ledger "$dir" status 2>/dev/null | wc -l | tr -d ' ')
    if [ "$lines" -lt 100 ]; then
        ok "status stays bounded under a large ignored tree"
    else
        bad "status stays bounded under a large ignored tree"
    fi

    size=$(wc -c < "$dir/.agent_spinner/run.json" | tr -d ' ')
    if [ "$size" -lt 1048576 ]; then
        ok "run.json stays under 1 MB"
    else
        bad "run.json stays under 1 MB"
    fi
}

scenario_ignored_residue_no_change() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    mkdir -p "$dir/logs"
    i=0
    while [ "$i" -lt 200 ]; do
        printf 'residue\n' > "$dir/logs/s$i.log"
        i=$((i + 1))
    done
    ledger "$dir" diff --add-checks >/dev/null 2>&1

    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

data = json.load(open(sys.argv[1]))
entries = [c for c in data.get("changes", []) if c.get("path") == "<ignored-residue>"]
if len(entries) != 1 or entries[0].get("ignored_total") != 200:
    raise SystemExit(1)
PY
    then
        ok "a tree with only ignored residue still records the aggregate"
    else
        bad "a tree with only ignored residue still records the aggregate"
    fi
    if grep -q 'check:logs/' "$dir/.agent_spinner/roster.tsv"; then
        bad "ignored-only residue adds no row"
    else
        ok "ignored-only residue adds no row"
    fi
}

scenario_input_contracts() {
    base="$1"

    dir="$base/abs-target"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    if ledger "$dir" brief produce:a --body "A" --target "$dir/a.txt" >/dev/null 2>&1; then
        ok "a brief with an in-project absolute target succeeds"
    else
        bad "a brief with an in-project absolute target succeeds"
    fi
    check "the absolute-target brief is written" test -f "$dir/.agent_spinner/briefs/produce:a.txt"
    check "the recorded copy is a distinct file" test -f "$dir/.agent_spinner/baseline/inputs/produce:a/a.txt"
    path=$(awk -F'\t' '$1=="produce:a"{print $5}' "$dir/.agent_spinner/roster.tsv")
    check "the roster records the normalized relative path" test "$path" = a.txt
    if ledger "$dir" brief produce:a --body "A again" >/dev/null 2>&1; then
        ok "re-briefing the row with no target exits 0"
    else
        bad "re-briefing the row with no target exits 0"
    fi
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir" accept produce:a >/dev/null 2>&1; then
        ok "the accept audit resolves the recorded copy"
    else
        bad "the accept audit resolves the recorded copy"
    fi

    odir="$base/outside"
    setup_repo "$odir"
    ledger "$odir" init --unit produce:a >/dev/null 2>&1
    if ledger "$odir" brief produce:a --body "A" --target "$base/outside.txt" > "$odir/.agent_spinner/outside.out" 2>&1; then
        bad "an out-of-project absolute target is refused"
    else
        ok "an out-of-project absolute target is refused"
    fi
    check "the refusal names the row" grep -qF 'produce:a' "$odir/.agent_spinner/outside.out"
    check "the refusal names the target" grep -qF 'outside.txt' "$odir/.agent_spinner/outside.out"
    check "the refused brief copies nothing" test ! -d "$odir/.agent_spinner/baseline/inputs/produce:a"

    gdir="$base/no-controls"
    setup_repo "$gdir"
    if ledger "$gdir" init --unit produce:a --gate "lint=./lint.sh" > "$gdir/init.out" 2>&1; then
        bad "init refuses a gate argv without {controls}"
    else
        ok "init refuses a gate argv without {controls}"
    fi
    check "the refusal names the gate" grep -qF 'gate lint command needs a {controls} placeholder' "$gdir/init.out"
    check "the refused init leaves no request.txt" test ! -f "$gdir/.agent_spinner/request.txt"

    adir="$base/gate-argv"
    setup_repo "$adir"
    cat > "$adir/gate.sh" <<'SH'
#!/bin/sh
printf '%s\n' "$@" > "$(dirname "$0")/gate-args.txt"
printf 'known-positive.md\n'
exit 1
SH
    chmod +x "$adir/gate.sh"
    ledger "$adir" init --unit produce:a --gate "md=$adir/gate.sh {controls}" >/dev/null 2>&1
    ledger "$adir" gate md -- > "$adir/.agent_spinner/control.out" 2>&1
    rc=$?
    if [ "$rc" -eq 1 ] && grep -q 'controls/md' "$adir/gate-args.txt"; then
        ok "gate NAME -- renders the registered argv's controls directory"
    else
        bad "gate NAME -- renders the registered argv's controls directory (rc=$rc)"
    fi
    if "$PY" - "$adir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
results = [r for r in records if r.get("type") == "gate_result"]
if not results:
    raise SystemExit(1)
last = results[-1]
if last.get("exit") != 1 or last.get("ok") is not False:
    raise SystemExit("gate_result exit=%r ok=%r" % (last.get("exit"), last.get("ok")))
PY
    then
        ok "the control re-run records the baseline exit with ok false"
    else
        bad "the control re-run records the baseline exit with ok false"
    fi
    ledger "$adir" gate md -- "$adir/gate.sh" '{controls}' >/dev/null 2>&1
    check "an operator ARGV renders the {controls} placeholder" grep -q 'controls/md' "$adir/gate-args.txt"
    check "the rendered ARGV carries only its own argument" test "$(cat "$adir/gate-args.txt")" = "$adir/.agent_spinner/controls/md"
    ledger "$adir" gate md -- "$adir/gate.sh" >/dev/null 2>&1
    if grep -q 'controls' "$adir/gate-args.txt"; then
        bad "an operator ARGV without a placeholder runs verbatim"
    else
        ok "an operator ARGV without a placeholder runs verbatim"
    fi
}

scenario_nonrepo_walk() {
    dir=$(mktemp -d "${TMPDIR:-/tmp}/ledger-nonrepo.XXXXXX")
    setup_plain "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    check "non-repository init records a hashed walk" test -s "$dir/.agent_spinner/baseline/walk.json"
    if grep -q '"type": "narrowing"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "non-repository init records the hashed-walk narrowing"
    else
        bad "non-repository init records the hashed-walk narrowing"
    fi
    if grep -q '"type": "user_gate"' "$dir/.agent_spinner/ledger.jsonl"; then
        bad "non-repository init opens no user gate"
    else
        ok "non-repository init opens no user gate"
    fi
    printf 'alpha changed\n' > "$dir/a.txt"
    ledger "$dir" diff --add-checks > "$dir/diff.txt" 2>&1
    if grep -q 'a.txt' "$dir/diff.txt"; then ok "non-repository diff reports a changed file"; else bad "non-repository diff reports a changed file"; fi
    if grep -q 'check:a.txt' "$dir/.agent_spinner/roster.tsv"; then ok "non-repository diff adds a check row"; else bad "non-repository diff adds a check row"; fi
    if grep -q 'b.txt' "$dir/diff.txt"; then bad "non-repository diff leaves unchanged files out"; else ok "non-repository diff leaves unchanged files out"; fi
    rm -rf "$dir"
}

scenario_readonly_root() {
    repo="$1/repo"
    setup_repo "$repo"
    tempdir=$(mktemp -d "${TMPDIR:-/tmp}/ledger-readonly-root.XXXXXX")
    before=$(git -C "$repo" status --porcelain)
    if ledger "$repo" init --root "$tempdir" --unit produce:a >/dev/null 2>&1; then
        ok "init --root opens a run from a repository working directory"
    else
        bad "init --root opens a run from a repository working directory"
    fi
    check "init --root lands run files under the temp root" \
        test -f "$tempdir/.agent_spinner/run.json"
    if "$PY" - "$tempdir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
if run.get("is_repo") is not False or run.get("hashed_walk") is not True:
    raise SystemExit(
        "is_repo=%r hashed_walk=%r" % (run.get("is_repo"), run.get("hashed_walk"))
    )
PY
    then
        ok "run.json records is_repo false and hashed_walk true"
    else
        bad "run.json records is_repo false and hashed_walk true"
    fi
    check "init --root stores the hashed walk baseline" \
        test -s "$tempdir/.agent_spinner/baseline/walk.json"
    if grep -q '"type": "narrowing"' "$tempdir/.agent_spinner/ledger.jsonl" 2>/dev/null; then
        ok "the run carries a hashed-walk narrowing record"
    else
        bad "the run carries a hashed-walk narrowing record"
    fi
    check "init --root creates no run directory in the repository" \
        test ! -e "$repo/.agent_spinner"
    after=$(git -C "$repo" status --porcelain)
    if [ "$before" = "$after" ]; then
        ok "init --root leaves the repository tree untouched"
    else
        bad "init --root leaves the repository tree untouched"
    fi
    ledger "$repo" status --root "$tempdir" > "$tempdir/status.out" 2>&1
    if grep -q 'produce:a state=pending' "$tempdir/status.out"; then
        ok "a follow-up status --root finds the open run"
    else
        bad "a follow-up status --root finds the open run"
    fi
    rm -rf "$tempdir"
}

scenario_readonly_root_reader() {
    repo="$1/repo"
    setup_repo "$repo"
    tempdir=$(mktemp -d "${TMPDIR:-/tmp}/ledger-readonly-reader.XXXXXX")
    cp "$repo/a.txt" "$1/a.orig"
    cp "$repo/a.txt" "$tempdir/copied.txt"
    label="reader:item"
    ledger "$repo" init --root "$tempdir" --unit reader:item >/dev/null 2>&1
    if ledger "$repo" brief "$label" --root "$tempdir" --body "Read copied.txt." --target copied.txt >/dev/null 2>&1; then
        ok "brief --root copies the temp root's target file"
    else
        bad "brief --root copies the temp root's target file"
    fi
    if ledger "$repo" snapshot "$label" --root "$tempdir" copied.txt >/dev/null 2>&1; then
        ok "snapshot --root copies the temp root's file"
    else
        bad "snapshot --root copies the temp root's file"
    fi
    ledger "$repo" dispatch "$label" --root "$tempdir" >/dev/null 2>&1
    token=$(token_of "$tempdir" "$label")
    emit_return "$tempdir" "$label" "$token" '{"examined":[{"path":"copied.txt","how":"full","receipt":"alpha"}]}'
    if cat "$tempdir/.agent_spinner/returns/$label.md" | ledger "$repo" accept "$label" --root "$tempdir" --stdin >/dev/null 2>&1; then
        ok "accept --root --stdin accepts a return whose receipt matches the copy"
    else
        bad "accept --root --stdin accepts a return whose receipt matches the copy"
    fi
    state=$(awk -F'\t' -v l="$label" '$1==l{print $7}' "$tempdir/.agent_spinner/roster.tsv")
    check "the stdin return leaves the reader row accepted" test "$state" = accepted
    check "the repository file stays unchanged" cmp -s "$repo/a.txt" "$1/a.orig"
    check "the reader run leaves no run directory in the repository" \
        test ! -e "$repo/.agent_spinner"
    rm -rf "$tempdir"
}

scenario_root_relative_inputs() {
    repo="$1/repo"
    setup_repo "$repo"
    tempdir=$(mktemp -d "${TMPDIR:-/tmp}/ledger-root-relative.XXXXXX")
    printf 'TEMP REQUEST\n' > "$tempdir/request.txt"
    printf 'REPO REQUEST\n' > "$repo/request.txt"
    if ledger "$repo" init --root "$tempdir" --unit produce:a --request request.txt >/dev/null 2>&1; then
        ok "init --root resolves a relative --request against the temp root"
    else
        bad "init --root resolves a relative --request against the temp root"
    fi
    if grep -q 'TEMP REQUEST' "$tempdir/.agent_spinner/request.txt" 2>/dev/null; then
        ok "init --root records the temp root's request, not the repository's"
    else
        bad "init --root records the temp root's request, not the repository's"
    fi
    printf 'TEMP BODY\n' > "$tempdir/body.txt"
    printf 'TEMP SHARED\n' > "$tempdir/shared.txt"
    if ledger "$repo" brief produce:a --root "$tempdir" --body-file body.txt --shared-file shared.txt >/dev/null 2>&1; then
        ok "brief --root resolves relative --body-file and --shared-file against the temp root"
    else
        bad "brief --root resolves relative --body-file and --shared-file against the temp root"
    fi
    if grep -q 'TEMP BODY' "$tempdir/.agent_spinner/briefs/produce:a.txt" 2>/dev/null && grep -q 'TEMP SHARED' "$tempdir/.agent_spinner/briefs/produce:a.txt" 2>/dev/null; then
        ok "brief --root renders the temp root's body and shared files"
    else
        bad "brief --root renders the temp root's body and shared files"
    fi
    check "root-relative inputs leave no run directory in the repository" \
        test ! -e "$repo/.agent_spinner"
    rm -rf "$tempdir"
}

scenario_root_every_verb() {
    if "$PY" - "$LEDGER" <<'PY'
import argparse
import ast
import importlib.util
import sys

path = sys.argv[1]
spec = importlib.util.spec_from_file_location("run_ledger_under_test", path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
parser = mod.build_parser()
sub_actions = [
    action
    for action in parser._actions
    if isinstance(action, argparse._SubParsersAction)
]
if len(sub_actions) != 1:
    raise SystemExit("expected one subparsers action")
choices = sub_actions[0].choices
if not choices:
    raise SystemExit("no subparsers found")
tree = ast.parse(open(path).read())
funcs = {
    node.name: node for node in tree.body if isinstance(node, ast.FunctionDef)
}
for verb, sub in choices.items():
    if not any(
        "--root" in action.option_strings for action in sub._actions
    ):
        raise SystemExit("%s subparser does not accept --root" % verb)
    func = sub.get_default("func")
    if func is None:
        raise SystemExit("%s has no handler" % verb)
    node = funcs.get(func.__name__)
    if node is None:
        raise SystemExit("%s handler %s not found" % (verb, func.__name__))
    calls = [
        n
        for n in ast.walk(node)
        if isinstance(n, ast.Call)
        and isinstance(n.func, ast.Name)
        and n.func.id == "Ledger"
    ]
    if not calls:
        raise SystemExit("%s handler constructs no Ledger" % verb)
    for call in calls:
        cwd = [kw.value for kw in call.keywords if kw.arg == "cwd"]
        if len(cwd) != 1:
            raise SystemExit(
                "%s handler constructs Ledger without cwd=args.root" % verb
            )
        value = cwd[0]
        if not (
            isinstance(value, ast.Attribute)
            and value.attr == "root"
            and isinstance(value.value, ast.Name)
            and value.value.id == "args"
        ):
            raise SystemExit(
                "%s handler does not resolve cwd from args.root" % verb
            )
PY
    then
        ok "every subparser accepts --root and every handler resolves its working root from it"
    else
        bad "every subparser accepts --root and every handler resolves its working root from it"
    fi
    repo="$1/repo"
    setup_repo "$repo"
    tempdir=$(mktemp -d "${TMPDIR:-/tmp}/ledger-root-gate.XXXXXX")
    before=$(git -C "$repo" status --porcelain)
    ledger "$repo" init --root "$tempdir" --unit produce:a >/dev/null 2>&1
    if ledger "$repo" gate --root "$tempdir" rootcheck -- sh -c 'pwd -P > cwd.txt' >/dev/null 2>&1; then
        ok "gate --root runs from a repository working directory"
    else
        bad "gate --root runs from a repository working directory"
    fi
    want=$(cd "$tempdir" && pwd -P)
    got=$(cat "$tempdir/cwd.txt" 2>/dev/null)
    if [ -n "$got" ] && [ "$got" = "$want" ]; then
        ok "gate --root runs the command with the temp root as its working directory"
    else
        bad "gate --root runs the command with the temp root as its working directory"
    fi
    if grep -q '"type": "gate_result"' "$tempdir/.agent_spinner/ledger.jsonl" 2>/dev/null; then
        ok "gate --root records its result under the temp root"
    else
        bad "gate --root records its result under the temp root"
    fi
    check "gate --root creates no run directory in the repository" \
        test ! -e "$repo/.agent_spinner"
    after=$(git -C "$repo" status --porcelain)
    if [ "$before" = "$after" ]; then
        ok "gate --root leaves the repository tree untouched"
    else
        bad "gate --root leaves the repository tree untouched"
    fi
    rm -rf "$tempdir"
}

scenario_small_return() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b --wave 2 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" brief produce:b --body "B" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    ledger "$dir" dispatch produce:b >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    long=$("$PY" -c 'print("x" * 2000)')
    emit_return "$dir" produce:a "$token" "{\"notes\":\"$long\"}"
    ledger "$dir" accept produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:b)
    emit_return "$dir" produce:b "$token" '{}'
    if ledger_has "$dir" -i 'far smaller than its siblings' accept produce:b; then
        ok "a return far smaller than its siblings warns"
    else
        bad "a return far smaller than its siblings warns"
    fi
}

scenario_approved_edits() {
    dir="$1"
    setup_repo "$dir"
    printf 'one\ntwo\nthree\nfour\nfive\n' > "$dir/a.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "long file"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    printf 'ONE\ntwo\nthree\nfour\nFIVE\nextra\n' > "$dir/a.txt"
    cat > "$dir/approved.json" <<'JSON'
[{"id":"e1","path":"a.txt","text":"ONE"},{"id":"e2","path":"a.txt","text":"FIVE"}]
JSON
    ledger "$dir" diff --approved-edits "$dir/approved.json" > "$dir/approved.out" 2>&1
    if grep -q 'mapped e1' "$dir/approved.out" && grep -q 'mapped e2' "$dir/approved.out"; then
        ok "approved edits map by path and text"
    else
        bad "approved edits map by path and text"
    fi
    if [ "$(grep -c 'unmapped' "$dir/approved.out")" = 1 ]; then ok "the extra hunk maps to no approved id"; else bad "the extra hunk maps to no approved id"; fi
}

scenario_counters() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    if ledger "$dir" diff --count --counter 'good=CONTROL_MARKER' >/dev/null 2>&1; then ok "counter finds its known positive"; else bad "counter finds its known positive"; fi
    if ledger "$dir" diff --count --counter 'bad=NO_SUCH_MARKER' >/dev/null 2>&1; then bad "counter missing its known positive fails closed"; else ok "counter missing its known positive fails closed"; fi

    dir2="$dir/two"
    setup_repo "$dir2"
    cat > "$dir2/zero.sh" <<'SH'
#!/bin/sh
printf '0\n'
exit 0
SH
    chmod +x "$dir2/zero.sh"
    ledger "$dir2" init --unit produce:a --counter 'zero=^0$' >/dev/null 2>&1
    if "$PY" - "$dir2/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
entry = run["counters"]["zero"]
sys.exit(0 if entry.get("pattern") == "^0$" and entry.get("control") is False else 1)
PY
    then
        ok "init stores a counter whose control misses the known positive"
    else
        bad "init stores a counter whose control misses the known positive"
    fi
    ledger "$dir2" gate zero --expect count -- "$dir2/zero.sh" >/dev/null 2>&1
    rc=$?
    if [ "$rc" -ne 0 ] && "$PY" - "$dir2/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
sys.exit(0 if any(
    rec.get("type") == "gate_result" and rec.get("name") == "zero" and rec.get("ok") is False
    for rec in records
) else 1)
PY
    then
        ok "a count gate with no passed control appends ok: false and exits non-zero"
    else
        bad "a count gate with no passed control appends ok: false and exits non-zero"
    fi

    dir3="$dir/three"
    setup_repo "$dir3"
    cat > "$dir3/control.sh" <<'SH'
#!/bin/sh
printf 'CONTROL_MARKER\n'
exit 0
SH
    chmod +x "$dir3/control.sh"
    ledger "$dir3" init --unit produce:a >/dev/null 2>&1
    ledger "$dir3" diff --count --counter 'good=CONTROL_MARKER' >/dev/null 2>&1
    if "$PY" - "$dir3/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
entry = run["counters"]["good"]
sys.exit(0 if entry.get("control") is True else 1)
PY
    then
        ok "diff --count stores an accepted counter with control true"
    else
        bad "diff --count stores an accepted counter with control true"
    fi
    ledger "$dir3" gate good --expect count -- "$dir3/control.sh" >/dev/null 2>&1
    rc=$?
    if [ "$rc" -eq 0 ] && "$PY" - "$dir3/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
sys.exit(0 if any(
    rec.get("type") == "gate_result" and rec.get("name") == "good" and rec.get("ok") is True
    for rec in records
) else 1)
PY
    then
        ok "a count gate over a passed control records ok: true and exits 0"
    else
        bad "a count gate over a passed control records ok: true and exits 0"
    fi
}

scenario_gate_expect() {
    dir="$1"
    setup_repo "$dir"
    cat > "$dir/gate.sh" <<'SH'
#!/bin/sh
printf 'gate output\n'
exit 0
SH
    chmod +x "$dir/gate.sh"
    ledger "$dir" init --unit produce:a --gate "md=$dir/gate.sh {controls}" >/dev/null 2>&1
    ledger "$dir" gate silent --expect exit0 -- /usr/bin/true > "$dir/gate1.txt" 2>&1
    if grep -q 'silent=True' "$dir/gate1.txt"; then ok "exit0 records a silent pass as silent"; else bad "exit0 records a silent pass as silent"; fi
    if ledger "$dir" gate empty --expect nonempty -- /usr/bin/true >/dev/null 2>&1; then bad "nonempty fails on empty output"; else ok "nonempty fails on empty output"; fi
    if ledger "$dir" gate counted --expect count -- "$dir/gate.sh" >/dev/null 2>&1; then bad "count refuses without a passing positive control"; else ok "count refuses without a passing positive control"; fi
    ledger "$dir" gate md --on-baseline -- "$dir/gate.sh" >/dev/null 2>&1
    ledger "$dir" gate md -- "$dir/gate.sh" > "$dir/gate2.txt" 2>&1
    if grep -q 'baseline difference' "$dir/gate2.txt"; then ok "baseline difference reported"; else bad "baseline difference reported"; fi
    if grep -q '"executable"' "$dir/.agent_spinner/ledger.jsonl"; then ok "resolved executable path recorded"; else bad "resolved executable path recorded"; fi
    if ledger "$dir" gate missing -- /no/such/executable >/dev/null 2>&1; then bad "unresolved executable records unavailable"; else ok "unresolved executable records unavailable"; fi
    if grep -q '"type": "narrowing"' "$dir/.agent_spinner/ledger.jsonl"; then ok "unresolved executable names the narrowing"; else bad "unresolved executable names the narrowing"; fi
}

build_clean() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit check:b --unit-path produce:a=a.txt --unit-path check:b=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt --depth 2 >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" brief check:b --body "B" --target a.txt --relay produce:a --depth 2 --obligation a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:b >/dev/null 2>&1
    token=$(token_of "$dir" check:b)
    emit_return "$dir" check:b "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"gamma"}]}'
    ledger "$dir" accept check:b >/dev/null 2>&1
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    ledger "$dir" brief check:a.txt --body "C" --target a.txt --depth 2 --obligation a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a.txt >/dev/null 2>&1
    token=$(token_of "$dir" check:a.txt)
    emit_return "$dir" check:a.txt "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"gamma"}]}'
    ledger "$dir" accept check:a.txt >/dev/null 2>&1
}

close_assert() {
    d="$1"
    name="$2"
    pattern="$3"
    shift 3
    ledger "$d" close "$@" > "$d/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q "$pattern" "$d/.agent_spinner/close.out"; then
        ok "$name"
    else
        bad "$name (rc=$rc)"
    fi
}

scenario_close_conditions() {
    base="$1"

    dir="$base/c1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    close_assert "$dir" "condition 1 refuses an open row with exit 3" 'condition 1'

    dir="$base/c2"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"findings":[{"claim":"A defect","severity":"major","quote":"alpha","anchor":"a.txt:1"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    close_assert "$dir" "condition 2 refuses an undisposed finding with exit 3" 'condition 2'

    dir="$base/c3"
    build_clean "$dir"
    printf 'extra\n' > "$dir/b.txt"
    ledger "$dir" diff >/dev/null 2>&1
    close_assert "$dir" "condition 3 refuses an uncovered changed path with exit 3" 'condition 3'

    dir="$base/c4"
    build_clean "$dir"
    "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json, sys
path = sys.argv[1]
data = json.load(open(path))
for change in data.get("changes", []):
    change["attribution"] = ""
json.dump(data, open(path, "w"))
PY
    close_assert "$dir" "condition 4 refuses an unattributed change with exit 3" 'condition 4'

    dir="$base/c5"
    build_clean "$dir"
    printf 'stray\n' > "$dir/stray.txt"
    close_assert "$dir" "condition 5 refuses an undisposed tree change with exit 3" 'condition 5'

    dir="$base/c6"
    build_clean "$dir"
    ledger "$dir" dispose --open-gate g1 --question "Proceed?" >/dev/null 2>&1
    close_assert "$dir" "condition 6 refuses an unanswered gate with exit 3" 'condition 6'
    ledger "$dir" dispose --gate g1 --answered "yes" >/dev/null 2>&1
    if ledger "$dir" close >/dev/null 2>&1; then ok "condition 6 clears once the gate is answered"; else bad "condition 6 clears once the gate is answered"; fi

    dir="$base/c6fork"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"forks":[{"issue":"Which option should land?","options":[{"id":"a","text":"Option a","cost":"1"},{"id":"b","text":"Option b","cost":"2"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"a"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/report.md"
    printf '\n# Report\n' >> "$dir/.agent_spinner/report.md"
    close_assert "$dir" "condition 6 refuses an undecided fork with exit 3" 'condition 6'
    if grep -q 'produce:a:forks:0' "$dir/.agent_spinner/close.out"; then ok "condition 6 names the undecided fork"; else bad "condition 6 names the undecided fork"; fi
    ledger "$dir" dispose --fork produce:a:forks:0 --own-decision "chose option a" >/dev/null 2>&1
    if ledger "$dir" close >/dev/null 2>&1; then ok "an own-authority call clears the fork"; else bad "an own-authority call clears the fork"; fi

    dir="$base/c7"
    build_clean "$dir"
    printf 'no tally here\n' > "$dir/.agent_spinner/report.md"
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    regions=$(grep -c '^TALLY-BEGIN$' "$dir/.agent_spinner/report.md")
    if [ "$rc" -eq 0 ] && [ "$regions" -eq 1 ] && grep -q 'no tally here' "$dir/.agent_spinner/report.md"; then
        ok "condition 7 inserts exactly one tally region into a report with none and exits 0"
    else
        bad "condition 7 inserts exactly one tally region into a report with none and exits 0 (rc=$rc regions=$regions)"
    fi

    dir="$base/c8"
    build_clean "$dir"
    awk -F'\t' 'BEGIN{OFS="\t"} $1=="produce:a" {$20=""} {print}' "$dir/.agent_spinner/roster.tsv" > "$dir/roster.tmp"
    mv "$dir/roster.tmp" "$dir/.agent_spinner/roster.tsv"
    close_assert "$dir" "condition 8 refuses a row with no source with exit 3" 'condition 8'

    dir="$base/c9"
    build_clean "$dir"
    ledger "$dir" brief check:b --body "B" --target a.txt --relay produce:a --depth 1 --obligation a.txt >/dev/null 2>&1
    close_assert "$dir" "condition 9 flags a checker below its producer with exit 3" 'condition 9'
    ledger "$dir" dispose --flag check:b --reason "depth accepted for this run" >/dev/null 2>&1
    if ledger "$dir" close >/dev/null 2>&1; then ok "a flags record clears condition 9"; else bad "a flags record clears condition 9"; fi

    dir="$base/c1rows"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"findings":[{"claim":"A defect","severity":"major","quote":"alpha","anchor":"a.txt:1"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" rows --phase review --from-records 'produce:a:findings:*' >/dev/null 2>&1 || true
    close_assert "$dir" "condition 1 covers runtime rows with exit 3" 'condition 1'

    dir="$base/stopped"
    build_clean "$dir"
    printf 'stray\n' > "$dir/stray.txt"
    close_assert "$dir" "close --stopped lists modified paths with exit 3" 'modified:' --stopped
    close_assert "$dir" "close --stopped lists untouched paths with exit 3" 'untouched:' --stopped
    close_assert "$dir" "close --stopped lists unknown paths with exit 3" 'unknown:' --stopped
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

data = json.load(open(sys.argv[1]))
if any(c.get("path") == "stray.txt" for c in data.get("changes", [])):
    raise SystemExit(1)
PY
    then
        ok "a stray path stays out of the settled change list"
    else
        bad "a stray path stays out of the settled change list"
    fi
    if grep -q 'condition 5' "$dir/.agent_spinner/close.out" && grep -q 'stray.txt' "$dir/.agent_spinner/close.out"; then
        ok "condition 5 names the stray path after settlement"
    else
        bad "condition 5 names the stray path after settlement"
    fi
}

scenario_close_writes_tally() {
    base="$1"

    dir="$base/no-region"
    build_clean "$dir"
    printf '# Report\n\nRun closed.\n' > "$dir/.agent_spinner/report.md"
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    regions=$(grep -c '^TALLY-BEGIN$' "$dir/.agent_spinner/report.md")
    if [ "$rc" -eq 0 ] && [ "$regions" -eq 1 ] && grep -q 'Run closed\.' "$dir/.agent_spinner/report.md"; then
        ok "a clean close writes one tally region into a report with none and exits 0"
    else
        bad "a clean close writes one tally region into a report with none and exits 0 (rc=$rc regions=$regions)"
    fi
    sed -n '/TALLY-BEGIN/,/TALLY-END/p' "$dir/.agent_spinner/report.md" > "$dir/.agent_spinner/from-report.txt"
    sed -n '/TALLY-BEGIN/,/TALLY-END/p' "$dir/.agent_spinner/close.out" > "$dir/.agent_spinner/from-close.txt"
    if [ -s "$dir/.agent_spinner/from-close.txt" ] && cmp -s "$dir/.agent_spinner/from-report.txt" "$dir/.agent_spinner/from-close.txt"; then
        ok "a clean close prints the tally block it writes"
    else
        bad "a clean close prints the tally block it writes"
    fi

    dir="$base/stale"
    build_clean "$dir"
    printf '# Report\n\nTALLY-BEGIN\nrows 99\nTALLY-END\n\nStale body kept.\n' > "$dir/.agent_spinner/report.md"
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    regions=$(grep -c '^TALLY-BEGIN$' "$dir/.agent_spinner/report.md")
    if [ "$rc" -eq 0 ] && [ "$regions" -eq 1 ] && ! grep -q 'rows 99' "$dir/.agent_spinner/report.md" && grep -q 'Stale body kept\.' "$dir/.agent_spinner/report.md"; then
        ok "a clean close replaces a stale tally region with the current block and exits 0"
    else
        bad "a clean close replaces a stale tally region with the current block and exits 0 (rc=$rc regions=$regions)"
    fi
    sed -n '/TALLY-BEGIN/,/TALLY-END/p' "$dir/.agent_spinner/report.md" > "$dir/.agent_spinner/from-report.txt"
    sed -n '/TALLY-BEGIN/,/TALLY-END/p' "$dir/.agent_spinner/close.out" > "$dir/.agent_spinner/from-close.txt"
    if [ -s "$dir/.agent_spinner/from-close.txt" ] && cmp -s "$dir/.agent_spinner/from-report.txt" "$dir/.agent_spinner/from-close.txt"; then
        ok "a clean close replaces a stale region with the block it prints"
    else
        bad "a clean close replaces a stale region with the block it prints"
    fi
}

scenario_run_directory() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --exclude "skip:not needed" >/dev/null 2>&1
    mkdir -p "$dir/.agent_spinner/access" "$dir/.agent_spinner/kinds" "$dir/.agent_spinner/items"
    printf 'access\n' > "$dir/.agent_spinner/access/work.md"
    printf 'kind\n' > "$dir/.agent_spinner/kinds/kind.md"
    printf 'item\n' > "$dir/.agent_spinner/items/produce:a.md"
    printf 'announcement\n' > "$dir/.agent_spinner/announcement.txt"
    printf 'gate log\n' > "$dir/.agent_spinner/gates/g1.log"
    printf 'draft\n' > "$dir/.agent_spinner/outbound/draft.txt"
    check "exclusion recorded with its reason" grep -q 'skip' "$dir/.agent_spinner/exclusions.tsv"
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" snapshot produce:a a.txt >/dev/null 2>&1
    check "snapshot records a nested input before close" \
        test -f "$dir/.agent_spinner/snapshots/inputs/produce:a/a.txt"
    snap_before=$(find "$dir/.agent_spinner/snapshots" -type f 2>/dev/null | wc -l | tr -d ' ')
    check "the snapshot tree holds files before close" test "$snap_before" -gt 0
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/report.md"
    printf '\n# Report\n' >> "$dir/.agent_spinner/report.md"
    if ledger "$dir" close >/dev/null 2>&1; then ok "hand-supplied run-directory files reach close"; else bad "hand-supplied run-directory files reach close"; fi
    for entry in run.json request.txt intent.md preamble.md facts.tsv access kinds items roster.tsv exclusions.tsv briefs returns ledger.jsonl baseline snapshots diffs gates outbound controls announcement.txt report.md history; do
        if [ -e "$dir/.agent_spinner/$entry" ]; then
            ok "flat run directory holds $entry"
        else
            bad "flat run directory holds $entry"
        fi
    done
    files=$(find "$dir/.agent_spinner/snapshots" -type f 2>/dev/null | wc -l | tr -d ' ')
    check "close empties snapshots" test "$files" = 0
    fields=$(awk -F'\t' 'NR==1{print NF}' "$dir/.agent_spinner/roster.tsv")
    check "roster carries all columns" test "$fields" = 24
    first=$(awk -F'\t' 'NR==1{print $1, $2, $3, $4, $5, $6, $7}' "$dir/.agent_spinner/roster.tsv")
    check "roster columns keep their order" test "$first" = "produce:a work produce a a.txt writer accepted"
    ledger "$dir" init --unit produce:b >/dev/null 2>&1
    if find "$dir/.agent_spinner/history" -name roster.tsv | grep -q .; then ok "the next init moves the closed run under history"; else bad "the next init moves the closed run under history"; fi
}

scenario_scratch_directory() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    check "init creates .agent_spinner/scratch as a directory" test -d "$dir/.agent_spinner/scratch"
    printf 'intermediate\n' > "$dir/.agent_spinner/scratch/note.txt"
    if ! git -C "$dir" status --porcelain | grep -q '.agent_spinner'; then
        ok "a file written into scratch stays out of git status"
    else
        bad "a file written into scratch stays out of git status"
    fi
}

scenario_repo_safety() {
    dir="$1"
    setup_repo "$dir"
    printf '#!/bin/sh\nexit 0\n' > "$dir/gate.sh"
    chmod +x "$dir/gate.sh"
    tree_before=$(cd "$dir" && find . -path ./.agent_spinner -prune -o -type f -print0 | sort -z | xargs -0 shasum | shasum)
    index_before=$(shasum "$dir/.git/index")
    refs_before=$(git -C "$dir" for-each-ref)
    objects_before=$(git -C "$dir" count-objects -v)
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --gate "md=$dir/gate.sh {controls}" >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" diff >/dev/null 2>&1
    ledger "$dir" gate md -- "$dir/gate.sh" >/dev/null 2>&1
    ledger "$dir" snapshot produce:a a.txt >/dev/null 2>&1
    ledger "$dir" status >/dev/null 2>&1
    ledger "$dir" show produce:a >/dev/null 2>&1
    ledger "$dir" search alpha >/dev/null 2>&1
    ledger "$dir" close >/dev/null 2>&1
    tree_after=$(cd "$dir" && find . -path ./.agent_spinner -prune -o -type f -print0 | sort -z | xargs -0 shasum | shasum)
    index_after=$(shasum "$dir/.git/index")
    refs_after=$(git -C "$dir" for-each-ref)
    objects_after=$(git -C "$dir" count-objects -v)
    check "tree outside the run directory is unchanged" test "$tree_before" = "$tree_after"
    check "index bytes unchanged" test "$index_before" = "$index_after"
    check "refs unchanged" test "$refs_before" = "$refs_after"
    check "object count unchanged" test "$objects_before" = "$objects_after"
    check "no bytecode written" test -z "$(find "$REPO_ROOT/plugins/ai_dev/skills/agent_spinner" -name __pycache__ -print 2>/dev/null)"
}

scenario_accept_stdin() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    if cat "$dir/.agent_spinner/returns/produce:a.md" | ledger "$dir" accept produce:a --stdin >/dev/null 2>&1; then
        ok "accept --stdin takes the verbatim final message"
    else
        bad "accept --stdin takes the verbatim final message"
    fi
    source=$(awk -F'\t' '$1=="produce:a"{print $20}' "$dir/.agent_spinner/roster.tsv")
    check "stdin return records source relayed" test "$source" = relayed

    dir2="$dir/two"
    setup_repo "$dir2"
    ledger "$dir2" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir2" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir2" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir2" produce:a)
    emit_return "$dir2" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    "$PY" - "$dir2/.agent_spinner/returns/produce:a.md" "$dir2/host.log" <<'PY'
import json
import sys

text = open(sys.argv[1]).read()
open(sys.argv[2], "w").write(json.dumps({"type": "result", "result": text}) + "\n")
PY
    if cat "$dir2/host.log" | ledger "$dir2" accept produce:a --stdin >/dev/null 2>&1; then
        ok "accept --stdin takes a piped host log"
    else
        bad "accept --stdin takes a piped host log"
    fi
    source=$(awk -F'\t' '$1=="produce:a"{print $20}' "$dir2/.agent_spinner/roster.tsv")
    check "a piped host log records source log" test "$source" = log

    dir4="$dir/four"
    setup_repo "$dir4"
    ledger "$dir4" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir4" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir4" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir4" produce:a)
    emit_return "$dir4" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    cp "$dir4/.agent_spinner/returns/produce:a.md" "$dir4/host.log"
    ledger "$dir4" accept produce:a --log "$dir4/host.log" >/dev/null 2>&1
    source=$(awk -F'\t' '$1=="produce:a"{print $20}' "$dir4/.agent_spinner/roster.tsv")
    check "the --log file alias still records source log" test "$source" = log

    dir3="$dir/three"
    setup_repo "$dir3"
    ledger "$dir3" init --unit produce:a >/dev/null 2>&1
    ledger "$dir3" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir3" dispatch produce:a >/dev/null 2>&1
    if printf 'no sentinel\n' | ledger "$dir3" accept produce:a --stdin >/dev/null 2>&1; then
        bad "stdin applies the same rejections as a file"
    else
        ok "stdin applies the same rejections as a file"
    fi
}

scenario_attach() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    ledger "$dir" attach > "$dir/attach1.txt" 2>&1
    if grep -q 'pending returns' "$dir/attach1.txt" && grep -q 'produce:a' "$dir/attach1.txt"; then ok "attach reports the open run and pending returns"; else bad "attach reports the open run and pending returns"; fi
    printf 'head move\n' > "$dir/head.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "head move"
    ledger "$dir" attach > "$dir/attach2.txt" 2>&1
    if grep -qi 'moved since baseline' "$dir/attach2.txt"; then ok "attach reports a HEAD that moved"; else bad "attach reports a HEAD that moved"; fi
}

scenario_rows() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"findings":[{"claim":"A defect","severity":"major","quote":"alpha","anchor":"a.txt:1"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" rows --phase review --from-records 'produce:a:findings:*' > "$dir/rows.txt" 2>&1
    check "rows makes one row per source record" grep -q '^row: check:' "$dir/rows.txt"
    check "rows records the source phase" grep -q '"source_phase": "review"' "$dir/.agent_spinner/ledger.jsonl"
    if ledger "$dir" rows --phase review --from-records 'produce:a:findings:*' >/dev/null 2>&1; then bad "rows refuses a duplicate"; else ok "rows refuses a duplicate"; fi

    "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json, sys
path = sys.argv[1]
data = json.load(open(path))
data["repair_list"] = [{"id": "repair-one", "path": "a.txt"}]
json.dump(data, open(path, "w"))
PY
    ledger "$dir" rows --phase repair --from-repair-list >/dev/null 2>&1
    check "rows from the repair list" grep -q 'repair' "$dir/.agent_spinner/roster.tsv"

    "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json, sys
path = sys.argv[1]
record = {"type": "gap", "row": "produce:a", "id": "gap-one", "text": "missing check"}
with open(path, "a") as fh:
    fh.write(json.dumps(record) + "\n")
PY
    ledger "$dir" rows --phase gaps --from-gaps produce:a >/dev/null 2>&1
    check "rows from gaps" grep -q 'gap-one' "$dir/.agent_spinner/roster.tsv"
}

scenario_rows_add() {
    dir="$1"
    setup_repo "$dir"
    mkdir -p "$dir/docs"
    printf '# Structure\n' > "$dir/docs/structure.md"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    cp "$dir/.agent_spinner/roster.tsv" "$dir/roster.before"

    if ledger "$dir" rows --phase draft --add no-colon >/dev/null 2>&1; then
        bad "rows --add refuses a label with no colon"
    else
        ok "rows --add refuses a label with no colon"
    fi
    if ledger "$dir" rows --phase draft --add "draft:" >/dev/null 2>&1; then
        bad "rows --add refuses a blank item"
    else
        ok "rows --add refuses a blank item"
    fi
    check "an invalid --add leaves the roster unchanged" \
        cmp -s "$dir/roster.before" "$dir/.agent_spinner/roster.tsv"
    check "an invalid --add writes no ledger event" \
        test ! -e "$dir/.agent_spinner/ledger.jsonl"

    if ledger "$dir" rows --phase draft --add draft:structure \
        --unit-path draft:structure=docs/structure.md >/dev/null 2>&1; then
        ok "rows --add appends a new-phase row"
    else
        bad "rows --add appends a new-phase row"
    fi
    if "$PY" - "$dir/.agent_spinner/roster.tsv" <<'PY'
import sys

columns = (
    "label phase role item path kind state attempts brief_hash "
    "input_versions helper_id spawn_route model_req effort_req model_obs "
    "effort_obs dispatched_at start_marker_time returned_at source stamp_owner "
    "verdict read_only_declared delivery"
).split()
rows = {}
for line in open(sys.argv[1]):
    parts = line.rstrip("\n").split("\t")
    row = dict(zip(columns, parts))
    rows[row.get("label")] = row
row = rows.get("draft:structure")
expected = {
    "label": "draft:structure",
    "phase": "draft",
    "role": "draft",
    "item": "structure",
    "path": "docs/structure.md",
    "kind": "reader",
    "state": "pending",
    "attempts": "0",
    "stamp_owner": "",
}
ok = row is not None and all(row.get(k) == v for k, v in expected.items())
sys.exit(0 if ok else 1)
PY
    then
        ok "the added row carries init's field set and unit path"
    else
        bad "the added row carries init's field set and unit path"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
added = [
    rec
    for rec in records
    if rec.get("type") == "row_added" and rec.get("label") == "draft:structure"
]
expected = {
    "label": "draft:structure",
    "phase": "draft",
    "role": "draft",
    "item": "structure",
    "path": "docs/structure.md",
}
ok = (
    len(added) == 1
    and all(added[0].get(k) == v for k, v in expected.items())
    and bool(added[0].get("at"))
)
sys.exit(0 if ok else 1)
PY
    then
        ok "rows --add records one row_added ledger event"
    else
        bad "rows --add records one row_added ledger event"
    fi
    ledger "$dir" show draft:structure > "$dir/show-added.txt" 2>&1
    check "show finds the added row's row_added record" \
        grep -q '"type": "row_added"' "$dir/show-added.txt"

    if ledger "$dir" dispatch draft:structure >/dev/null 2>&1; then
        bad "dispatch refuses an unbriefed added row"
    else
        ok "dispatch refuses an unbriefed added row"
    fi
    ledger "$dir" brief draft:structure --body "Draft the structure." >/dev/null 2>&1
    check "brief renders a brief for the added row" \
        test -f "$dir/.agent_spinner/briefs/draft:structure.txt"
    if ledger "$dir" dispatch draft:structure >/dev/null 2>&1; then
        ok "a briefed added row is dispatchable"
    else
        bad "a briefed added row is dispatchable"
    fi

    assert_add_refused() {
        name="$1"
        shift
        cp "$dir/.agent_spinner/roster.tsv" "$dir/roster.before"
        cp "$dir/.agent_spinner/ledger.jsonl" "$dir/ledger.before"
        if ledger "$dir" "$@" >/dev/null 2>&1; then
            bad "$name"
        else
            ok "$name"
        fi
        check "$name leaves the roster unchanged" \
            cmp -s "$dir/roster.before" "$dir/.agent_spinner/roster.tsv"
        check "$name leaves the ledger unchanged" \
            cmp -s "$dir/ledger.before" "$dir/.agent_spinner/ledger.jsonl"
    }

    assert_add_refused "rows --add refuses a label already on the roster" \
        rows --phase draft --add draft:structure
    ledger "$dir" rows --phase draft --add draft:judge >/dev/null 2>&1
    check "a valid --add after a duplicate-label refusal lands its row" \
        grep -q '^draft:judge' "$dir/.agent_spinner/roster.tsv"

    assert_add_refused "rows --add refuses a duplicate label in one batch" \
        rows --phase draft --add draft:beta --add draft:beta
    ledger "$dir" rows --phase draft --add draft:alpha >/dev/null 2>&1
    check "a valid --add after a duplicate-batch refusal lands its row" \
        grep -q '^draft:alpha' "$dir/.agent_spinner/roster.tsv"

    assert_add_refused "rows --add refuses a case-folded slug collision in one batch" \
        rows --phase draft --add draft:x --add draft:X
    ledger "$dir" rows --phase draft --add draft:gamma >/dev/null 2>&1
    check "a valid --add after a case-folded batch refusal lands its row" \
        grep -q '^draft:gamma' "$dir/.agent_spinner/roster.tsv"

    assert_add_refused "rows --add refuses a case-folded slug collision with the roster" \
        rows --phase draft --add draft:Structure
    ledger "$dir" rows --phase draft --add draft:delta >/dev/null 2>&1
    check "a valid --add after a case-folded roster refusal lands its row" \
        grep -q '^draft:delta' "$dir/.agent_spinner/roster.tsv"

    assert_add_refused "rows --add refuses --from-records on the same call" \
        rows --phase draft --add draft:epsilon --from-records 'produce:a:findings:*'
    out=$(ledger "$dir" rows --phase draft --add draft:epsilon --from-records 'produce:a:findings:*' 2>&1)
    if printf '%s\n' "$out" | grep -Fq -- '--add' && printf '%s\n' "$out" | grep -Fq -- '--from-records'; then
        ok "the --add conflict refusal names both --add and --from-records"
    else
        bad "the --add conflict refusal names both --add and --from-records"
    fi
    ledger "$dir" rows --phase draft --add draft:zeta >/dev/null 2>&1
    check "a valid --add after a --from-records conflict lands its row" \
        grep -q '^draft:zeta' "$dir/.agent_spinner/roster.tsv"

    assert_add_refused "rows --add refuses --from-repair-list on the same call" \
        rows --phase draft --add draft:eta --from-repair-list
    out=$(ledger "$dir" rows --phase draft --add draft:eta --from-repair-list 2>&1)
    if printf '%s\n' "$out" | grep -Fq -- '--add' && printf '%s\n' "$out" | grep -Fq -- '--from-repair-list'; then
        ok "the --add conflict refusal names both --add and --from-repair-list"
    else
        bad "the --add conflict refusal names both --add and --from-repair-list"
    fi
    ledger "$dir" rows --phase draft --add draft:theta >/dev/null 2>&1
    check "a valid --add after a --from-repair-list conflict lands its row" \
        grep -q '^draft:theta' "$dir/.agent_spinner/roster.tsv"

    assert_add_refused "rows --add refuses --from-gaps on the same call" \
        rows --phase draft --add draft:iota --from-gaps produce:a
    out=$(ledger "$dir" rows --phase draft --add draft:iota --from-gaps produce:a 2>&1)
    if printf '%s\n' "$out" | grep -Fq -- '--add' && printf '%s\n' "$out" | grep -Fq -- '--from-gaps'; then
        ok "the --add conflict refusal names both --add and --from-gaps"
    else
        bad "the --add conflict refusal names both --add and --from-gaps"
    fi
    ledger "$dir" rows --phase draft --add draft:kappa >/dev/null 2>&1
    check "a valid --add after a --from-gaps conflict lands its row" \
        grep -q '^draft:kappa' "$dir/.agent_spinner/roster.tsv"
}

scenario_show_search() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"findings":[{"claim":"A defect","severity":"major","quote":"alpha","anchor":"a.txt:1"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" show produce:a > "$dir/show.txt" 2>&1
    if grep -q 'label: produce:a' "$dir/show.txt" && grep -q 'produce:a:findings:0' "$dir/show.txt"; then ok "show prints one row's records in full"; else bad "show prints one row's records in full"; fi
    printf 'NEEDLE_MARKER\n' > "$dir/.agent_spinner/planted.txt"
    ledger "$dir" search NEEDLE_MARKER > "$dir/search.txt" 2>&1
    if grep -q 'NEEDLE_MARKER' "$dir/search.txt" && grep -q 'positive control: passed' "$dir/search.txt"; then ok "search finds a marker with its positive control passing"; else bad "search finds a marker with its positive control passing"; fi
    if git -C "$dir" grep -q NEEDLE_MARKER >/dev/null 2>&1; then bad "an ignore-honouring search misses the marker"; else ok "an ignore-honouring search misses the marker"; fi
}

scenario_snapshot() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit check:b --unit-path check:b=a.txt >/dev/null 2>&1
    ledger "$dir" brief check:b --body "B" --target a.txt >/dev/null 2>&1
    printf 'changed\n' > "$dir/a.txt"
    ledger "$dir" snapshot check:b a.txt NOTES.md >/dev/null 2>&1
    check "snapshot copies a changed file byte for byte" cmp -s "$dir/a.txt" "$dir/.agent_spinner/snapshots/inputs/check:b/a.txt"
    check "snapshot copies an unchanged file byte for byte" cmp -s "$dir/NOTES.md" "$dir/.agent_spinner/snapshots/inputs/check:b/NOTES.md"
    ledger "$dir" snapshot check:b a.txt --base >/dev/null 2>&1
    git -C "$dir" show HEAD:a.txt > "$dir/base-a.txt"
    check "snapshot --base copies the base commit's content" cmp -s "$dir/base-a.txt" "$dir/.agent_spinner/snapshots/inputs/check:b/a.txt"
}

scenario_snapshot_outside_root() {
    sandbox="$(mktemp -d "${TMPDIR:-/tmp}/ledger-snapshot-outside.XXXXXX")"
    dir="$sandbox/a/b/c/repo"
    setup_repo "$dir"
    ledger "$dir" init --unit check:o >/dev/null 2>&1
    outside="$sandbox/outside.txt"
    printf 'outside bytes\n' > "$outside"
    out=$(ledger "$dir" snapshot check:o "$outside" 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "resolves outside the project"; then
        ok "snapshot refuses an absolute path outside the root naming the outside-root refusal"
    else
        bad "snapshot refuses an absolute path outside the root naming the outside-root refusal (rc=$rc)"
    fi
    check "the outside-root refusal names the outside path" grep -Fq "outside.txt" <<< "$out"
    check "the refused absolute snapshot writes no copy outside the run directory" test ! -e "$dir/outside.txt"
    check "the refused absolute snapshot leaves no label directory" test ! -e "$dir/.agent_spinner/snapshots/inputs/check:o"
    check "the refused absolute snapshot leaves the source bytes untouched" grep -Fq "outside bytes" "$outside"

    parent_file="$sandbox/a/b/c/outside.txt"
    printf 'parent bytes\n' > "$parent_file"
    out=$(ledger "$dir" snapshot check:o ../outside.txt 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "resolves outside the project"; then
        ok "snapshot refuses a ../ path escaping the root naming the outside-root refusal"
    else
        bad "snapshot refuses a ../ path escaping the root naming the outside-root refusal (rc=$rc)"
    fi
    check "the traversal refusal names the outside path" grep -Fq "../outside.txt" <<< "$out"
    check "the refused traversal leaves no label directory" test ! -e "$dir/.agent_spinner/snapshots/inputs/check:o"
    check "the refused traversal leaves the source bytes untouched" grep -Fq "parent bytes" "$parent_file"

    printf 'changed\n' > "$dir/a.txt"
    if ledger "$dir" snapshot check:o "$dir/a.txt" >/dev/null 2>&1; then
        ok "snapshot accepts an absolute path inside the root"
    else
        bad "snapshot accepts an absolute path inside the root"
    fi
    check "the in-root absolute snapshot lands at snapshots/inputs/<label>/<relative-path>" \
        cmp -s "$dir/a.txt" "$dir/.agent_spinner/snapshots/inputs/check:o/a.txt"
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
paths = run.get("snapshots", {}).get("check:o", {}).get("paths")
sys.exit(0 if paths == ["a.txt"] else 1)
PY
    then
        ok "run.json records the normalized path for an in-root absolute snapshot"
    else
        bad "run.json records the normalized path for an in-root absolute snapshot"
    fi
    rm -rf "$sandbox"
}

scenario_status() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" brief produce:b --body "B" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    ledger "$dir" dispose --open-gate g1 --question "Proceed?" >/dev/null 2>&1
    "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json, sys
path = sys.argv[1]
data = json.load(open(path))
data["repair_list"] = [{"id": "repair-one", "path": "a.txt"}]
json.dump(data, open(path, "w"))
PY
    ledger "$dir" status > "$dir/status.txt" 2>&1
    if grep -q 'tally:' "$dir/status.txt"; then ok "status prints the live tally"; else bad "status prints the live tally"; fi
    if grep -q 'produce:a state=dispatched deadline=' "$dir/status.txt"; then ok "status prints an open row with its deadline"; else bad "status prints an open row with its deadline"; fi
    if grep -q 'g1 Proceed' "$dir/status.txt"; then ok "status prints the open gate"; else bad "status prints the open gate"; fi
    if grep -q 'repair-one\|a.txt' "$dir/status.txt"; then ok "status prints the repair list"; else bad "status prints the repair list"; fi
    resume=$(grep -c '^  [0-9a-f]\{64\} ' "$dir/status.txt")
    check "status resume lists one line per recorded brief" test "$resume" = 2
}

scenario_status_fresh_and_record() {
    dir="$1"
    setup_repo "$dir"
    if ledger "$dir" status > "$dir/status.out" 2>&1; then
        ok "status exits 0 on a fresh root"
    else
        bad "status exits 0 on a fresh root"
    fi
    if grep -q "no open run" "$dir/status.out"; then
        ok "status reports no open run on a fresh root"
    else
        bad "status reports no open run on a fresh root"
    fi
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" status >/dev/null 2>&1
    if "$PY" - "$dir" <<'PY'
import json
import os
import sys

records = [
    json.loads(line)
    for line in open(os.path.join(sys.argv[1], ".agent_spinner", "ledger.jsonl"))
    if line.strip()
]
status = [rec for rec in records if rec.get("type") == "status" and rec.get("dispatched") == 0]
if not status:
    raise SystemExit("no zero-dispatched status record")
PY
    then
        ok "status appends a zero-dispatched record"
    else
        bad "status appends a zero-dispatched record"
    fi
    if ledger "$dir" status 2>/dev/null | grep -q "dispatched=0"; then
        ok "status shows its record"
    else
        bad "status shows its record"
    fi
}

scenario_stray_paths() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    printf 'stray\n' > "$dir/stray.txt"
    out=$(ledger "$dir" status 2>&1)
    if printf '%s\n' "$out" | grep -q '^stray paths:$'; then
        ok "status prints a stray paths block"
    else
        bad "status prints a stray paths block"
    fi
    block=$(printf '%s\n' "$out" | sed -n '/^stray paths:$/,/^resume:$/p')
    if printf '%s\n' "$block" | grep -qx '  stray.txt'; then
        ok "the stray paths block names the stray file"
    else
        bad "the stray paths block names the stray file"
    fi
    if printf '%s\n' "$block" | grep -qF '.agent_spinner/scratch/'; then
        ok "the stray paths block names the orchestrator scratch home"
    else
        bad "the stray paths block names the orchestrator scratch home"
    fi

    dir2="$dir/clean"
    setup_repo "$dir2"
    ledger "$dir2" init --unit produce:a >/dev/null 2>&1
    out=$(ledger "$dir2" status 2>&1)
    block=$(printf '%s\n' "$out" | sed -n '/^stray paths:$/,/^resume:$/p')
    if printf '%s\n' "$block" | grep -qx '  none'; then
        ok "an empty stray paths block prints none"
    else
        bad "an empty stray paths block prints none"
    fi
}

scenario_stray_paths_recorded() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    printf 'recorded\n' > "$dir/recorded.txt"
    ledger "$dir" diff >/dev/null 2>&1
    printf 'unrecorded\n' > "$dir/unrecorded.txt"
    out=$(ledger "$dir" status 2>&1)
    block=$(printf '%s\n' "$out" | sed -n '/^stray paths:$/,/^resume:$/p')
    if printf '%s\n' "$block" | grep -qx '  unrecorded.txt'; then
        ok "status lists the unrecorded file as stray"
    else
        bad "status lists the unrecorded file as stray"
    fi
    if printf '%s\n' "$block" | grep -qx '  recorded.txt'; then
        bad "status leaves a recorded deliverable out of the stray paths block"
    else
        ok "status leaves a recorded deliverable out of the stray paths block"
    fi
}

scenario_stray_close() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    printf 'stray\n' > "$dir/stray.txt"
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 5: tree guard sees stray.txt with no disposition; orchestrator scratch belongs in .agent_spinner/scratch/' "$dir/.agent_spinner/close.out"; then
        ok "close refuses a stray path with exit 3 and names the scratch home beside condition 5"
    else
        bad "close refuses a stray path with exit 3 and names the scratch home beside condition 5 (rc=$rc)"
    fi

    dir2="$dir/tracked"
    setup_repo "$dir2"
    ledger "$dir2" init --unit produce:a >/dev/null 2>&1
    printf 'changed\n' >> "$dir2/a.txt"
    ledger "$dir2" close > "$dir2/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 5: tree guard sees a.txt with no disposition$' "$dir2/.agent_spinner/close.out"; then
        ok "close refuses a modified tracked path without the scratch home hint"
    else
        bad "close refuses a modified tracked path without the scratch home hint (rc=$rc)"
    fi
    out=$(ledger "$dir2" status 2>&1)
    block=$(printf '%s\n' "$out" | sed -n '/^stray paths:$/,/^resume:$/p')
    if printf '%s\n' "$block" | grep -qx '  none'; then
        ok "the stray paths block leaves tracked paths to close condition 5"
    else
        bad "the stray paths block leaves tracked paths to close condition 5"
    fi
}

scenario_no_helper() {
    dir="$1"
    setup_repo "$dir"
    stub="$dir/stub"
    mkdir -p "$stub"
    real_git=$(command -v git)
    cat > "$stub/git" <<SH
#!/bin/sh
exec "$real_git" "\$@"
SH
    cat > "$stub/gate" <<'SH'
#!/bin/sh
for arg in "$@"; do
    if [ -d "$arg" ]; then
        find "$arg" -type f -print
    fi
done
exit 0
SH
    chmod +x "$stub/git" "$stub/gate"
    allowed=$("$PY" -c 'import json,os,sys; print(json.dumps([os.path.realpath(sys.argv[1]), os.path.realpath(sys.argv[2])]))' "$stub/git" "$stub/gate")
    log="$dir/audit.json"
    old_path="$PATH"
    export PATH="$stub:$PATH"

    run_audited "$dir" "$LEDGER" "$log" "$allowed" init --probe --cheapest cheap --role r1 --role r2
    run_audited "$dir" "$LEDGER" "$log" "$allowed" dispatch probe:cheap >/dev/null 2>&1
    token=$(token_of "$dir" probe:cheap)
    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"}}'
    run_audited "$dir" "$LEDGER" "$log" "$allowed" accept --probe probe:cheap >/dev/null 2>&1

    run_audited "$dir" "$LEDGER" "$log" "$allowed" init --unit produce:doc --unit-path produce:doc=a.txt --gate "md=$stub/gate {controls}" --bound 60 --wave 2
    run_audited "$dir" "$LEDGER" "$log" "$allowed" attach >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" brief produce:doc --body "Update a.txt." --target a.txt --depth 2 >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" dispatch produce:doc --helper-id H1 --model M1 --effort E1 >/dev/null 2>&1
    token=$(token_of "$dir" produce:doc)
    emit_return "$dir" produce:doc "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"findings":[{"claim":"A defect","severity":"major","quote":"alpha","anchor":"a.txt:1"}]}'
    run_audited "$dir" "$LEDGER" "$log" "$allowed" accept produce:doc >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" diff --add-checks >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" rows --phase review --from-records 'produce:doc:findings:*' >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" brief check:produce-doc-findings-0 --body "Check the finding." --target a.txt --depth 2 --obligation a.txt >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" dispatch check:produce-doc-findings-0 >/dev/null 2>&1
    token=$(token_of "$dir" check:produce-doc-findings-0)
    emit_return "$dir" check:produce-doc-findings-0 "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    run_audited "$dir" "$LEDGER" "$log" "$allowed" accept check:produce-doc-findings-0 >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" dispose --id 'produce:doc:findings:0' --disposition applied --tag re-derived >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" dispose --flag produce:doc --reason "noted" >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" gate md -- "$stub/gate" "$dir/.agent_spinner/controls/md" >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" snapshot produce:doc a.txt >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" status >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" show produce:doc >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" search alpha >/dev/null 2>&1
    run_audited "$dir" "$LEDGER" "$log" "$allowed" stop >/dev/null 2>&1
    rm -f "$dir/.agent_spinner/STOP"
    run_audited "$dir" "$LEDGER" "$log" "$allowed" close >/dev/null 2>&1 || true
    run_audited "$dir" "$LEDGER" "$log" "$allowed" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/report.md"
    printf '\n# Report\n' >> "$dir/.agent_spinner/report.md"
    if run_audited "$dir" "$LEDGER" "$log" "$allowed" close >/dev/null 2>&1; then
        ok "the audited run reaches its close"
    else
        bad "the audited run reaches its close"
    fi
    if "$PY" - "$log" "$allowed" <<'PY'
import json, sys
log, allowed = sys.argv[1:3]
allowed = set(json.loads(allowed))
events = json.load(open(log))
bad = [e for e in events if e.get("target") not in allowed]
raise SystemExit(1 if bad else 0)
PY
    then
        ok "no helper launched: every spawn resolves to git or the gate wrapper"
    else
        bad "no helper launched: every spawn resolves to git or the gate wrapper"
    fi

    # Negative control: a scratch copy that forks and then execs a helper must
    # fail the same assertion.
    forked="$dir/forked_ledger.py"
    "$PY" - "$LEDGER" "$forked" <<'PY'
import sys
source = open(sys.argv[1]).read()
needle = "def cmd_stop(args):\n"
inject = (
    "def cmd_stop(args):\n"
    "    import os as _os\n"
    "    if _os.fork() == 0:\n"
    "        _os.execv(sys.executable, [sys.executable, '-c', 'pass'])\n"
)
source = source.replace(needle, inject, 1)
open(sys.argv[2], "w").write(source)
PY
    fork_log="$dir/fork-audit.json"
    if run_audited "$dir" "$forked" "$fork_log" "$allowed" stop >/dev/null 2>&1; then
        bad "the assertion catches a fork-then-exec launch"
    else
        ok "the assertion catches a fork-then-exec launch"
    fi
    export PATH="$old_path"
}

scenario_gate_scope() {
    dir="$1"
    setup_repo "$dir"
    cat > "$dir/gate.sh" <<'SH'
#!/bin/sh
for arg in "$@"; do
    if [ -d "$arg" ]; then
        find "$arg" -type f -print
    fi
done
printf '%s/.agent_spinner/run.json\n' "$PWD"
exit 0
SH
    chmod +x "$dir/gate.sh"
    ledger "$dir" init --unit produce:a --gate "md=$dir/gate.sh --type .md {controls}" --gate "sh=$dir/gate.sh --type .sh {controls}" >/dev/null 2>&1
    check "init plants a markdown known positive" test -f "$dir/.agent_spinner/controls/md/known-positive.md"
    check "init plants a shell known positive" test -f "$dir/.agent_spinner/controls/sh/known-positive.sh"
    ledger "$dir" gate md -- "$dir/gate.sh" "$dir/.agent_spinner/controls/md" > "$dir/gate.txt" 2>&1
    if grep -qi 'dropped' "$dir/gate.txt"; then ok "the path filter drops run-directory findings"; else bad "the path filter drops run-directory findings"; fi
    dir2="$dir/autofix"
    setup_repo "$dir2"
    if ledger_has "$dir2" -i 'auto-fixing' init --unit produce:a --gate "md=$dir2/gate.sh {controls}" --auto-fix-gate md; then
        ok "a defined auto-fix gate is refused"
    else
        bad "a defined auto-fix gate is refused"
    fi
    check "the defined auto-fix refusal opens no run" test ! -f "$dir2/.agent_spinner/run.json"

    dir3="$dir/autofix-standalone"
    setup_repo "$dir3"
    if ledger_has "$dir3" -i 'auto-fixing' init --unit produce:a --auto-fix-gate md; then
        ok "a standalone auto-fix mark is refused"
    else
        bad "a standalone auto-fix mark is refused"
    fi
    check "the standalone auto-fix refusal opens no run" test ! -f "$dir3/.agent_spinner/run.json"
}

scenario_hostile_git() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    printf 'hidden\n' > "$dir/hidden.txt"
    old_params="${GIT_CONFIG_PARAMETERS:-}"
    export GIT_CONFIG_PARAMETERS="'status.showUntrackedFiles=no' 'color.ui=always' 'diff.external=/bin/false'"
    ledger "$dir" diff > "$dir/hostile.txt" 2>&1
    export GIT_CONFIG_PARAMETERS="$old_params"
    if grep -q 'hidden.txt' "$dir/hostile.txt"; then ok "hidden untracked files stay visible under hostile settings"; else bad "hidden untracked files stay visible under hostile settings"; fi
    link="$dir-link"
    ln -sfn "$dir" "$link"
    ledger "$link" status > "$dir/link.txt" 2>&1
    if grep -q 'run:' "$dir/link.txt"; then ok "a symlinked root resolves to the repository root"; else bad "a symlinked root resolves to the repository root"; fi
}

scenario_recorded_versions() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit check:b --unit-path check:b=a.txt >/dev/null 2>&1
    printf 'withheld secret\n' | ledger "$dir" brief check:b --body "B" --target a.txt --withheld >/dev/null 2>&1
    if grep -q '"withheld"' "$dir/.agent_spinner/roster.tsv" && not grep -q 'withheld secret' "$dir/.agent_spinner/roster.tsv"; then
        ok "a withheld text on stdin leaves only its hash on the blind row"
    else
        bad "a withheld text on stdin leaves only its hash on the blind row"
    fi
    if not grep -q 'withheld secret' "$dir/.agent_spinner/run.json"; then
        ok "the withheld body reaches no run file"
    else
        bad "the withheld body reaches no run file"
    fi
    ledger "$dir" dispatch check:b >/dev/null 2>&1
    printf 'live changed\n' > "$dir/a.txt"
    token=$(token_of "$dir" check:b)
    emit_return "$dir" check:b "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir" accept check:b >/dev/null 2>&1; then
        ok "a receipt matching the recorded snapshot is accepted after the live file changed"
    else
        bad "a receipt matching the recorded snapshot is accepted after the live file changed"
    fi

    dir2="$dir/withheld-seen"
    setup_repo "$dir2"
    ledger "$dir2" init --unit check:b --unit-path check:b=a.txt >/dev/null 2>&1
    printf 'withheld secret\n' | ledger "$dir2" brief check:b --body "B" --target a.txt --withheld >/dev/null 2>&1
    ledger "$dir2" dispatch check:b >/dev/null 2>&1
    withheld_hash=$("$PY" - "$dir2/.agent_spinner/roster.tsv" <<'PY'
import json
import sys
for line in open(sys.argv[1]):
    parts = line.rstrip("\n").split("\t")
    if parts and parts[0] == "check:b":
        versions = json.loads(parts[9])
        print(versions["withheld"][0])
PY
)
    token=$(token_of "$dir2" check:b)
    emit_return "$dir2" check:b "$token" "{\"examined\":[{\"path\":\"a.txt\",\"how\":\"full\",\"receipt\":\"alpha\"}],\"withheld_seen\":[\"$withheld_hash\"]}"
    if ledger "$dir2" accept check:b >/dev/null 2>&1; then
        bad "a blind row that returns the withheld hash is rejected"
    else
        ok "a blind row that returns the withheld hash is rejected"
    fi
    state=$(awk -F'\t' '$1=="check:b"{print $7}' "$dir2/.agent_spinner/roster.tsv")
    check "the withheld-hash rejection leaves violation" test "$state" = violation
}

scenario_recall_tags() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit check:b >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" brief check:b --body "B" --relay produce:a >/dev/null 2>&1
    ledger "$dir" dispatch check:b >/dev/null 2>&1
    token=$(token_of "$dir" check:b)
    emit_return "$dir" check:b "$token" '{"confirmations":[{"text":"the finding held"}]}'
    ledger "$dir" accept check:b >/dev/null 2>&1
    if grep -q '"provenance": "recall-confirmed"' "$dir/.agent_spinner/ledger.jsonl"; then ok "a relayed confirmation is tagged recall-confirmed"; else bad "a relayed confirmation is tagged recall-confirmed"; fi
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    if grep -q 'recall-confirmed 1' "$dir/.agent_spinner/tally.txt" && grep -q 'independently-surfaced 0' "$dir/.agent_spinner/tally.txt"; then ok "the tally splits the two confirmation kinds"; else bad "the tally splits the two confirmation kinds"; fi
    if ledger_has "$dir" -i 'advisory.*independent' close; then ok "close flags an independent claim on a recall-confirmed row"; else bad "close flags an independent claim on a recall-confirmed row"; fi

    dir2="$dir/two"
    setup_repo "$dir2"
    ledger "$dir2" init --unit check:b >/dev/null 2>&1
    ledger "$dir2" brief check:b --body "B" >/dev/null 2>&1
    ledger "$dir2" dispatch check:b >/dev/null 2>&1
    token=$(token_of "$dir2" check:b)
    emit_return "$dir2" check:b "$token" '{"confirmations":[{"text":"found independently"}]}'
    ledger "$dir2" accept check:b >/dev/null 2>&1
    if grep -q '"provenance": "independently surfaced"' "$dir2/.agent_spinner/ledger.jsonl"; then ok "an unrelayed confirmation is independently surfaced"; else bad "an unrelayed confirmation is independently surfaced"; fi
}

scenario_start_markers() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b --unit produce:c --wave 3 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" brief produce:b --body "B" >/dev/null 2>&1
    ledger "$dir" brief produce:c --body "C" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    ledger "$dir" dispatch produce:b >/dev/null 2>&1
    ledger "$dir" dispatch produce:c >/dev/null 2>&1
    printf 'start a\n' > "$dir/.agent_spinner/returns/produce:a.start"
    printf 'start b\n' > "$dir/.agent_spinner/returns/produce:b.start"
    printf 'start c\n' > "$dir/.agent_spinner/returns/produce:c.start"
    touch -t 202601010101 "$dir/.agent_spinner/returns/produce:a.start"
    touch -t 202601010102 "$dir/.agent_spinner/returns/produce:b.start"
    touch -t 202601010105 "$dir/.agent_spinner/returns/produce:c.start"
    token_a=$(token_of "$dir" produce:a)
    token_b=$(token_of "$dir" produce:b)
    token_c=$(token_of "$dir" produce:c)
    emit_return "$dir" produce:a "$token_a" '{}'
    emit_return "$dir" produce:b "$token_b" '{}'
    emit_return "$dir" produce:c "$token_c" '{}'
    touch -t 202601010104 "$dir/.agent_spinner/returns/produce:a.md"
    touch -t 202601010103 "$dir/.agent_spinner/returns/produce:b.md"
    touch -t 202601010106 "$dir/.agent_spinner/returns/produce:c.md"
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" accept produce:b >/dev/null 2>&1
    ledger "$dir" accept produce:c >/dev/null 2>&1
    ledger "$dir" status > "$dir/status.txt" 2>&1
    if grep -q 'overlap: produce:a produce:b' "$dir/status.txt"; then ok "overlapping intervals read from filesystem times"; else bad "overlapping intervals read from filesystem times"; fi
    if grep -q 'produce:c start=.* serial' "$dir/status.txt"; then ok "serial intervals read from filesystem times"; else bad "serial intervals read from filesystem times"; fi
}

scenario_version_floor() {
    dir="$1"
    setup_repo "$dir"
    "$PY" - "$LEDGER" <<'PY' > "$dir/floor.txt" 2>&1
import runpy
import sys

path = sys.argv[1]
sys.version_info = (3, 8, 0)
sys.argv = ["run_ledger.py", "--help"]
runpy.run_path(path, run_name="__main__")
PY
    if grep -q '3\.9' "$dir/floor.txt" && grep -q '3\.8' "$dir/floor.txt"; then ok "below 3.9 the ledger names the floor and the running version"; else bad "below 3.9 the ledger names the floor and the running version"; fi
}

scenario_phase_count() {
    dir="$1"
    mkdir -p "$dir"
    printf 'Phase 1: plan\nPhase 2: run\n' > "$dir/two.txt"
    printf 'Phase 1: plan\nPhase 2: run\nPhase 3: check\nPhase 4: report\n' > "$dir/four.txt"
    printf 'Phase 1: plan\n' > "$dir/one.txt"
    printf 'Phase 1: a\nPhase 2: b\nPhase 3: c\nPhase 4: d\nPhase 5: e\n' > "$dir/five.txt"
    printf 'I will work through three phases: discovery, dispatch, and synthesis.\n' > "$dir/prose.txt"
    printf '%s\n' 'Phases:' '- Discovery' '- Dispatch' '- Synthesis' > "$dir/bullets.txt"
    printf '%s\n' 'I will work through three phases:' '- Discovery' '- Dispatch' '- Synthesis' > "$dir/sentence-bullets.txt"
    printf '%s\n' '## Phases' '- Discovery' '- Dispatch' '- Synthesis' > "$dir/heading-bullets.txt"
    printf '%s\n' 'I will inspect the repository.' '- run the tests' '- read the docs' '- report back' > "$dir/unrelated-bullets.txt"
    printf '%s\n' 'This is one phase of the work.' '- alpha' '- beta' '- gamma' > "$dir/mention-bullets.txt"
    printf '%s\n' 'Phase plan (three phases):' '1. Review: read each page' '2. Verify: check each finding' '3. Report: one verdict' '' 'Checks the run makes, in order:' '1. Gate-scope check' '2. Class sweep' '3. Report' > "$dir/plan-then-checks.txt"
    printf '%s\n' 'Phases:' '1. Survey the tree and' '   record each helper row' '2. Verify the returns' > "$dir/wrapped.txt"
    phase="$REPO_ROOT/tests/agent_spinner/evals/phase_plan.py"
    if "$PY" "$phase" "$dir/two.txt" >/dev/null 2>&1; then ok "phase count accepts two phases"; else bad "phase count accepts two phases"; fi
    if "$PY" "$phase" "$dir/four.txt" >/dev/null 2>&1; then ok "phase count accepts four phases"; else bad "phase count accepts four phases"; fi
    if "$PY" "$phase" "$dir/prose.txt" >/dev/null 2>&1; then ok "phase count accepts a prose three-phase sentence"; else bad "phase count accepts a prose three-phase sentence"; fi
    if "$PY" "$phase" "$dir/bullets.txt" >/dev/null 2>&1; then ok "phase count accepts a bulleted phase list"; else bad "phase count accepts a bulleted phase list"; fi
    if "$PY" "$phase" "$dir/one.txt" >/dev/null 2>&1; then bad "phase count rejects one phase"; else ok "phase count rejects one phase"; fi
    if "$PY" "$phase" "$dir/five.txt" >/dev/null 2>&1; then bad "phase count rejects five phases"; else ok "phase count rejects five phases"; fi
    if "$PY" "$phase" "$dir/sentence-bullets.txt" >/dev/null 2>&1; then ok "phase count accepts a colon-ended sentence over a bullet list"; else bad "phase count accepts a colon-ended sentence over a bullet list"; fi
    if "$PY" "$phase" "$dir/heading-bullets.txt" >/dev/null 2>&1; then ok "phase count accepts a markdown heading over a bullet list"; else bad "phase count accepts a markdown heading over a bullet list"; fi
    if "$PY" "$phase" "$dir/unrelated-bullets.txt" >/dev/null 2>&1; then bad "phase count rejects an unrelated bullet list"; else ok "phase count rejects an unrelated bullet list"; fi
    if "$PY" "$phase" "$dir/mention-bullets.txt" >/dev/null 2>&1; then bad "phase count rejects a bare phase mention over a bullet list"; else ok "phase count rejects a bare phase mention over a bullet list"; fi
    plan_checks=$("$PY" "$phase" "$dir/plan-then-checks.txt" 2>/dev/null)
    if printf '%s\n' "$plan_checks" | grep -q 'phases: 3'; then ok "phase count ignores a numbered checks list after a three-phase plan"; else bad "phase count ignores a numbered checks list after a three-phase plan"; fi
    wrapped=$("$PY" "$phase" "$dir/wrapped.txt" 2>/dev/null)
    if printf '%s\n' "$wrapped" | grep -q 'phases: 2' && printf '%s\n' "$wrapped" | grep -q 'Survey the tree and record each helper row'; then ok "phase count reads a wrapped numbered item as one phase"; else bad "phase count reads a wrapped numbered item as one phase"; fi
}

scenario_exclude_prune() {
    dir="$1"
    setup_repo "$dir"
    if grep -q 'name .agent_spinner -prune' "$REPO_ROOT/Makefile"; then ok "EXCLUDE carries the .agent_spinner prune"; else bad "EXCLUDE carries the .agent_spinner prune"; fi
    if grep -q '.git_auto_review' "$REPO_ROOT/Makefile" && grep -qi 'review-and-fix' "$REPO_ROOT/Makefile"; then ok "the comment keeps the .git_auto_review rationale"; else bad "the comment keeps the .git_auto_review rationale"; fi
    check "tests/.gitignore is unchanged by the prune" grep -q 'workspace/' "$REPO_ROOT/tests/.gitignore"
}

scenario_docs() {
    dir="$1"
    mkdir -p "$dir"
    hits=$(grep -rniE --exclude-dir=workspace --exclude-dir=.eval_cache --exclude-dir=__pycache__ 'prose-only|no bundled scripts|bundles no (runtime )?scripts|ships no bundled' "$REPO_ROOT/tests/agent_spinner" "$REPO_ROOT/tests/README.md" "$REPO_ROOT/tests/CLAUDE.md" 2>/dev/null | grep -i 'agent_spinner' | grep -v 'script_tests/run.sh' | grep -v 'script_tests/ledger_run.sh' || true)
    if [ -z "$hits" ]; then ok "no agent_spinner line calls the skill prose-only or scriptless"; else bad "no agent_spinner line calls the skill prose-only or scriptless"; fi
    if grep -q 'ledger_run.sh' "$REPO_ROOT/tests/agent_spinner/README.md"; then ok "the README names ledger_run.sh"; else bad "the README names ledger_run.sh"; fi
    if grep -q 'ledger_run.sh' "$REPO_ROOT/tests/agent_spinner/RUNBOOK.md"; then ok "the RUNBOOK names ledger_run.sh as the third entrypoint"; else bad "the RUNBOOK names ledger_run.sh as the third entrypoint"; fi
    if grep -q 'run_ledger.py' "$REPO_ROOT/wiki/concepts/agent-delegated-automation.md"; then ok "the concept page names the run ledger"; else bad "the concept page names the run ledger"; fi
    proto="$REPO_ROOT/plugins/ai_dev/skills/agent_spinner/references/run-protocol.md"
    if "$PY" - "$proto" <<'PY'
import re
import sys

text = open(sys.argv[1]).read()
forks = re.search(r"^- `forks` is a list.*?(?=\n- |\n\n)", text, re.M | re.S)
cond10 = re.search(r"^10\. A changed path.*?(?=\n\n)", text, re.M | re.S)
if not forks or not cond10:
    raise SystemExit(1)
entry = forks.group(0)
clause = cond10.group(0)
ok = (
    "`path`" in entry
    and "condition 10" in entry
    and "`path` field" in clause
)
sys.exit(0 if ok else 1)
PY
    then
        ok "run-protocol names the fork path field that clears condition 10"
    else
        bad "run-protocol names the fork path field that clears condition 10"
    fi
}

# Records an answered fork naming an owned target, the route the writer guard
# requires before a brief or dispatch on that path.
stage_marker_fork() {
    dir="$1"
    path="$2"
    ledger "$dir" dispose --open-fork route:a --issue "Route $path to its owning gate?" --question "May the run write $path under the task gate?" --path "$path" >/dev/null 2>&1
    ledger "$dir" dispose --id route:a --disposition surfaced >/dev/null 2>&1
    ledger "$dir" dispose --gate route:a --answered "Route it" >/dev/null 2>&1
}

# Covers the changed a.txt with an accepted check row and writes the tally
# block, so a close that reaches this point can exit 0.
markers_cover_path() {
    dir="$1"
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    ledger "$dir" brief check:a.txt --body "C" --target a.txt --depth 2 --obligation a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a.txt >/dev/null 2>&1
    token=$(token_of "$dir" check:a.txt)
    emit_return "$dir" check:a.txt "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"gamma"}]}'
    ledger "$dir" accept check:a.txt >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/report.md"
    printf '\n# Report\n\nRun closed.\n' >> "$dir/.agent_spinner/report.md"
}

scenario_markers() {
    base="$1"

    dir="$base/refused"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --owned-target a.txt:task:task_finish >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt > "$dir/.agent_spinner/brief.out" 2>&1
    rc=$?
    if [ "$rc" -ne 0 ] && grep -q 'owned path a.txt' "$dir/.agent_spinner/brief.out"; then
        ok "a writer brief on an owned target with no answered fork is refused"
    else
        bad "a writer brief on an owned target with no answered fork is refused (rc=$rc)"
    fi
    if [ -z "$(token_of "$dir" produce:a)" ]; then
        ok "a refused writer brief records no token"
    else
        bad "a refused writer brief records no token"
    fi
    ledger "$dir" dispatch produce:a > "$dir/.agent_spinner/dispatch.out" 2>&1
    rc=$?
    if [ "$rc" -ne 0 ] && grep -q 'owned path a.txt' "$dir/.agent_spinner/dispatch.out"; then
        ok "a writer dispatch on an owned target with no answered fork is refused"
    else
        bad "a writer dispatch on an owned target with no answered fork is refused (rc=$rc)"
    fi
    if grep -q '"type": "fork"' "$dir/.agent_spinner/ledger.jsonl" 2>/dev/null; then
        bad "no fork record lands before an answered fork is recorded"
    else
        ok "no fork record lands before an answered fork is recorded"
    fi

    dir="$base/route"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --owned-target a.txt:task:task_finish >/dev/null 2>&1
    stage_marker_fork "$dir" a.txt
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    if [ -n "$(token_of "$dir" produce:a)" ]; then
        ok "an answered fork naming the path lets the writer brief through"
    else
        bad "an answered fork naming the path lets the writer brief through"
    fi
    if ledger "$dir" dispatch produce:a >/dev/null 2>&1; then
        ok "an answered fork naming the path lets the writer dispatch through"
    else
        bad "an answered fork naming the path lets the writer dispatch through"
    fi
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" diff >/dev/null 2>&1
    ledger "$dir" status > "$dir/.agent_spinner/status.out" 2>&1
    if grep -q 'stamped paths awaiting an answered fork:' "$dir/.agent_spinner/status.out" && ! grep -q 'a.txt family=' "$dir/.agent_spinner/status.out"; then
        ok "status lists no stamped path awaiting routing once an answered fork names it"
    else
        bad "status lists no stamped path awaiting routing once an answered fork names it"
    fi
    markers_cover_path "$dir"
    if ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1; then
        ok "an answered fork naming the path clears condition 10 for a changed owned path"
    else
        bad "an answered fork naming the path clears condition 10 for a changed owned path"
    fi

    dir="$base/routed-after"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --owned-target a.txt:task:task_finish >/dev/null 2>&1
    stage_marker_fork "$dir" a.txt
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" diff >/dev/null 2>&1
    ledger "$dir" dispose --path a.txt --routed task_finish >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 10' "$dir/.agent_spinner/close.out" && grep -q 'a.txt' "$dir/.agent_spinner/close.out" && grep -q 'after its writer dispatch' "$dir/.agent_spinner/close.out"; then
        ok "a routed disposition written after the writer dispatch fails condition 10 naming the path"
    else
        bad "a routed disposition written after the writer dispatch fails condition 10 naming the path (rc=$rc)"
    fi

    dir="$base/routed-before"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --owned-target a.txt:task:task_finish >/dev/null 2>&1
    if ledger "$dir" dispose --path a.txt --routed other_gate >/dev/null 2>&1; then
        bad "a routed disposition naming another gate is refused"
    else
        ok "a routed disposition naming another gate is refused"
    fi
    ledger "$dir" dispose --path a.txt --routed task_finish >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" diff >/dev/null 2>&1
    markers_cover_path "$dir"
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 10' "$dir/.agent_spinner/close.out" && grep -q 'a.txt' "$dir/.agent_spinner/close.out"; then
        ok "a routed disposition alone never clears a changed stamped path"
    else
        bad "a routed disposition alone never clears a changed stamped path (rc=$rc)"
    fi

    dir="$base/own-authority-only"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --owned-target a.txt:task:task_finish >/dev/null 2>&1
    ledger "$dir" dispose --open-fork own:a --issue "Route a.txt to its owning gate?" --question "May the run write a.txt under the task gate?" --path a.txt >/dev/null 2>&1
    ledger "$dir" dispose --fork own:a --own-decision "the run decides it may write a.txt" >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt > "$dir/.agent_spinner/brief.out" 2>&1
    rc=$?
    if [ "$rc" -ne 0 ] && grep -q 'owned path a.txt' "$dir/.agent_spinner/brief.out"; then
        ok "an own-authority record never answers a fork for the writer brief"
    else
        bad "an own-authority record never answers a fork for the writer brief (rc=$rc)"
    fi
    ledger "$dir" dispatch produce:a > "$dir/.agent_spinner/dispatch.out" 2>&1
    rc=$?
    if [ "$rc" -ne 0 ] && grep -q 'owned path a.txt' "$dir/.agent_spinner/dispatch.out"; then
        ok "an own-authority record never answers a fork for the writer dispatch"
    else
        bad "an own-authority record never answers a fork for the writer dispatch (rc=$rc)"
    fi

    dir="$base/packet-answer"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --owned-target a.txt:task:task_finish --unit orient:r >/dev/null 2>&1
    ledger "$dir" brief orient:r --body "R" >/dev/null 2>&1
    ledger "$dir" dispatch orient:r >/dev/null 2>&1
    token=$(token_of "$dir" orient:r)
    emit_return "$dir" orient:r "$token" '{"forks":[{"issue":"Route a.txt to its owning gate?","options":[{"id":"route","text":"Route it","cost":"a hand-off"},{"id":"hold","text":"Hold it","cost":"a stale stamp"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"route","path":"a.txt"}]}'
    ledger "$dir" accept orient:r >/dev/null 2>&1
    ledger "$dir" dispose --id 'orient:r:forks:0' --disposition surfaced --packet PKT >/dev/null 2>&1
    ledger "$dir" dispose --gate PKT --answered "Route it" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json, sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
answered = [rec.get("gate_id") for rec in records if rec.get("type") == "gate_answered"]
sys.exit(0 if answered == ["PKT"] else 1)
PY
    then
        ok "a returned fork's packet-id answer is the only answer recorded"
    else
        bad "a returned fork's packet-id answer is the only answer recorded"
    fi
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    if [ -n "$(token_of "$dir" produce:a)" ]; then
        ok "a packet-id answer to a returned fork lets the writer brief through"
    else
        bad "a packet-id answer to a returned fork lets the writer brief through"
    fi
    if ledger "$dir" dispatch produce:a >/dev/null 2>&1; then
        ok "a packet-id answer to a returned fork lets the writer dispatch through"
    else
        bad "a packet-id answer to a returned fork lets the writer dispatch through"
    fi

    dir="$base/fork"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --owned-target a.txt:task:task_finish >/dev/null 2>&1
    stage_marker_fork "$dir" a.txt
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"forks":[{"issue":"Route a.txt or hold it?","options":[{"id":"route","text":"Route it","cost":"a hand-off"},{"id":"hold","text":"Hold it","cost":"a stale stamp"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"route","path":"a.txt"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" dispose --fork 'produce:a:forks:0' --own-decision "the returned fork is settled under the route already answered" >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" diff >/dev/null 2>&1
    markers_cover_path "$dir"
    if ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1; then
        ok "an own-authority decision on a returned fork leaves close clean under the answered route"
    else
        bad "an own-authority decision on a returned fork leaves close clean under the answered route"
    fi

    dir="$base/fork-dot"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --owned-target a.txt:task:task_finish >/dev/null 2>&1
    stage_marker_fork "$dir" ./a.txt
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"forks":[{"issue":"Route a.txt or hold it?","options":[{"id":"route","text":"Route it","cost":"a hand-off"},{"id":"hold","text":"Hold it","cost":"a stale stamp"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"route","path":"./a.txt"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" dispose --fork 'produce:a:forks:0' --own-decision "the returned fork is settled under the route already answered" >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" diff >/dev/null 2>&1
    markers_cover_path "$dir"
    if ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1; then
        ok "an answered fork path of ./a.txt satisfies the writer guard for a.txt"
    else
        bad "an answered fork path of ./a.txt satisfies the writer guard for a.txt"
    fi

    dir="$base/unchanged"
    setup_repo "$dir"
    ledger "$dir" init --owned-target a.txt:task:task_finish >/dev/null 2>&1
    ledger "$dir" diff >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/report.md"
    printf '\n# Report\n\nRun closed.\n' >> "$dir/.agent_spinner/report.md"
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 0 ]; then
        ok "an unchanged stamped path needs no routing"
    else
        bad "an unchanged stamped path needs no routing (rc=$rc)"
    fi

    dir="$base/unstamped"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" diff >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    if grep -q 'condition 10' "$dir/.agent_spinner/close.out"; then
        bad "an unstamped changed path needs no routing"
    else
        ok "an unstamped changed path needs no routing"
    fi
}

scenario_checklist_lint() {
    dir="$1"
    setup_repo "$dir"
    cat > "$dir/spec.md" <<'MD'
# Spec

## Other

- An ignored item.

## Accept

- The first item lands.
- The second item lands.
MD
    ledger "$dir" init --unit check:c >/dev/null 2>&1
    if ledger "$dir" brief check:c --checker --body "1. The first item lands.
2. The second item lands." --acceptance "spec.md#Accept" >/dev/null 2>&1; then
        ok "a checklist covering every acceptance item verbatim renders"
    else
        bad "a checklist covering every acceptance item verbatim renders"
    fi
    if grep -q '"acceptance"' "$dir/.agent_spinner/roster.tsv"; then
        ok "the row records the acceptance source's version"
    else
        bad "the row records the acceptance source's version"
    fi
    if ledger "$dir" brief check:c --checker --body "1. The first item lands.
2. Something else entirely." --acceptance "spec.md#Accept" > "$dir/miss.txt" 2>&1; then
        bad "a brief missing one acceptance item is refused"
    else
        if grep -q 'The second item lands' "$dir/miss.txt"; then
            ok "a brief missing one acceptance item is refused with that item named"
        else
            bad "a brief missing one acceptance item is refused with that item named"
        fi
    fi
    if ledger "$dir" brief check:c --checker --body "1. The first item lands." --acceptance "spec.md#Accept" >/dev/null 2>&1; then
        bad "a brief with fewer lines than acceptance items is refused"
    else
        ok "a brief with fewer lines than acceptance items is refused"
    fi
    if ledger "$dir" brief check:c --checker --body "1. The first item lands.
2. The second item lands." --acceptance spec.md >/dev/null 2>&1; then
        bad "an unscoped source reads every list item"
    else
        ok "an unscoped source reads every list item"
    fi
}

scenario_packets() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"forks":[{"issue":"Keep the page or retire it?","options":[{"id":"o1","text":"Keep the page","cost":"one more edit"},{"id":"o2","text":"Retire the page","cost":"a dead link"}],"passages":[{"text":"alpha","anchor":"a.txt:1"},{"text":"beta","anchor":"a.txt:2"}],"preferred":"o2"}],"objections":[{"text":"the link graph still points at the page","fork":"0","option":"o2"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    if grep -q '"type": "objection"' "$dir/.agent_spinner/ledger.jsonl" && grep -q '"option": "o2"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "an objections entry imports as an objection record"
    else
        bad "an objections entry imports as an objection record"
    fi
    ledger "$dir" dispose --id 'produce:a:forks:0' --disposition surfaced --packet pkt-1 --recommend "Option o2" --why "it removes the drift" >/dev/null 2>&1
    ledger "$dir" show --packet pkt-1 > "$dir/packet.txt" 2>&1
    if grep -q 'Decision packet: pkt-1' "$dir/packet.txt"; then ok "show --packet names the packet id"; else bad "show --packet names the packet id"; fi
    if grep -q 'Issue: Keep the page or retire it?' "$dir/packet.txt"; then ok "the packet carries the issue in one sentence"; else bad "the packet carries the issue in one sentence"; fi
    if grep -q 'anchor: a.txt:1' "$dir/packet.txt" && grep -q 'anchor: a.txt:2' "$dir/packet.txt"; then
        ok "both passages render with their anchors"
    else
        bad "both passages render with their anchors"
    fi
    if "$PY" - "$dir/packet.txt" "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

packet_path, ledger_path = sys.argv[1:3]
records = [json.loads(line) for line in open(ledger_path) if line.strip()]
fork = [rec for rec in records if rec.get("type") == "fork"][0]
expected = [passage["text"] for passage in fork.get("passages") or []]
quoted = []
for line in open(packet_path).read().splitlines():
    if line.startswith('- "') and line.endswith('"'):
        quoted.append(line[3:-1])
sys.exit(0 if quoted == expected and expected else 1)
PY
    then
        ok "both passages render byte-identical to the fork record"
    else
        bad "both passages render byte-identical to the fork record"
    fi
    if grep -q 'id: o1' "$dir/packet.txt" && grep -q 'id: o2' "$dir/packet.txt" && grep -q 'Cost: a dead link' "$dir/packet.txt"; then
        ok "each option renders with its stable id and its cost"
    else
        bad "each option renders with its stable id and its cost"
    fi
    if grep -q 'Option o2: the link graph still points at the page' "$dir/packet.txt"; then
        ok "the objection renders under the second option"
    else
        bad "the objection renders under the second option"
    fi
    if grep -q "preferred end state (produce:a:forks:0)" "$dir/packet.txt" && grep -qF '"o2"' "$dir/packet.txt"; then
        ok "the helper's preferred end state is present"
    else
        bad "the helper's preferred end state is present"
    fi
    if grep -q 'Recommendation: Option o2' "$dir/packet.txt" && grep -q 'Reason: it removes the drift' "$dir/packet.txt"; then
        ok "the recommendation and reason close the packet"
    else
        bad "the recommendation and reason close the packet"
    fi
    if ledger "$dir" show --packet no-such-packet >/dev/null 2>&1; then
        bad "show --packet refuses an id with no surfaced fork"
    else
        ok "show --packet refuses an id with no surfaced fork"
    fi
    ledger "$dir" status > "$dir/status.txt" 2>&1
    if grep -q 'pkt-1' "$dir/status.txt"; then ok "status lists the open packet ids"; else bad "status lists the open packet ids"; fi
    ledger "$dir" close > "$dir/close.txt" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'produce:a:objections:0' "$dir/close.txt"; then
        ok "an undisposed objection keeps close at exit 3"
    else
        bad "an undisposed objection keeps close at exit 3 (rc=$rc)"
    fi
    ledger "$dir" dispose --id 'produce:a:objections:0' --disposition applied >/dev/null 2>&1
    ledger "$dir" close > "$dir/close2.txt" 2>&1
    if grep -q 'produce:a:objections:0' "$dir/close2.txt"; then
        bad "a disposed objection leaves condition 2"
    else
        ok "a disposed objection leaves condition 2"
    fi

    dir="$dir/bad-option"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"forks":[{"issue":"Keep or retire?","options":[{"id":"o1","text":"Keep","cost":"one edit"},{"id":"o2","text":"Retire","cost":"a link"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"o1"}],"objections":[{"text":"a bad reference","fork":"0","option":"o9"}]}'
    ledger "$dir" accept produce:a > "$dir/accept.txt" 2>&1
    rc=$?
    if [ "$rc" -ne 0 ] && grep -q 'o9' "$dir/accept.txt"; then
        ok "an objection naming an unknown option is refused with that option named"
    else
        bad "an objection naming an unknown option is refused with that option named (rc=$rc)"
    fi
}

stage_finding_packet_run() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"findings":[{"claim":"the page link is stale","severity":"major","quote":"alpha","anchor":"a.txt:1"}],"forks":[{"issue":"Keep the page or retire it?","options":[{"id":"keep","text":"Keep it","cost":"one edit"},{"id":"retire","text":"Retire it","cost":"a dead link"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"keep"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
}

scenario_surfaced_finding_packet() {
    base="$1"

    dir="$base/with-fork"
    stage_finding_packet_run "$dir"
    ledger "$dir" dispose --id 'produce:a:forks:0' --disposition surfaced --packet pkt-f >/dev/null 2>&1
    ledger "$dir" dispose --id 'produce:a:findings:0' --disposition surfaced --packet pkt-f >/dev/null 2>&1
    ledger "$dir" show --packet pkt-f > "$dir/packet.txt" 2>&1
    if "$PY" - "$dir/packet.txt" <<'PY'
import sys

lines = open(sys.argv[1]).read().splitlines()
try:
    start = lines.index("Objections recorded:") + 1
except ValueError:
    sys.exit(1)
end = len(lines)
for index in range(start, len(lines)):
    if lines[index].startswith("Recommendation:"):
        end = index
        break
section = lines[start:end]
sys.exit(0 if "- the page link is stale" in section else 1)
PY
    then
        ok "a surfaced finding's claim renders under Objections recorded:"
    else
        bad "a surfaced finding's claim renders under Objections recorded:"
    fi

    dir="$base/finding-only"
    stage_finding_packet_run "$dir"
    ledger "$dir" dispose --id 'produce:a:findings:0' --disposition surfaced --packet pkt-only >/dev/null 2>&1
    if ledger "$dir" show --packet pkt-only > "$dir/packet-only.txt" 2>&1; then
        bad "show --packet refuses a packet with only a surfaced finding"
    else
        if grep -Fq 'no fork is surfaced under packet pkt-only' "$dir/packet-only.txt"; then
            ok "show --packet refuses a packet with only a surfaced finding and names it"
        else
            bad "show --packet refuses a packet with only a surfaced finding and names it"
        fi
    fi
}

scenario_return_channel_admission() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit check:c --unit-path produce:a=a.txt --unit-path check:c=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" brief check:c --body "Check produce:a." --target a.txt --kind reader --relay produce:a >/dev/null 2>&1
    ledger "$dir" dispatch check:c >/dev/null 2>&1
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/returns/check:c.md"}}}
{"kind": "call", "at": "2026-01-01T00:00:01+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/returns/check:c.start"}}}
{"kind": "call", "at": "2026-01-01T00:00:02+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/returns/produce:a.md"}}}
{"kind": "call", "at": "2026-01-01T00:00:03+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/briefs/check:c.txt"}}}
LOG
    if ledger "$dir" accept check:c --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1 && "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
expected = {
    ".agent_spinner/returns/check:c.md",
    ".agent_spinner/returns/check:c.start",
    ".agent_spinner/returns/produce:a.md",
    ".agent_spinner/briefs/check:c.txt",
}
ok = not audit["outside_reads"] and expected <= set(audit["full_reads"])
sys.exit(0 if ok else 1)
PY
    then
        ok "an audit of the .agent_spinner return and start-marker paths records no outside read"
    else
        bad "an audit of the .agent_spinner return and start-marker paths records no outside read"
    fi
}

scenario_snapshot_only_admission() {
    dir="$1/reader"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --unit-path check:r=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt and b.txt." --target a.txt --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r b.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{}'
    ledger "$dir" accept check:r >/dev/null 2>&1
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": "a.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:01+00:00", "call": {"tool": "reader", "args": {"target": "b.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:02+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/snapshots/inputs/check:r/a.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:03+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/snapshots/inputs/check:r/b.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:04+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/briefs/check:r.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:05+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/returns/check:r.start"}}}
{"kind": "call", "at": "2026-01-01T00:00:06+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/returns/check:r.md"}}}
LOG
    ledger "$dir" accept check:r --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
outside = set(audit["outside_reads"])
sys.exit(0 if outside == {"a.txt", "b.txt"} else 1)
PY
    then
        ok "a log reading live brief-named files records them as outside reads while copies and own records stay admitted"
    else
        bad "a log reading live brief-named files records them as outside reads while copies and own records stay admitted"
    fi

    dir="$1/relayed"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit check:c --unit-path produce:a=a.txt --unit-path check:c=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" brief check:c --body "Check produce:a." --target a.txt --kind reader --relay produce:a >/dev/null 2>&1
    ledger "$dir" dispatch check:c >/dev/null 2>&1
    token=$(token_of "$dir" check:c)
    emit_return "$dir" check:c "$token" '{}'
    ledger "$dir" accept check:c >/dev/null 2>&1
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/returns/produce:a.md"}}}
LOG
    ledger "$dir" accept check:c --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
sys.exit(0 if audit["outside_reads"] == [] else 1)
PY
    then
        ok "a log reading a relayed return at its run-directory path records no outside read"
    else
        bad "a log reading a relayed return at its run-directory path records no outside read"
    fi

    dir="$1/baseline"
    setup_repo "$dir"
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" init --unit produce:w --unit-path produce:w=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:w --body "Write a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:w >/dev/null 2>&1
    token=$(token_of "$dir" produce:w)
    emit_return "$dir" produce:w "$token" '{}'
    ledger "$dir" accept produce:w >/dev/null 2>&1
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/baseline/inputs/produce:w/a.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:01+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/baseline/copies/a.txt"}}}
LOG
    ledger "$dir" accept produce:w --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
sys.exit(0 if audit["outside_reads"] == [] else 1)
PY
    then
        ok "a writer-row log reading both recorded baseline copy forms records no outside read"
    else
        bad "a writer-row log reading both recorded baseline copy forms records no outside read"
    fi

    dir="$1/diffs"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --bound 60 >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" diff >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/diffs/a.txt.diff"}}}
LOG
    ledger "$dir" accept produce:a --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
outside = set(audit["outside_reads"])
ok = outside == set() and ".agent_spinner/diffs/a.txt.diff" in audit["full_reads"]
sys.exit(0 if ok else 1)
PY
    then
        ok "a log reading the run's per-file diff records no outside read"
    else
        bad "a log reading the run's per-file diff records no outside read"
    fi
}

write_format_a() {
    cat > "$1" <<'JSON'
{
  "match": {"kind": "call"},
  "calls": "call",
  "name": "tool",
  "args": "args",
  "kinds": {"read": ["reader"], "write": ["writer"], "shell": ["runner"], "spawn": ["spawner"]},
  "path_args": ["target"],
  "partial_args": ["partial"],
  "command_args": ["cmd"],
  "time": "at"
}
JSON
}

write_format_b() {
    cat > "$1" <<'JSON'
{
  "match": {"role": "assistant"},
  "calls": "message.content[]",
  "name": "name",
  "args": "input",
  "kinds": {"read": ["open_file"], "write": ["save_file"], "shell": ["run_cmd"], "spawn": ["fork_task"]},
  "path_args": ["path"],
  "partial_args": ["limit"],
  "command_args": ["command"],
  "time": "ts"
}
JSON
}

# write_shipped_claude_format <out> — copy the Claude Code description the
# delegation reference ships, so the own-session test reads the same format
# the orchestrator would pass as --log-format.
write_shipped_claude_format() {
    "$PY" - "$REPO_ROOT/plugins/ai_dev/skills/harness_portability/references/delegation-surfaces.md" "$1" <<'PY'
import json
import re
import sys

ref, out = sys.argv[1:3]
text = open(ref).read()
section = re.search(r"^## Claude Code\n(.*?)(?=^## )", text, re.M | re.S).group(1)
entry = re.search(r"\*\*Helper log format\.\*\*(.*?)(?=^- |\Z)", section, re.M | re.S).group(1)
block = re.search(r"```json\n(.*?)\n[ \t]*```", entry, re.S).group(1)
open(out, "w").write(json.dumps(json.loads(block)))
PY
}

audit_repo() {
    dir="$1"
    setup_repo "$dir"
    printf 'alpha\nbeta\n' > "$dir/a.txt"
    printf 'gamma\n' > "$dir/b.txt"
    printf 'delta\n' > "$dir/c.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "audit files"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt and b.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
}

scenario_audit() {
    dir="$1"
    audit_repo "$dir"
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log-a.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": "a.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:01+00:00", "call": {"tool": "reader", "args": {"target": "b.txt", "partial": true}}}
{"kind": "call", "at": "2026-01-01T00:00:02+00:00", "call": {"tool": "reader", "args": {"target": "c.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:03+00:00", "call": {"tool": "writer", "args": {"target": "d.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:04+00:00", "call": {"tool": "runner", "args": {"cmd": "printf hi"}}}
LOG
    ledger "$dir" accept produce:a --log "$dir/log-a.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
sys.exit(0 if "a.txt" in audit["full_reads"] and "b.txt" not in audit["full_reads"] else 1)
PY
    then
        ok "format A records a full read as tool evidence"
    else
        bad "format A records a full read as tool evidence"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
sys.exit(0 if "b.txt" in audit["partial_reads"] else 1)
PY
    then
        ok "format A leaves a ranged read out of tool evidence"
    else
        bad "format A leaves a ranged read out of tool evidence"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
sys.exit(0 if "c.txt" in audit["outside_reads"] else 1)
PY
    then
        ok "format A records a read outside the admitted inputs"
    else
        bad "format A records a read outside the admitted inputs"
    fi
    if grep -q '"ledger_calls": \[\]' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "a shell command that invokes no ledger records no containment incident"
    else
        bad "a shell command that invokes no ledger records no containment incident"
    fi

    dir="$dir/format-b"
    audit_repo "$dir"
    write_format_b "$dir/fmt-b.json"
    cat > "$dir/log-b.jsonl" <<'LOG'
{"role": "assistant", "ts": "2026-01-01T00:00:00+00:00", "message": {"content": [{"name": "open_file", "input": {"path": "a.txt"}}, {"name": "open_file", "input": {"path": "b.txt", "limit": 3}}, {"name": "save_file", "input": {"path": "d.txt"}}]}}
LOG
    ledger "$dir" accept produce:a --log "$dir/log-b.jsonl" --log-format "$dir/fmt-b.json" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
ok = "a.txt" in audit["full_reads"] and "b.txt" in audit["partial_reads"] and "b.txt" not in audit["full_reads"]
sys.exit(0 if ok else 1)
PY
    then
        ok "format B reads several calls in one record and splits full from ranged reads"
    else
        bad "format B reads several calls in one record and splits full from ranged reads"
    fi

    dir="$dir/bad-format"
    audit_repo "$dir"
    printf 'not json\n' > "$dir/bad.json"
    if ledger "$dir" accept produce:a --log "$dir/log-a.jsonl" --log-format "$dir/bad.json" >/dev/null 2>&1; then
        bad "a malformed description is refused"
    else
        ok "a malformed description is refused"
    fi
    write_format_a "$dir/fmt-a.json"
    if ledger "$dir" accept produce:a --log "$dir/no-such-log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1; then
        bad "an unreadable log is refused"
    else
        ok "an unreadable log is refused"
    fi
    cat > "$dir/no-match.jsonl" <<'LOG'
{"kind": "other", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": "a.txt"}}}
LOG
    if ledger "$dir" accept produce:a --log "$dir/no-match.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1; then
        bad "a description that matches no call is refused"
    else
        ok "a description that matches no call is refused"
    fi

    dir="$dir/unchanged"
    audit_repo "$dir"
    write_format_a "$dir/fmt-a.json"
    cp "$dir/.agent_spinner/returns/produce:a.md" "$dir/before.md"
    before_state=$(awk -F'\t' '$1=="produce:a" {print $7}' "$dir/.agent_spinner/roster.tsv")
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": "a.txt"}}}
LOG
    ledger "$dir" accept produce:a --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    after_state=$(awk -F'\t' '$1=="produce:a" {print $7}' "$dir/.agent_spinner/roster.tsv")
    if [ "$before_state" = "accepted" ] && [ "$after_state" = "accepted" ]; then
        ok "an audit on an accepted row leaves its state unchanged"
    else
        bad "an audit on an accepted row leaves its state unchanged"
    fi
    if cmp -s "$dir/before.md" "$dir/.agent_spinner/returns/produce:a.md"; then
        ok "an audit leaves returns/<label>.md byte-identical"
    else
        bad "an audit leaves returns/<label>.md byte-identical"
    fi

    dir="$dir/incident"
    audit_repo "$dir"
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "runner", "args": {"cmd": "python3 run_ledger.py status"}}}
{"kind": "call", "at": "2026-01-01T00:00:01+00:00", "call": {"tool": "spawner", "args": {}}}
LOG
    ledger "$dir" accept produce:a --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if [ "$(grep -c '"type": "incident"' "$dir/.agent_spinner/ledger.jsonl")" -eq 2 ]; then
        ok "a ledger invocation and a spawn call each record an incident"
    else
        bad "a ledger invocation and a spawn call each record an incident"
    fi
    ledger "$dir" close > "$dir/close.txt" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 2' "$dir/close.txt"; then
        ok "an audit incident keeps close refusing"
    else
        bad "an audit incident keeps close refusing (rc=$rc)"
    fi
    ledger "$dir" dispose --id 'produce:a:audit-incidents:0' --disposition applied >/dev/null 2>&1
    ledger "$dir" dispose --id 'produce:a:audit-incidents:1' --disposition refuted >/dev/null 2>&1
    ledger "$dir" close > "$dir/close-disposed.txt" 2>&1
    if grep -q 'condition 2: record produce:a:audit-incidents' "$dir/close-disposed.txt"; then
        bad "disposing both audit incidents clears them from close"
    else
        ok "disposing both audit incidents clears them from close"
    fi

    dir="$dir/blind"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    printf 'the withheld hypothesis\n' | ledger "$dir" brief produce:a --body "Read a.txt." --withheld >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/inside.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/briefs/produce:a.txt"}}}
LOG
    ledger "$dir" accept produce:a --log "$dir/inside.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if grep -q '"blind": "blind by log"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "a blind row whose log stays inside its admitted inputs is blind by log"
    else
        bad "a blind row whose log stays inside its admitted inputs is blind by log"
    fi
    cat > "$dir/outside.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": "c.txt"}}}
LOG
    ledger "$dir" accept produce:a --log "$dir/outside.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if grep -q '"blind": "blind by prompt"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "a blind row that read an outside path stays blind by prompt"
    else
        bad "a blind row that read an outside path stays blind by prompt"
    fi

    dir="$dir/no-audit"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    printf 'the withheld hypothesis\n' | ledger "$dir" brief produce:a --body "Read a.txt." --withheld >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" status > "$dir/status.txt" 2>&1
    if grep -q 'produce:a blind by prompt' "$dir/status.txt"; then
        ok "a blind row with no audit stays blind by prompt"
    else
        bad "a blind row with no audit stays blind by prompt"
    fi

    dir="$dir/inline-floor-blind"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    printf 'the withheld hypothesis\n' | ledger "$dir" brief produce:a --body "Read a.txt." --withheld >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    write_format_a "$dir/fmt-a.json"
    "$PY" - "$dir/.agent_spinner/roster.tsv" "$dir/log.jsonl" <<'PY'
import json
import sys

roster, log = sys.argv[1:3]
returned = ""
for line in open(roster, newline=""):
    parts = line.rstrip("\n").split("\t")
    if parts and parts[0] == "produce:a":
        returned = parts[18]
record = {
    "kind": "call",
    "at": returned,
    "call": {"tool": "reader", "args": {"target": "a.txt"}},
}
open(log, "w").write(json.dumps(record) + "\n")
PY
    ledger "$dir" accept produce:a --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" --own-session >/dev/null 2>&1
    ledger "$dir" status > "$dir/status.txt" 2>&1
    if grep -q 'produce:a blind by prompt' "$dir/status.txt" && ! grep -q '"blind": "blind by log"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "a blind row audited with --own-session at the inline floor stays blind by prompt"
    else
        bad "a blind row audited with --own-session at the inline floor stays blind by prompt"
    fi
    if grep -q '"full_reads": \["a.txt"\]' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "an inline-floor blind row's audit still records its tool evidence"
    else
        bad "an inline-floor blind row's audit still records its tool evidence"
    fi

    dir="$dir/brief-names"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt and b.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" snapshot produce:a a.txt b.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/snapshots/inputs/produce:a/a.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:01+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/snapshots/inputs/produce:a/b.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:02+00:00", "call": {"tool": "reader", "args": {"target": "a.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:03+00:00", "call": {"tool": "reader", "args": {"target": "b.txt"}}}
LOG
    ledger "$dir" accept produce:a --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
outside = set(audit["outside_reads"])
copies = {
    ".agent_spinner/snapshots/inputs/produce:a/a.txt",
    ".agent_spinner/snapshots/inputs/produce:a/b.txt",
}
ok = {"a.txt", "b.txt"} <= outside and not (outside & copies)
sys.exit(0 if ok else 1)
PY
    then
        ok "a helper reading live brief-named paths records them as outside reads while snapshot copies stay admitted"
    else
        bad "a helper reading live brief-named paths records them as outside reads while snapshot copies stay admitted"
    fi

    dir="$dir/admitted"
    setup_repo "$dir"
    printf 'all:\n\t@echo hi\n' > "$dir/Makefile"
    cat > "$dir/spec.md" <<'MD'
# Spec

## Accept

- The item lands.
MD
    git -C "$dir" add -A
    git -C "$dir" commit -qm "admitted inputs"
    ledger "$dir" init --unit check:c --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:c --checker --body "1. The item lands. Makefile." --acceptance spec.md >/dev/null 2>&1
    ledger "$dir" snapshot check:c Makefile >/dev/null 2>&1
    ledger "$dir" dispatch check:c >/dev/null 2>&1
    token=$(token_of "$dir" check:c)
    emit_return "$dir" check:c "$token" '{}'
    ledger "$dir" accept check:c >/dev/null 2>&1
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/snapshots/inputs/check:c/Makefile"}}}
{"kind": "call", "at": "2026-01-01T00:00:01+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/snapshots/inputs/check:c/spec.md"}}}
LOG
    ledger "$dir" accept check:c --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit"][-1]
expected = {
    ".agent_spinner/snapshots/inputs/check:c/Makefile",
    ".agent_spinner/snapshots/inputs/check:c/spec.md",
}
sys.exit(0 if audit["outside_reads"] == [] and set(audit["full_reads"]) == expected else 1)
PY
    then
        ok "the recorded acceptance source and an extensionless brief path are admitted inputs"
    else
        bad "the recorded acceptance source and an extensionless brief path are admitted inputs"
    fi

    dir="$dir/own-session"
    setup_repo "$dir"
    printf 'delta\n' > "$dir/c.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "inline-floor input"
    ledger "$dir" init --unit produce:a --unit produce:b --unit produce:c --unit-path produce:a=a.txt --unit-path produce:b=b.txt --unit-path produce:c=c.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:b --body "Read b.txt." --target b.txt >/dev/null 2>&1
    ledger "$dir" brief produce:c --body "Read c.txt." --target c.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    ledger "$dir" dispatch produce:b >/dev/null 2>&1
    token_a=$(token_of "$dir" produce:a)
    token_b=$(token_of "$dir" produce:b)
    token_c=$(token_of "$dir" produce:c)
    emit_return "$dir" produce:a "$token_a" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    emit_return "$dir" produce:b "$token_b" '{"examined":[{"path":"b.txt","how":"full","receipt":"gamma"}]}'
    emit_return "$dir" produce:c "$token_c" '{"examined":[{"path":"c.txt","how":"full","receipt":"delta"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" accept produce:b >/dev/null 2>&1
    ledger "$dir" accept produce:c >/dev/null 2>&1
    "$PY" - "$dir/.agent_spinner/roster.tsv" "$dir/.agent_spinner/briefs/produce:c.txt" <<'PY'
import calendar
import os
import sys

path, brief = sys.argv[1:3]
rows = []
for line in open(path, newline=""):
    parts = line.rstrip("\n").split("\t")
    if parts and parts[0] == "produce:a":
        parts[16] = "2026-01-01T00:00:00+00:00"
        parts[17] = ""
        parts[18] = "2026-01-01T00:10:00+00:00"
    elif parts and parts[0] == "produce:b":
        parts[16] = "2026-01-01T00:20:00+00:00"
        parts[17] = ""
        parts[18] = "2026-01-01T00:30:00+00:00"
    elif parts and parts[0] == "produce:c":
        # An inline-floor row: it never dispatched and wrote no start marker,
        # so its lower bound is its brief file's modification time.
        parts[16] = ""
        parts[17] = ""
        parts[18] = "2026-01-01T00:40:00+00:00"
    rows.append("\t".join(parts))
open(path, "w").write("\n".join(rows) + "\n")
os.utime(brief, (calendar.timegm((2026, 1, 1, 0, 35, 0, 0, 0, 0)),) * 2)
PY
    write_shipped_claude_format "$dir/claude.json"
    cat > "$dir/session.jsonl" <<'LOG'
{"isSidechain": true, "timestamp": "2026-01-01T00:05:00+00:00", "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": "a.txt"}}, {"type": "tool_use", "name": "Bash", "input": {"command": "python3 run_ledger.py status"}}, {"type": "tool_use", "name": "Read", "input": {"file_path": "c.txt"}}]}}
{"isSidechain": true, "timestamp": "2026-01-01T00:25:00+00:00", "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": "b.txt"}}]}}
{"isSidechain": true, "timestamp": "2026-01-01T00:36:00+00:00", "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": "c.txt"}}]}}
LOG
    ledger "$dir" accept produce:a --log "$dir/session.jsonl" --log-format "$dir/claude.json" --own-session >/dev/null 2>&1
    ledger "$dir" accept produce:b --log "$dir/session.jsonl" --log-format "$dir/claude.json" --own-session >/dev/null 2>&1
    ledger "$dir" accept produce:c --log "$dir/session.jsonl" --log-format "$dir/claude.json" --own-session >/dev/null 2>&1
    if grep -q '"own_session": true' "$dir/.agent_spinner/ledger.jsonl" && ! grep -q '"type": "incident"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "an own-session audit records no containment incident"
    else
        bad "an own-session audit records no containment incident"
    fi
    if grep -q '"outside_reads": \[\]' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "an own-session audit records no outside read"
    else
        bad "an own-session audit records no outside read"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audits = {}
for rec in records:
    if rec.get("type") == "audit":
        audits[rec["label"]] = rec
a = audits.get("produce:a", {}).get("full_reads", [])
b = audits.get("produce:b", {}).get("full_reads", [])
c = audits.get("produce:c", {}).get("full_reads", [])
ok = "a.txt" in a and "b.txt" not in a and b == ["b.txt"] and c == ["c.txt"]
sys.exit(0 if ok else 1)
PY
    then
        ok "two dispatched rows and one inline-floor row count only the reads inside their own window"
    else
        bad "two dispatched rows and one inline-floor row count only the reads inside their own window"
    fi
}

scenario_repeat_audit_incidents() {
    dir="$1"
    audit_repo "$dir"
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log-one.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "runner", "args": {"cmd": "python3 run_ledger.py status"}}}
LOG
    cat > "$dir/log-two.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:01+00:00", "call": {"tool": "runner", "args": {"cmd": "python3 run_ledger.py show produce:a"}}}
LOG
    ledger "$dir" accept produce:a --log "$dir/log-one.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    ledger "$dir" accept produce:a --log "$dir/log-two.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
ids = [
    rec.get("id")
    for rec in records
    if rec.get("type") == "incident" and rec.get("label") == "produce:a"
]
expected = ["produce:a:audit-incidents:0", "produce:a:audit-incidents:1"]
sys.exit(0 if ids == expected else 1)
PY
    then
        ok "a second audit of one row continues the incident ids instead of reusing them"
    else
        bad "a second audit of one row continues the incident ids instead of reusing them"
    fi
    ledger "$dir" dispose --id 'produce:a:audit-incidents:0' --disposition applied >/dev/null 2>&1
    ledger "$dir" close > "$dir/close.txt" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 2: record produce:a:audit-incidents:1' "$dir/close.txt" && ! grep -q 'condition 2: record produce:a:audit-incidents:0' "$dir/close.txt"; then
        ok "disposing the first repeat-audit incident leaves the second named by close"
    else
        bad "disposing the first repeat-audit incident leaves the second named by close (rc=$rc)"
    fi
}

scenario_own_session_windows() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:s --unit produce:m --unit-path produce:s=a.txt --unit-path produce:m=b.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:s --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:m --body "Read b.txt." --target b.txt >/dev/null 2>&1
    token_s=$(token_of "$dir" produce:s)
    token_m=$(token_of "$dir" produce:m)
    emit_return "$dir" produce:s "$token_s" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    emit_return "$dir" produce:m "$token_m" '{"examined":[{"path":"b.txt","how":"full","receipt":"gamma"}]}'
    touch "$dir/.agent_spinner/returns/produce:s.start"
    ledger "$dir" accept produce:s >/dev/null 2>&1
    ledger "$dir" accept produce:m >/dev/null 2>&1
    "$PY" - "$dir/.agent_spinner/roster.tsv" "$dir/.agent_spinner/briefs/produce:m.txt" <<'PY'
import calendar
import os
import sys

path, brief = sys.argv[1:3]
rows = []
for line in open(path, newline=""):
    parts = line.rstrip("\n").split("\t")
    if parts and parts[0] == "produce:s":
        # No dispatch, but a start marker: the window starts at the marker.
        parts[16] = ""
        parts[17] = "2026-01-01T00:10:00+00:00"
        parts[18] = "2026-01-01T00:20:00+00:00"
    elif parts and parts[0] == "produce:m":
        # Neither dispatch nor start marker: the window starts at the brief's
        # modification time.
        parts[16] = ""
        parts[17] = ""
        parts[18] = "2026-01-01T00:40:00+00:00"
    rows.append("\t".join(parts))
open(path, "w").write("\n".join(rows) + "\n")
os.utime(brief, (calendar.timegm((2026, 1, 1, 0, 30, 0, 0, 0, 0)),) * 2)
PY
    write_shipped_claude_format "$dir/claude.json"
    cat > "$dir/session.jsonl" <<'LOG'
{"isSidechain": true, "timestamp": "2026-01-01T00:05:00+00:00", "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": "before-s.txt"}}]}}
{"isSidechain": true, "timestamp": "2026-01-01T00:15:00+00:00", "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": "inside-s.txt"}}]}}
{"isSidechain": true, "timestamp": "2026-01-01T00:25:00+00:00", "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": "before-m.txt"}}]}}
{"isSidechain": true, "timestamp": "2026-01-01T00:35:00+00:00", "message": {"content": [{"type": "tool_use", "name": "Read", "input": {"file_path": "inside-m.txt"}}]}}
LOG
    ledger "$dir" accept produce:s --log "$dir/session.jsonl" --log-format "$dir/claude.json" --own-session >/dev/null 2>&1
    ledger "$dir" accept produce:m --log "$dir/session.jsonl" --log-format "$dir/claude.json" --own-session >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audits = {}
for rec in records:
    if rec.get("type") == "audit":
        audits[rec["label"]] = rec
s = audits.get("produce:s", {}).get("full_reads", [])
m = audits.get("produce:m", {}).get("full_reads", [])
sys.exit(0 if s == ["inside-s.txt"] and m == ["inside-m.txt"] else 1)
PY
    then
        ok "an own-session window falls back to the start marker, then the brief's mtime"
    else
        bad "an own-session window falls back to the start marker, then the brief's mtime"
    fi
}

scenario_fork_passages() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"forks":[{"issue":"Keep the page or retire it?","options":[{"id":"keep","text":"Keep it","cost":"one edit"},{"id":"retire","text":"Retire it","cost":"a dead link"}],"preferred":"keep"}]}'
    out=$(ledger "$dir" accept produce:a 2>&1)
    if printf '%s\n' "$out" | grep -Fq 'fork carries no anchored passage'; then
        ok "a fork with no anchored passage is refused with the missing passage named"
    else
        bad "a fork with no anchored passage is refused with the missing passage named"
    fi
    state=$(awk -F'\t' '$1=="produce:a"{print $7}' "$dir/.agent_spinner/roster.tsv")
    check "the passage-less fork leaves the row a violation" test "$state" = violation
    emit_return "$dir" produce:a "$token" '{"forks":[{"issue":"Keep the page or retire it?","options":[{"id":"keep","text":"Keep it","cost":"one edit"},{"id":"retire","text":"Retire it","cost":"a dead link"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"keep"}]}'
    if ledger "$dir" accept produce:a >/dev/null 2>&1; then
        ok "the same fork with an anchored passage is accepted"
    else
        bad "the same fork with an anchored passage is accepted"
    fi

    legacy="$dir/legacy"
    setup_repo "$legacy"
    ledger "$legacy" init --unit produce:a >/dev/null 2>&1
    "$PY" - "$legacy/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

path = sys.argv[1]
record = {
    "type": "fork",
    "id": "produce:a:forks:0",
    "row": "produce:a",
    "label": "produce:a",
    "list": "forks",
    "issue": "Keep the page or retire it?",
    "options": [
        {"id": "keep", "text": "Keep it", "cost": "one edit"},
        {"id": "retire", "text": "Retire it", "cost": "a dead link"},
    ],
    "preferred": "keep",
}
with open(path, "a") as fh:
    fh.write(json.dumps(record) + "\n")
PY
    ledger "$legacy" dispose --id 'produce:a:forks:0' --disposition surfaced --packet pkt-legacy >/dev/null 2>&1
    if ledger "$legacy" show --packet pkt-legacy > "$legacy/packet.txt" 2>&1; then
        bad "show --packet refuses a legacy fork with no anchored passage"
    else
        if grep -Fq 'no anchored passage' "$legacy/packet.txt"; then
            ok "show --packet names the missing passage on a legacy fork"
        else
            bad "show --packet names the missing passage on a legacy fork"
        fi
    fi
}

scenario_objection_close() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit check:b --unit-path produce:a=a.txt --unit-path check:b=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt --depth 2 >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}],"forks":[{"issue":"Keep or retire the page?","options":[{"id":"o1","text":"Keep","cost":"one edit"},{"id":"o2","text":"Retire","cost":"a link"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"o2"}],"objections":[{"text":"the link graph still points here","fork":"0","option":"o2"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" brief check:b --body "B" --target a.txt --relay produce:a --depth 2 --obligation a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:b >/dev/null 2>&1
    token=$(token_of "$dir" check:b)
    emit_return "$dir" check:b "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"gamma"}]}'
    ledger "$dir" accept check:b >/dev/null 2>&1
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    ledger "$dir" brief check:a.txt --body "C" --target a.txt --depth 2 --obligation a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a.txt >/dev/null 2>&1
    token=$(token_of "$dir" check:a.txt)
    emit_return "$dir" check:a.txt "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"gamma"}]}'
    ledger "$dir" accept check:a.txt >/dev/null 2>&1
    ledger "$dir" dispose --id 'produce:a:forks:0' --disposition surfaced --packet pkt-c >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/report.md"
    printf '\n# Report\n\nRun closed.\n' >> "$dir/.agent_spinner/report.md"
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 6' "$dir/.agent_spinner/close.out" && grep -q 'produce:a:forks:0' "$dir/.agent_spinner/close.out" && grep -q 'produce:a:objections:0' "$dir/.agent_spinner/close.out"; then
        ok "an unanswered surfaced fork and an undisposed objection keep close at exit 3"
    else
        bad "an unanswered surfaced fork and an undisposed objection keep close at exit 3 (rc=$rc)"
    fi
    ledger "$dir" dispose --id 'produce:a:objections:0' --disposition applied >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 6' "$dir/.agent_spinner/close.out" && grep -q 'produce:a:forks:0' "$dir/.agent_spinner/close.out"; then
        ok "disposing the objection leaves the unanswered surfaced fork holding close at exit 3"
    else
        bad "disposing the objection leaves the unanswered surfaced fork holding close at exit 3 (rc=$rc)"
    fi
    ledger "$dir" dispose --gate pkt-c --answered "keep" >/dev/null 2>&1
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "close reaches exit 0 once the fork is answered and the objection is disposed"
    else
        bad "close reaches exit 0 once the fork is answered and the objection is disposed"
    fi
}

stage_surfaced_fork_run() {
    dir="$1"
    packet="$2"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"forks":[{"issue":"Keep the page or retire it?","options":[{"id":"keep","text":"Keep it","cost":"one edit"},{"id":"retire","text":"Retire it","cost":"a dead link"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"keep"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" dispose --id 'produce:a:forks:0' --disposition surfaced --packet "$packet" >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/report.md"
    printf '\n# Report\n' >> "$dir/.agent_spinner/report.md"
}

scenario_surfaced_fork_close() {
    base="$1"

    dir="$base/unanswered"
    stage_surfaced_fork_run "$dir" pkt-s
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 6' "$dir/.agent_spinner/close.out" && grep -q 'produce:a:forks:0' "$dir/.agent_spinner/close.out"; then
        ok "condition 6 refuses an unanswered surfaced fork with exit 3"
    else
        bad "condition 6 refuses an unanswered surfaced fork with exit 3 (rc=$rc)"
    fi
    ledger "$dir" stop >/dev/null 2>&1
    ledger "$dir" close --stopped > "$dir/.agent_spinner/stopped.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 6' "$dir/.agent_spinner/stopped.out" && grep -q 'produce:a:forks:0' "$dir/.agent_spinner/stopped.out"; then
        ok "close --stopped still refuses the unanswered surfaced fork and lists it"
    else
        bad "close --stopped still refuses the unanswered surfaced fork and lists it (rc=$rc)"
    fi
    ledger "$dir" dispose --gate 'produce:a:forks:0' --answered "keep" >/dev/null 2>&1
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "an answer record naming the fork's gate id lets plain close pass"
    else
        bad "an answer record naming the fork's gate id lets plain close pass"
    fi

    dir="$base/packet-answer"
    stage_surfaced_fork_run "$dir" pkt-p
    ledger "$dir" dispose --gate pkt-p --answered "keep" >/dev/null 2>&1
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "an answer record naming the packet id lets plain close pass"
    else
        bad "an answer record naming the packet id lets plain close pass"
    fi

    dir="$base/surfaced-applied"
    stage_surfaced_fork_run "$dir" pkt-a
    ledger "$dir" dispose --id 'produce:a:forks:0' --disposition applied >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 6' "$dir/.agent_spinner/close.out" && grep -q 'produce:a:forks:0' "$dir/.agent_spinner/close.out"; then
        ok "a later applied disposition leaves the surfaced fork unanswered and close at exit 3"
    else
        bad "a later applied disposition leaves the surfaced fork unanswered and close at exit 3 (rc=$rc)"
    fi

    dir="$base/own-authority"
    stage_surfaced_fork_run "$dir" pkt-o
    ledger "$dir" dispose --fork 'produce:a:forks:0' --own-decision "chose keep" >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 6' "$dir/.agent_spinner/close.out" && grep -q 'produce:a:forks:0' "$dir/.agent_spinner/close.out"; then
        ok "an own-authority call cannot settle a fork the run surfaced"
    else
        bad "an own-authority call cannot settle a fork the run surfaced (rc=$rc)"
    fi
}

scenario_open_fork() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" dispose --open-fork F --issue "Widen to the remaining sixty pages?" --question "Widen past the scouted list to the remaining sixty pages?" --option widen="Widen to all sixty" --cost widen="forty more passes against the stated guideline" --option hold="Hold at the scouted list" --cost hold="a page the read missed stays unchecked" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json, sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
forks = [r for r in records if r.get("type") == "fork" and r.get("id") == "F"]
gates = [r for r in records if r.get("type") == "user_gate" and r.get("id") == "F"]
ok = (
    len(forks) == 1
    and forks[0].get("issue") == "Widen to the remaining sixty pages?"
    and [o.get("id") for o in forks[0].get("options") or []] == ["widen", "hold"]
    and forks[0].get("passages") == [{"text": "Widen to the remaining sixty pages?", "anchor": "the request"}]
    and len(gates) == 1
    and gates[0].get("state") == "open"
)
sys.exit(0 if ok else 1)
PY
    then
        ok "dispose --open-fork writes the fork record and an open gate under the same id"
    else
        bad "dispose --open-fork writes the fork record and an open gate under the same id"
    fi
    if ledger "$dir" dispose --open-fork F --issue "Again?" --question "Again?" >/dev/null 2>&1; then
        bad "dispose --open-fork refuses an id the ledger already holds"
    else
        ok "dispose --open-fork refuses an id the ledger already holds"
    fi
    ledger "$dir" dispose --id F --disposition surfaced --packet pkt-f --recommend "Widen to all sixty" --why "the request asks for an assurance over every occurrence" >/dev/null 2>&1
    ledger "$dir" status > "$dir/status.txt" 2>&1
    if grep -q 'surfaced forks with no answer record:' "$dir/status.txt" && grep -Fq '  F Widen to the remaining sixty pages?' "$dir/status.txt"; then
        ok "status lists a surfaced fork that carries no answer record"
    else
        bad "status lists a surfaced fork that carries no answer record"
    fi
    ledger "$dir" show --packet pkt-f > "$dir/packet.txt" 2>&1
    if grep -q 'Decision packet: pkt-f' "$dir/packet.txt" && grep -q 'Issue: Widen to the remaining sixty pages?' "$dir/packet.txt" && grep -q 'Widen to all sixty' "$dir/packet.txt" && grep -q '"Widen to the remaining sixty pages?"' "$dir/packet.txt" && grep -q 'anchor: the request' "$dir/packet.txt"; then
        ok "show --packet renders a fork opened through --open-fork once surfaced"
    else
        bad "show --packet renders a fork opened through --open-fork once surfaced"
    fi
    if grep -q 'Cost: forty more passes against the stated guideline' "$dir/packet.txt" && grep -q 'Cost: a page the read missed stays unchecked' "$dir/packet.txt"; then
        ok "show --packet carries each option's cost from the --open-fork call"
    else
        bad "show --packet carries each option's cost from the --open-fork call"
    fi
    if grep -q "Helper's preferred end state" "$dir/packet.txt"; then
        bad "an orchestrator-raised packet renders no helper's preferred end state line"
    else
        ok "an orchestrator-raised packet renders no helper's preferred end state line"
    fi
    ledger "$dir" dispose --gate pkt-f --answered widen >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    if grep -q 'condition 6: user gate F' "$dir/.agent_spinner/close.out"; then
        bad "a packet-id answer clears the user gate --open-fork opened"
    else
        ok "a packet-id answer clears the user gate --open-fork opened"
    fi
    ledger "$dir" dispose --open-fork G --issue "Which scope should the sweep take?" --question "Which scope?" --passage "alpha" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json, sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
forks = [r for r in records if r.get("type") == "fork" and r.get("id") == "G"]
ok = (
    len(forks) == 1
    and forks[0].get("passages") == [{"text": "alpha", "anchor": "the request"}]
)
sys.exit(0 if ok else 1)
PY
    then
        ok "dispose --open-fork records each --passage with the request as its anchor"
    else
        bad "dispose --open-fork records each --passage with the request as its anchor"
    fi

    dir="$dir/path"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --owned-target a.txt:task:task_finish >/dev/null 2>&1
    ledger "$dir" dispose --open-fork P --issue "Route a.txt or hold it?" --question "Route a.txt?" --path a.txt >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json, sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
forks = [r for r in records if r.get("type") == "fork" and r.get("id") == "P"]
ok = len(forks) == 1 and forks[0].get("path") == "a.txt"
sys.exit(0 if ok else 1)
PY
    then
        ok "dispose --open-fork --path records the fork's path"
    else
        bad "dispose --open-fork --path records the fork's path"
    fi
    ledger "$dir" dispose --id P --disposition surfaced >/dev/null 2>&1
    ledger "$dir" dispose --gate P --answered "route it" >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" diff >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    if grep -q 'condition 10' "$dir/.agent_spinner/close.out"; then
        bad "an answered fork opened with --path clears condition 10 without --routed"
    else
        ok "an answered fork opened with --path clears condition 10 without --routed"
    fi
}

scenario_failed_source() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    printf 'prose only, no sentinel\n' > "$dir/.agent_spinner/returns/produce:a.md"
    ledger "$dir" accept produce:a >/dev/null 2>&1
    printf 'still no sentinel\n' > "$dir/.agent_spinner/returns/produce:a.md"
    ledger "$dir" accept produce:a >/dev/null 2>&1
    state=$(awk -F'\t' '$1=="produce:a"{print $7}' "$dir/.agent_spinner/roster.tsv")
    source=$(awk -F'\t' '$1=="produce:a"{print $20}' "$dir/.agent_spinner/roster.tsv")
    check "a twice-rejected row ends failed" test "$state" = failed
    check "a failed row records its last return's source" test "$source" = file
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/report.md"
    printf '\n# Report\n' >> "$dir/.agent_spinner/report.md"
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "close exits 0 once the failed row carries its source"
    else
        bad "close exits 0 once the failed row carries its source"
    fi
}

scenario_dispose_rows() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b --unit produce:c >/dev/null 2>&1
    ledger "$dir" dispose --narrowing "stop after two writers" --rows produce:a,produce:b >/dev/null 2>&1
    state_a=$(awk -F'\t' '$1=="produce:a"{print $7}' "$dir/.agent_spinner/roster.tsv")
    state_b=$(awk -F'\t' '$1=="produce:b"{print $7}' "$dir/.agent_spinner/roster.tsv")
    check "dispose --rows drops the first named row" test "$state_a" = dropped
    check "dispose --rows drops the second named row" test "$state_b" = dropped
    check "the ledger carries one dropped record per named row" \
        bash -c "[ \"\$(grep -c '\"type\": \"dropped\"' '$dir/.agent_spinner/ledger.jsonl')\" -eq 2 ]"
    check "each dropped record names its row with the narrowing as its reason" \
        bash -c "grep -q '\"label\": \"produce:a\".*\"reason\": \"stop after two writers\"' '$dir/.agent_spinner/ledger.jsonl' && grep -q '\"label\": \"produce:b\".*\"reason\": \"stop after two writers\"' '$dir/.agent_spinner/ledger.jsonl'"
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    if grep -q 'condition 1: row produce:a' "$dir/.agent_spinner/close.out"; then
        bad "close lists no condition 1 entry for the first dropped row"
    else
        ok "close lists no condition 1 entry for the first dropped row"
    fi
    if grep -q 'condition 1: row produce:b' "$dir/.agent_spinner/close.out"; then
        bad "close lists no condition 1 entry for the second dropped row"
    else
        ok "close lists no condition 1 entry for the second dropped row"
    fi
    if grep -q 'condition 1: row produce:c' "$dir/.agent_spinner/close.out"; then
        ok "close still lists the pending row the narrowing left"
    else
        bad "close still lists the pending row the narrowing left"
    fi

    cp "$dir/.agent_spinner/roster.tsv" "$dir/roster.before"
    if ledger "$dir" dispose --narrowing "second narrowing" --rows produce:c,produce:a >/dev/null 2>&1; then
        bad "dispose --rows refuses a label that is not pending"
    else
        ok "dispose --rows refuses a label that is not pending"
    fi
    if cmp -s "$dir/roster.before" "$dir/.agent_spinner/roster.tsv"; then
        ok "a refused dispose --rows leaves every row unchanged"
    else
        bad "a refused dispose --rows leaves every row unchanged"
    fi
    check "a refused dispose --rows appends no dropped record" \
        bash -c "[ \"\$(grep -c '\"type\": \"dropped\"' '$dir/.agent_spinner/ledger.jsonl')\" -eq 2 ]"
}

scenario_unreturned_redispatch() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --bound 1 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a --helper-id H1 >/dev/null 2>&1
    # The wait stops at the row's bound and marks it unreturned; the accept then
    # finds no return text and exits non-zero, leaving the roster marking saved.
    ledger "$dir" accept produce:a --wait >/dev/null 2>&1
    state=$(awk -F'\t' '$1=="produce:a"{print $7}' "$dir/.agent_spinner/roster.tsv")
    check "accept --wait marks a row past its bound unreturned" test "$state" = unreturned
    if ledger "$dir" dispatch produce:a >/dev/null 2>&1; then
        ok "an unreturned row is re-dispatched once"
    else
        bad "an unreturned row is re-dispatched once"
    fi
    state=$(awk -F'\t' '$1=="produce:a"{print $7}' "$dir/.agent_spinner/roster.tsv")
    attempts=$(awk -F'\t' '$1=="produce:a"{print $8}' "$dir/.agent_spinner/roster.tsv")
    check "the re-dispatch moves the row back to dispatched" test "$state" = dispatched
    check "the re-dispatch counts as the second attempt" test "$attempts" = 2
    if ledger "$dir" dispatch produce:a >/dev/null 2>&1; then
        bad "a third dispatch of the row is refused"
    else
        ok "a third dispatch of the row is refused"
    fi
}

scenario_unattached_dispatch() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:attached --unit check:unattached --bound 0 >/dev/null 2>&1
    ledger "$dir" brief produce:attached --body "A" >/dev/null 2>&1
    ledger "$dir" brief check:unattached --body "U" >/dev/null 2>&1
    ledger "$dir" dispatch produce:attached --helper-id abc >/dev/null 2>&1
    ledger "$dir" dispatch check:unattached >/dev/null 2>&1
    ledger "$dir" status > "$dir/status.txt" 2>&1
    if grep -Fq "unattached dispatched rows: 1" "$dir/status.txt"; then
        ok "status reports the unattached dispatched row count separately"
    else
        bad "status reports the unattached dispatched row count separately"
    fi
    if grep -Eq '^dispatched rows: 1$' "$dir/status.txt"; then
        ok "status counts only the attached row as a dispatched running row"
    else
        bad "status counts only the attached row as a dispatched running row"
    fi
    unattached_line=$(grep 'check:unattached state=' "$dir/status.txt" || true)
    if printf '%s\n' "$unattached_line" | grep -Eq 'state=dispatched deadline=\S+ unattached$'; then
        ok "status marks the unattached row's open-row line with the token unattached"
    else
        bad "status marks the unattached row's open-row line with the token unattached"
    fi
    attached_line=$(grep 'produce:attached state=' "$dir/status.txt" || true)
    if printf '%s\n' "$attached_line" | grep -Eq 'state=dispatched deadline=' \
        && ! printf '%s\n' "$attached_line" | grep -Fq "unattached"; then
        ok "status leaves the attached row in state=dispatched deadline= form without unattached"
    else
        bad "status leaves the attached row in state=dispatched deadline= form without unattached"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
status = [rec for rec in records if rec.get("type") == "status"]
if not status:
    raise SystemExit("no status record")
last = status[-1]
sys.exit(0 if last.get("dispatched") == 1 and last.get("unattached") == 1 else 1)
PY
    then
        ok "the status record counts the attached running row and the unattached count beside it"
    else
        bad "the status record counts the attached running row and the unattached count beside it"
    fi
    out=$(ledger "$dir" accept check:unattached --wait 2>&1)
    rc=$?
    state=$(awk -F'\t' '$1=="check:unattached"{print $7}' "$dir/.agent_spinner/roster.tsv")
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "is unattached" \
        && [ "$state" = "dispatched" ]; then
        ok "accept --wait exits non-zero naming an unattached row and leaves it dispatched"
    else
        bad "accept --wait exits non-zero naming an unattached row and leaves it dispatched (rc=$rc state=$state)"
    fi
    ledger "$dir" accept produce:attached --wait >/dev/null 2>&1
    state=$(awk -F'\t' '$1=="produce:attached"{print $7}' "$dir/.agent_spinner/roster.tsv")
    check "an attached row past its bound still becomes unreturned" test "$state" = unreturned
    state=$(awk -F'\t' '$1=="check:unattached"{print $7}' "$dir/.agent_spinner/roster.tsv")
    check "the unattached row stays dispatched and never becomes unreturned" test "$state" = dispatched
}

scenario_delivery_running() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit check:inline --unit check:batch --bound 0 >/dev/null 2>&1
    ledger "$dir" brief check:inline --body "I" >/dev/null 2>&1
    ledger "$dir" brief check:batch --body "B" >/dev/null 2>&1
    ledger "$dir" dispatch check:inline --delivery inline >/dev/null 2>&1
    ledger "$dir" dispatch check:batch --delivery batch >/dev/null 2>&1
    ledger "$dir" status > "$dir/status.txt" 2>&1
    if grep -Fq "unattached dispatched rows: 0" "$dir/status.txt" \
        && grep -Fq "dispatched rows: 2" "$dir/status.txt"; then
        ok "status counts inline and batch rows as dispatched running rows, not unattached"
    else
        bad "status counts inline and batch rows as dispatched running rows, not unattached"
    fi
    for label in check:inline check:batch; do
        line=$(grep "$label state=" "$dir/status.txt" || true)
        if printf '%s\n' "$line" | grep -Eq 'state=dispatched deadline=' \
            && ! printf '%s\n' "$line" | grep -Fq "unattached"; then
            ok "status leaves the $label open-row line in running form without unattached"
        else
            bad "status leaves the $label open-row line in running form without unattached"
        fi
    done
    for label in check:inline check:batch; do
        ledger "$dir" accept "$label" --wait >/dev/null 2>&1
        state=$(awk -F'\t' -v l="$label" '$1==l{print $7}' "$dir/.agent_spinner/roster.tsv")
        check "accept --wait marks the past-bound $label row unreturned" test "$state" = unreturned
    done
}

scenario_stopped_row_lists() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b --unit produce:c --unit produce:d >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    "$PY" - "$dir/.agent_spinner/roster.tsv" <<'PY'
import sys

path = sys.argv[1]
states = {"produce:c": "unknown", "produce:d": "violation"}
rows = []
for line in open(path):
    parts = line.rstrip("\n").split("\t")
    if parts[0] in states:
        parts[6] = states[parts[0]]
    rows.append("\t".join(parts))
open(path, "w").write("\n".join(rows) + "\n")
PY
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    if "$PY" - "$dir/.agent_spinner/close.out" <<'PY'
import sys

lines = [line.rstrip("\n") for line in open(sys.argv[1])]
headings = ("modified", "untouched", "unknown", "not dispatched", "violation")
groups = {}
heading = None
for line in lines:
    name = line[:-1] if line.endswith(":") else None
    if name in headings:
        heading = name
        groups.setdefault(name, [])
        continue
    if heading and line.startswith("  ") and line.strip():
        groups[heading].append(line.strip())
errors = []
wanted = [
    ("unknown", "produce:a state=dispatched"),
    ("unknown", "produce:c state=unknown"),
    ("not dispatched", "produce:b state=pending"),
    ("violation", "produce:d state=violation"),
]
for name, entry in wanted:
    if entry not in groups.get(name, []):
        errors.append("%s missing from %s:" % (entry, name))
seen = []
for name in ("unknown", "not dispatched", "violation"):
    seen.extend(entry.split()[0] for entry in groups.get(name, []))
if sorted(seen) != ["produce:a", "produce:b", "produce:c", "produce:d"]:
    errors.append("row lists cover %s" % sorted(seen))
for error in errors:
    sys.stderr.write(error + "\n")
raise SystemExit(1 if errors else 0)
PY
    then
        ok "close --stopped routes each unsettled row to its own list"
    else
        bad "close --stopped routes each unsettled row to its own list"
    fi
}

scenario_stopped_settlement() {
    base="$1"

    dir="$base/run1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b --unit produce:c >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    "$PY" - "$dir/.agent_spinner/roster.tsv" <<'PY'
import sys

path = sys.argv[1]
rows = []
for line in open(path):
    parts = line.rstrip("\n").split("\t")
    if parts[0] == "produce:c":
        parts[6] = "unknown"
    rows.append("\t".join(parts))
open(path, "w").write("\n".join(rows) + "\n")
PY
    if ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1; then
        ok "close --stopped exits 0 when settlement leaves only terminal rows"
    else
        bad "close --stopped exits 0 when settlement leaves only terminal rows"
    fi
    if "$PY" - "$dir" <<'PY'
import json
import os
import sys

run = sys.argv[1]
roster = {}
for line in open(os.path.join(run, ".agent_spinner", "roster.tsv")):
    parts = line.rstrip("\n").split("\t")
    roster[parts[0]] = parts[6]
want = {"produce:a": "unreturned", "produce:b": "dropped", "produce:c": "unreturned"}
for label, state in want.items():
    if roster.get(label) != state:
        raise SystemExit("row %s is %s" % (label, roster.get(label)))
records = [
    json.loads(line)
    for line in open(os.path.join(run, ".agent_spinner", "ledger.jsonl"))
    if line.strip()
]
stopped = [r for r in records if r.get("type") == "stopped" and r.get("label")]
expected = {
    "produce:a": ("dispatched", "in-flight at stop"),
    "produce:b": ("pending", "never dispatched"),
    "produce:c": ("unknown", "in-flight at stop"),
}
for label, (state, reason) in expected.items():
    mine = [r for r in stopped if r.get("label") == label]
    if len(mine) != 1:
        raise SystemExit("stopped record count for %s is %d" % (label, len(mine)))
    if mine[0].get("from") != state or mine[0].get("reason") != reason:
        raise SystemExit("bad stopped record for %s" % label)
    if mine[0].get("outcome") != want[label]:
        raise SystemExit("bad outcome for %s" % label)
PY
    then
        ok "settled rows end terminal with one stopped record each"
    else
        bad "settled rows end terminal with one stopped record each"
    fi

    before=$(wc -l < "$dir/.agent_spinner/ledger.jsonl" | tr -d ' ')
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close2.out" 2>&1
    after=$(wc -l < "$dir/.agent_spinner/ledger.jsonl" | tr -d ' ')
    if [ "$before" -eq "$after" ]; then
        ok "a second close --stopped appends no record"
    else
        bad "a second close --stopped appends no record"
    fi
    sed -n '/TALLY-BEGIN/,/TALLY-END/p' "$dir/.agent_spinner/close.out" > "$dir/.agent_spinner/tally1.txt"
    sed -n '/TALLY-BEGIN/,/TALLY-END/p' "$dir/.agent_spinner/close2.out" > "$dir/.agent_spinner/tally2.txt"
    if cmp -s "$dir/.agent_spinner/tally1.txt" "$dir/.agent_spinner/tally2.txt"; then
        ok "a second close --stopped prints the same tally block"
    else
        bad "a second close --stopped prints the same tally block"
    fi

    vdir="$base/violation"
    setup_repo "$vdir"
    ledger "$vdir" init --unit produce:a --unit produce:d >/dev/null 2>&1
    ledger "$vdir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$vdir" dispatch produce:a >/dev/null 2>&1
    "$PY" - "$vdir/.agent_spinner/roster.tsv" <<'PY'
import sys

path = sys.argv[1]
rows = []
for line in open(path):
    parts = line.rstrip("\n").split("\t")
    if parts[0] == "produce:d":
        parts[6] = "violation"
    rows.append("\t".join(parts))
open(path, "w").write("\n".join(rows) + "\n")
PY
    ledger "$vdir" close --stopped > "$vdir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 1' "$vdir/.agent_spinner/close.out" && grep -q 'produce:d' "$vdir/.agent_spinner/close.out"; then
        ok "a violation row still refuses close --stopped with condition 1"
    else
        bad "a violation row still refuses close --stopped with condition 1 (rc=$rc)"
    fi
    if "$PY" - "$vdir" <<'PY'
import json
import os
import sys

run = sys.argv[1]
roster = {}
for line in open(os.path.join(run, ".agent_spinner", "roster.tsv")):
    parts = line.rstrip("\n").split("\t")
    roster[parts[0]] = parts[6]
if roster.get("produce:a") != "unreturned" or roster.get("produce:d") != "violation":
    raise SystemExit("states %s" % roster)
records = [
    json.loads(line)
    for line in open(os.path.join(run, ".agent_spinner", "ledger.jsonl"))
    if line.strip()
]
if any(r.get("type") == "stopped" and r.get("label") == "produce:d" for r in records):
    raise SystemExit("violation row carries a stopped record")
report = open(os.path.join(run, ".agent_spinner", "report.md")).read()
if report.count("TALLY-BEGIN") != 1:
    raise SystemExit("report carries %d tally regions" % report.count("TALLY-BEGIN"))
PY
    then
        ok "a refused settlement still settles the other rows and rewrites one tally region"
    else
        bad "a refused settlement still settles the other rows and rewrites one tally region"
    fi

    tdir="$base/terminal"
    setup_repo "$tdir"
    ledger "$tdir" init --unit produce:a --unit produce:b --unit produce:c >/dev/null 2>&1
    "$PY" - "$tdir/.agent_spinner/roster.tsv" <<'PY'
import sys

path = sys.argv[1]
states = {"produce:a": "accepted", "produce:b": "failed", "produce:c": "inability"}
rows = []
for line in open(path):
    parts = line.rstrip("\n").split("\t")
    if parts[0] in states:
        parts[6] = states[parts[0]]
        parts[19] = "file"
    rows.append("\t".join(parts))
open(path, "w").write("\n".join(rows) + "\n")
PY
    if ledger "$tdir" close --stopped > "$tdir/.agent_spinner/close.out" 2>&1; then
        ok "close --stopped exits 0 with only accepted, failed, and inability rows"
    else
        bad "close --stopped exits 0 with only accepted, failed, and inability rows"
    fi
    if "$PY" - "$tdir" <<'PY'
import json
import os
import sys

run = sys.argv[1]
roster = {}
for line in open(os.path.join(run, ".agent_spinner", "roster.tsv")):
    parts = line.rstrip("\n").split("\t")
    roster[parts[0]] = parts[6]
want = {"produce:a": "accepted", "produce:b": "failed", "produce:c": "inability"}
if roster != want:
    raise SystemExit("terminal states changed: %s" % roster)
ledger_path = os.path.join(run, ".agent_spinner", "ledger.jsonl")
records = []
if os.path.exists(ledger_path):
    records = [
        json.loads(line)
        for line in open(ledger_path)
        if line.strip()
    ]
if any(r.get("type") == "stopped" and r.get("label") in want for r in records):
    raise SystemExit("terminal row carries a stopped record")
PY
    then
        ok "terminal rows keep their state and gain no stopped record"
    else
        bad "terminal rows keep their state and gain no stopped record"
    fi

    mdir="$base/metadata"
    setup_repo "$mdir"
    ledger "$mdir" init --unit produce:a >/dev/null 2>&1
    ledger "$mdir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$mdir" dispatch produce:a >/dev/null 2>&1
    printf 'residue\n' > "$mdir/residue.log"
    printf '2026-02-02\n' >> "$mdir/NOTES.md"
    git -C "$mdir" add -A
    git -C "$mdir" commit -qm "move head before the stop"
    ledger "$mdir" close --stopped > "$mdir/.agent_spinner/close.out" 2>&1
    if "$PY" - "$mdir" <<'PY'
import json
import os
import sys

data = json.load(open(os.path.join(sys.argv[1], ".agent_spinner", "run.json")))
paths = [c.get("path") for c in data.get("changes", [])]
for wanted in ("<HEAD>", "<ignored-residue>"):
    if wanted not in paths:
        raise SystemExit("%s absent from %s" % (wanted, paths))
PY
    then
        ok "the settled change list keeps the angle-bracket metadata entries"
    else
        bad "the settled change list keeps the angle-bracket metadata entries"
    fi
}

scenario_stopped_unrowed_change() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    printf 'alpha\nbeta\nchanged\n' > "$dir/a.txt"
    printf 'gamma\nchanged\n' > "$dir/b.txt"
    ledger "$dir" diff >/dev/null 2>&1
    ledger "$dir" stop >/dev/null 2>&1
    if ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1; then
        ok "close --stopped exits 0 with a recorded unrowed change"
    else
        bad "close --stopped exits 0 with a recorded unrowed change"
    fi
    if "$PY" - "$dir" <<'PY'
import json
import os
import sys

root = sys.argv[1]
run = json.load(open(os.path.join(root, ".agent_spinner", "run.json")))
paths = [change.get("path") for change in run.get("changes", [])]
if "b.txt" not in paths:
    raise SystemExit("b.txt is not in changes: %r" % paths)
records = [
    json.loads(line)
    for line in open(os.path.join(root, ".agent_spinner", "ledger.jsonl"))
    if line.strip()
]
disposed = [
    rec
    for rec in records
    if rec.get("type") == "stopped"
    and rec.get("path") == "b.txt"
    and not rec.get("label")
]
if not disposed:
    raise SystemExit("b.txt has no label-less stopped record")
PY
    then
        ok "the unrowed change stays recorded and disposed"
    else
        bad "the unrowed change stays recorded and disposed"
    fi
}

scenario_stopped_report_tally() {
    base="$1"

    dir="$base/sentinel"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    printf '# Report\n\nTALLY-BEGIN\nrows 99\nTALLY-END\n\nAfter.\n' > "$dir/.agent_spinner/report.md"
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    regions=$(grep -c '^TALLY-BEGIN$' "$dir/.agent_spinner/report.md")
    if [ "$regions" -eq 1 ] && ! grep -q 'rows 99' "$dir/.agent_spinner/report.md" && grep -q 'After\.' "$dir/.agent_spinner/report.md"; then
        ok "a sentinel tally region is replaced once and the report text survives"
    else
        bad "a sentinel tally region is replaced once and the report text survives"
    fi
    sed -n '/TALLY-BEGIN/,/TALLY-END/p' "$dir/.agent_spinner/report.md" > "$dir/.agent_spinner/from-report.txt"
    sed -n '/TALLY-BEGIN/,/TALLY-END/p' "$dir/.agent_spinner/close.out" > "$dir/.agent_spinner/from-close.txt"
    if cmp -s "$dir/.agent_spinner/from-report.txt" "$dir/.agent_spinner/from-close.txt"; then
        ok "the written tally region equals the printed block"
    else
        bad "the written tally region equals the printed block"
    fi

    dir="$base/no-region"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    printf '# Report\n\nBody kept.\n' > "$dir/.agent_spinner/report.md"
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    regions=$(grep -c '^TALLY-BEGIN$' "$dir/.agent_spinner/report.md")
    if [ "$regions" -eq 1 ] && grep -q 'Body kept\.' "$dir/.agent_spinner/report.md"; then
        ok "a report with no tally region gains exactly one and keeps its text"
    else
        bad "a report with no tally region gains exactly one and keeps its text"
    fi

    dir="$base/missing"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    rm -f "$dir/.agent_spinner/report.md"
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    regions=$(grep -c '^TALLY-BEGIN$' "$dir/.agent_spinner/report.md")
    if [ "$regions" -eq 1 ]; then
        ok "a missing report.md is created carrying one tally region"
    else
        bad "a missing report.md is created carrying one tally region"
    fi

    dir="$base/unterminated"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    printf '# Report\n\nTALLY-BEGIN\nrows 99\n\nAfter unterminated.\n' > "$dir/.agent_spinner/report.md"
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    regions=$(grep -c '^TALLY-BEGIN$' "$dir/.agent_spinner/report.md")
    if [ "$regions" -eq 1 ] && grep -q 'After unterminated\.' "$dir/.agent_spinner/report.md"; then
        ok "an unterminated tally region is replaced once and the tail text survives"
    else
        bad "an unterminated tally region is replaced once and the tail text survives"
    fi
    if awk '
        /^TALLY-END$/ { end = NR }
        /After unterminated\./ { tail = NR }
        END { exit (end && tail && tail > end) ? 0 : 1 }
    ' "$dir/.agent_spinner/report.md"; then
        ok "the unterminated region's tail text sits below the rewritten block"
    else
        bad "the unterminated region's tail text sits below the rewritten block"
    fi
}

scenario_stopped_landed_write() {
    base="$1"

    dir="$base/dropped-check"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 0 ] && grep -q 'a.txt' "$dir/.agent_spinner/close.out"; then
        ok "a stopped run with a row-attributed write closes with exit 0"
    else
        bad "a stopped run with a row-attributed write closes with exit 0 (rc=$rc)"
    fi
    if "$PY" - "$dir" <<'PY'
import json
import os
import sys

run = sys.argv[1]
data = json.load(open(os.path.join(run, ".agent_spinner", "run.json")))
if not any(c.get("path") == "a.txt" for c in data.get("changes", [])):
    raise SystemExit("a.txt absent from changes")
records = [
    json.loads(line)
    for line in open(os.path.join(run, ".agent_spinner", "ledger.jsonl"))
    if line.strip()
]
mine = [
    r
    for r in records
    if r.get("type") == "stopped" and r.get("path") == "a.txt" and not r.get("label")
]
if len(mine) != 1 or mine[0].get("dropped_check") != ["check:a.txt"]:
    raise SystemExit("stopped path record %s" % mine)
PY
    then
        ok "the settlement records the path with its dropped check"
    else
        bad "the settlement records the path with its dropped check"
    fi
    if grep -q 'condition 3\|condition 5' "$dir/.agent_spinner/close.out"; then
        bad "the settled write reports no condition 3 or 5"
    else
        ok "the settled write reports no condition 3 or 5"
    fi

    adir="$base/accepted-check"
    setup_repo "$adir"
    ledger "$adir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$adir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$adir" dispatch produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$adir/a.txt"
    ledger "$adir" diff --add-checks >/dev/null 2>&1
    "$PY" - "$adir/.agent_spinner/roster.tsv" <<'PY'
import sys

path = sys.argv[1]
rows = []
for line in open(path):
    parts = line.rstrip("\n").split("\t")
    if parts[0] == "check:a.txt":
        parts[6] = "accepted"
        parts[19] = "file"
    rows.append("\t".join(parts))
open(path, "w").write("\n".join(rows) + "\n")
PY
    ledger "$adir" close --stopped > "$adir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 0 ]; then
        ok "an accepted check covers its path under close --stopped"
    else
        bad "an accepted check covers its path under close --stopped (rc=$rc)"
    fi
    if "$PY" - "$adir" <<'PY'
import json
import os
import sys

run = sys.argv[1]
records = [
    json.loads(line)
    for line in open(os.path.join(run, ".agent_spinner", "ledger.jsonl"))
    if line.strip()
]
if any(
    r.get("type") == "stopped" and r.get("path") == "a.txt" and not r.get("label")
    for r in records
):
    raise SystemExit("accepted path carries a stopped record")
PY
    then
        ok "an accepted path gains no stopped path record"
    else
        bad "an accepted path gains no stopped path record"
    fi
}

scenario_tally_coverage() {
    dir="$1"
    setup_repo "$dir"
    printf 'delta\n' > "$dir/c.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "coverage inputs"
    ledger "$dir" init --unit produce:a --unit produce:b --unit produce:c --unit-path produce:a=a.txt --unit-path produce:b=b.txt --unit-path produce:c=c.txt --bound 60 --wave 3 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:b --body "Read b.txt." --target b.txt >/dev/null 2>&1
    ledger "$dir" brief produce:c --body "Read c.txt." --target c.txt >/dev/null 2>&1
    for label in produce:a produce:b produce:c; do
        ledger "$dir" dispatch "$label" >/dev/null 2>&1
    done
    token_a=$(token_of "$dir" produce:a)
    token_b=$(token_of "$dir" produce:b)
    token_c=$(token_of "$dir" produce:c)
    emit_return "$dir" produce:a "$token_a" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    emit_return "$dir" produce:b "$token_b" '{"examined":[{"path":"b.txt","how":"searched","receipt":"gamma"}]}'
    emit_return "$dir" produce:c "$token_c" '{"examined":[{"path":"c.txt","how":"unreachable","receipt":"delta"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" accept produce:b >/dev/null 2>&1
    ledger "$dir" accept produce:c >/dev/null 2>&1
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": "a.txt"}}}
LOG
    ledger "$dir" accept produce:a --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    if grep -q 'coverage-full-by-tool 1' "$dir/.agent_spinner/tally.txt" && grep -q 'coverage-receipt-only 0' "$dir/.agent_spinner/tally.txt"; then
        ok "the tally splits tool evidence from receipt-only coverage"
    else
        bad "the tally splits tool evidence from receipt-only coverage"
    fi
    if grep -q 'coverage-searched 1' "$dir/.agent_spinner/tally.txt" && grep -q 'coverage-unexamined 1' "$dir/.agent_spinner/tally.txt"; then
        ok "the tally counts searched and unexamined entries"
    else
        bad "the tally counts searched and unexamined entries"
    fi
}

scenario_classify_narrowing() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit check:a.txt --unit-path produce:a=a.txt --unit-path check:a.txt=a.txt --wave 2 --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Write a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    ledger "$dir" brief check:a.txt --body "Check a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a.txt >/dev/null 2>&1
    if ledger "$dir" accept check:a.txt --stdin --classify 'sampled out; per-file gates cover it' < /dev/null >/dev/null 2>&1; then
        ok "the recipes' sampled-out command exits 0 on empty stdin"
    else
        bad "the recipes' sampled-out command exits 0 on empty stdin"
    fi
    if grep -q '"type": "classification"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "the sampled-out command records the classification"
    else
        bad "the sampled-out command records the classification"
    fi
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/report.md"

    ledger "$dir" close > "$dir/.agent_spinner/close-classified.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 3' "$dir/.agent_spinner/close-classified.out" && grep -q 'a.txt' "$dir/.agent_spinner/close-classified.out"; then
        ok "a classified row with no narrowing leaves close refusing on its path"
    else
        bad "a classified row with no narrowing leaves close refusing on its path (rc=$rc)"
    fi

    ledger "$dir" dispose --narrowing 'check:a.txt is sampled out; per-file gates cover it' >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close-text-only.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 3' "$dir/.agent_spinner/close-text-only.out"; then
        ok "a narrowing whose text names the row but whose drops omit it still refuses"
    else
        bad "a narrowing whose text names the row but whose drops omit it still refuses (rc=$rc)"
    fi

    if ledger "$dir" dispose --narrowing 'sampled out' --drops no:such-row >/dev/null 2>&1; then
        bad "a --drops entry naming no roster row is refused"
    else
        ok "a --drops entry naming no roster row is refused"
    fi

    ledger "$dir" dispose --narrowing 'sampled out; per-file gates cover it' --drops check:a.txt >/dev/null 2>&1
    gate=$(last_narrowing_gate "$dir")
    ledger "$dir" close > "$dir/.agent_spinner/close-gated.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && [ -n "$gate" ] && grep -q "condition 6: user gate $gate has no answered record" "$dir/.agent_spinner/close-gated.out"; then
        ok "a narrowing that drops a classified check opens a user gate and close refuses it"
    else
        bad "a narrowing that drops a classified check opens a user gate and close refuses it (rc=$rc)"
    fi
    ledger "$dir" dispose --gate "$gate" --answered 'approved sampled-out check' >/dev/null 2>&1
    if ledger "$dir" close > "$dir/.agent_spinner/close-narrowed.out" 2>&1; then
        ok "a narrowing that drops the row lets close pass once its gate is answered"
    else
        bad "a narrowing that drops the row lets close pass once its gate is answered"
    fi

    dir2="$dir/tally"
    setup_repo "$dir2"
    ledger "$dir2" init --unit check:a --unit check:b --unit-path check:a=a.txt --unit-path check:b=b.txt --bound 60 >/dev/null 2>&1
    ledger "$dir2" brief check:a --body "Check a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir2" brief check:b --body "Check b.txt." --target b.txt >/dev/null 2>&1
    ledger "$dir2" dispatch check:a >/dev/null 2>&1
    token=$(token_of "$dir2" check:a)
    emit_return "$dir2" check:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir2" accept check:a >/dev/null 2>&1
    ledger "$dir2" dispatch check:b >/dev/null 2>&1
    ledger "$dir2" accept check:b --stdin --classify 'sampled out; per-file gates cover it' < /dev/null >/dev/null 2>&1
    if ledger "$dir2" status 2>&1 | grep -q 'accepted=1 classified=1'; then
        ok "print_tally keeps a classified row out of accepted and prints its count"
    else
        bad "print_tally keeps a classified row out of accepted and prints its count"
    fi
    ledger "$dir2" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir2/tally.txt"
    if grep -q '^accepted 1$' "$dir2/tally.txt" && grep -q '^classified 1$' "$dir2/tally.txt"; then
        ok "the report tally block prints accepted 1 beside classified 1"
    else
        bad "the report tally block prints accepted 1 beside classified 1"
    fi
}

# The tally's checks line counts accepted, unclassified check rows, so a row
# dropped by narrowing, settled by close --stopped, or closed by classify adds
# nothing, and an accepted check row counts.
scenario_tally_check_count() {
    base="$1"

    dir="$base/narrowed-dropped"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    printf 'gamma\ndelta\n' > "$dir/b.txt"
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'both checks dropped' --rows check:a.txt,check:b.txt >/dev/null 2>&1
    gate=$(last_narrowing_gate "$dir")
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close-gated.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && [ -n "$gate" ] && grep -q "condition 6: user gate $gate has no answered record" "$dir/.agent_spinner/close-gated.out"; then
        ok "an unanswered narrowing gate refuses close --stopped before the checks tally"
    else
        bad "an unanswered narrowing gate refuses close --stopped before the checks tally (rc=$rc)"
    fi
    ledger "$dir" dispose --gate "$gate" --answered 'approved dropping both checks' >/dev/null 2>&1
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    if grep -q '^checks 0$' "$dir/.agent_spinner/close.out"; then
        ok "close --stopped prints checks 0 when every check row was dropped by narrowing"
    else
        bad "close --stopped prints checks 0 when every check row was dropped by narrowing"
    fi
    if grep -q '^checks 0$' "$dir/.agent_spinner/report.md"; then
        ok "report.md carries checks 0 when every check row was dropped by narrowing"
    else
        bad "report.md carries checks 0 when every check row was dropped by narrowing"
    fi

    dir="$base/stopped-pending"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    if grep -q '^checks 0$' "$dir/.agent_spinner/close.out"; then
        ok "close --stopped prints checks 0 for a pending check row it settled"
    else
        bad "close --stopped prints checks 0 for a pending check row it settled"
    fi
    if grep -q '^checks 0$' "$dir/.agent_spinner/report.md"; then
        ok "report.md carries checks 0 for a pending check row settled by close --stopped"
    else
        bad "report.md carries checks 0 for a pending check row settled by close --stopped"
    fi

    dir="$base/accepted-and-dropped"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    printf 'gamma\ndelta\n' > "$dir/b.txt"
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    ledger "$dir" brief check:a.txt --body "C" --target a.txt --depth 2 --obligation a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a.txt >/dev/null 2>&1
    token=$(token_of "$dir" check:a.txt)
    emit_return "$dir" check:a.txt "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"delta"}]}'
    ledger "$dir" accept check:a.txt >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'b check dropped' --rows check:b.txt >/dev/null 2>&1
    gate=$(last_narrowing_gate "$dir")
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close-gated.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && [ -n "$gate" ] && grep -q "condition 6: user gate $gate has no answered record" "$dir/.agent_spinner/close-gated.out"; then
        ok "an unanswered narrowing gate refuses close --stopped before the accepted-and-dropped tally"
    else
        bad "an unanswered narrowing gate refuses close --stopped before the accepted-and-dropped tally (rc=$rc)"
    fi
    ledger "$dir" dispose --gate "$gate" --answered 'approved dropping the b check' >/dev/null 2>&1
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    if grep -q '^checks 1$' "$dir/.agent_spinner/close.out"; then
        ok "close --stopped prints checks 1 when one check row was accepted and one dropped"
    else
        bad "close --stopped prints checks 1 when one check row was accepted and one dropped"
    fi
    if grep -q '^checks 1$' "$dir/.agent_spinner/report.md"; then
        ok "report.md carries checks 1 when one check row was accepted and one dropped"
    else
        bad "report.md carries checks 1 when one check row was accepted and one dropped"
    fi

    dir="$base/classified"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    ledger "$dir" brief check:a.txt --body "C" --target a.txt --depth 2 --obligation a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a.txt >/dev/null 2>&1
    ledger "$dir" accept check:a.txt --stdin --classify 'sampled out; per-file gates cover it' < /dev/null >/dev/null 2>&1
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    if grep -q '^checks 0$' "$dir/.agent_spinner/close.out"; then
        ok "close --stopped prints checks 0 for a check row closed by accept --classify"
    else
        bad "close --stopped prints checks 0 for a check row closed by accept --classify"
    fi
    if grep -q '^checks 0$' "$dir/.agent_spinner/report.md"; then
        ok "report.md carries checks 0 for a check row closed by accept --classify"
    else
        bad "report.md carries checks 0 for a check row closed by accept --classify"
    fi
}

scenario_probe_readonly_metadata() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --probe --cheapest cheap --role r1 --role r2 --readonly-route cheap >/dev/null 2>&1
    brief="$dir/.agent_spinner/briefs/probe:cheap.txt"
    if grep -q 'without writing a file' "$brief" && ! grep -q 'returns/probe:cheap.start' "$brief"; then
        ok "the probe brief orders no marker-file write"
    else
        bad "the probe brief orders no marker-file write"
    fi
    if grep -Fq '`brief` key carries this token verbatim' "$brief"; then
        ok "the probe brief names the brief key and its token"
    else
        bad "the probe brief names the brief key and its token"
    fi

    token=$(token_of "$dir" probe:cheap)
    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"}}'
    ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1
    if "$PY" - "$dir" probe:cheap <<'PY'
import json
import os
import sys

root, label = sys.argv[1], sys.argv[2]
store = json.load(open(os.path.join(root, ".agent_spinner", "probe.json")))
entry = store.get(label) or {}
if (entry.get("read_only"), entry.get("read_only_source")) != ("established", "role-metadata"):
    raise SystemExit("got %r" % (entry,))
PY
    then
        ok "a declared read-only route establishes the lever from role metadata"
    else
        bad "a declared read-only route establishes the lever from role metadata"
    fi

    token=$(token_of "$dir" probe:r1)
    emit_return "$dir" probe:r1 "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"}}'
    ledger "$dir" accept --probe probe:r1 >/dev/null 2>&1
    if "$PY" - "$dir" probe:r1 <<'PY'
import json
import os
import sys

root, label = sys.argv[1], sys.argv[2]
store = json.load(open(os.path.join(root, ".agent_spinner", "probe.json")))
entry = store.get(label) or {}
if (entry.get("read_only"), entry.get("read_only_source")) != ("unverified", "none"):
    raise SystemExit("got %r" % (entry,))
PY
    then
        ok "an undeclared route records the lever unverified"
    else
        bad "an undeclared route records the lever unverified"
    fi

    printf 'stray\n' > "$dir/.agent_spinner/returns/stray.md"
    token=$(token_of "$dir" probe:cheap)
    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"}}'
    ledger "$dir" accept --probe probe:cheap >/dev/null 2>&1
    if "$PY" - "$dir" probe:cheap <<'PY'
import json
import os
import sys

root, label = sys.argv[1], sys.argv[2]
store = json.load(open(os.path.join(root, ".agent_spinner", "probe.json")))
entry = store.get(label) or {}
if (entry.get("read_only"), entry.get("read_only_source")) != ("established", "role-metadata"):
    raise SystemExit("got %r" % (entry,))
PY
    then
        ok "a helper file never changes a declared route's lever"
    else
        bad "a helper file never changes a declared route's lever"
    fi

    token=$(token_of "$dir" probe:r2)
    emit_return "$dir" probe:r2 "$token" '{"capabilities":{"delegation_surface":"none","concurrency":"unverified","depth_control":"unverified"}}'
    if ledger "$dir" accept --probe probe:r2 >/dev/null 2>&1; then
        bad "a fixed key's value outside its own set is rejected"
    else
        ok "a fixed key's value outside its own set is rejected"
    fi

    if ledger_has "$dir" 'init --probe only' init --unit produce:a --readonly-route cheap; then
        ok "--readonly-route without --probe names the probe restriction"
    else
        bad "--readonly-route without --probe names the probe restriction"
    fi

    token=$(token_of "$dir" probe:r2)
    emit_return "$dir" probe:r2 "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"}}'
    ledger "$dir" accept --probe probe:r2 >/dev/null 2>&1
    if "$PY" - "$dir" probe:r2 <<'PY'
import json
import os
import sys

root, label = sys.argv[1], sys.argv[2]
store = json.load(open(os.path.join(root, ".agent_spinner", "probe.json")))
entry = store.get(label) or {}
if (entry.get("read_only"), entry.get("read_only_source")) != ("unverified", "none"):
    raise SystemExit("got %r" % (entry,))
PY
    then
        ok "a second undeclared route stays unverified"
    else
        bad "a second undeclared route stays unverified"
    fi
}

scenario_log_format_docs() {
    dir="$1"
    mkdir -p "$dir"
    ref="$REPO_ROOT/plugins/ai_dev/skills/harness_portability/references/delegation-surfaces.md"
    if "$PY" - "$ref" "$LEDGER" <<'PY'
import importlib.util
import json
import re
import sys

sys.dont_write_bytecode = True

ref, ledger = sys.argv[1:3]
spec = importlib.util.spec_from_file_location("run_ledger", ledger)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

text = open(ref).read()
errors = []


def section(name):
    pattern = re.compile(r"^## %s\n(.*?)(?=^## |\Z)" % re.escape(name), re.M | re.S)
    match = pattern.search(text)
    return match.group(1) if match else ""


def delivery(name):
    body = section(name)
    match = re.search(r"^### Delivery and concurrency\n(.*?)(?=^### |\Z)", body, re.M | re.S)
    return match.group(1) if match else ""


for host, log_hint in (("Claude Code", "subagents/agent-"), ("Cursor", "agent-transcripts/")):
    body = section(host)
    subs = re.findall(r"^### ", body, re.M)
    if len(subs) != 5:
        errors.append("%s holds %d subsections, expected 5" % (host, len(subs)))
    entry = delivery(host)
    marker = entry.find("**Helper log format.**")
    if marker == -1:
        errors.append("%s has no Helper log format entry" % host)
        continue
    tail = entry[marker:]
    if log_hint not in tail:
        errors.append("%s entry does not name the log it reads" % host)
    for needle in ("Observed 2026-", "build", "result"):
        if needle not in tail:
            errors.append("%s entry records no %s" % (host, needle))
    block = re.search(r"^[ \t]*```json\n(.*?)\n[ \t]*```", tail, re.S | re.M)
    if not block:
        errors.append("%s entry carries no json description" % host)
        continue
    try:
        data = json.loads(block.group(1))
    except ValueError as exc:
        errors.append("%s description is not json: %s" % (host, exc))
        continue
    path = "/tmp/ledger-format-%s.json" % host.replace(" ", "-").lower()
    open(path, "w").write(json.dumps(data))
    try:
        mod.load_log_format(path)
    except SystemExit:
        errors.append("%s description does not parse in the ledger" % host)
    if not data.get("calls") or not data.get("kinds"):
        errors.append("%s description names no calls or kinds" % host)

if errors:
    for error in errors:
        sys.stderr.write("%s\n" % error)
    raise SystemExit(1)
PY
    then
        ok "each delegation-surfaces log-format entry parses and names its log"
    else
        bad "each delegation-surfaces log-format entry parses and names its log"
    fi
}

scenario_probe_after_close() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" stop >/dev/null 2>&1
    ledger "$dir" close --stopped >/dev/null 2>&1
    if ledger "$dir" init --probe --cheapest auto_checker_spinner > "$dir/.agent_spinner/probe.out" 2>&1; then
        ok "init --probe runs after a clean close"
    else
        bad "init --probe runs after a clean close"
    fi
    if grep -q '^probe:auto_checker_spinner' "$dir/.agent_spinner/roster.tsv"; then
        ok "init --probe opens fresh probe rows after a close"
    else
        bad "init --probe opens fresh probe rows after a close"
    fi
    if [ -d "$dir/.agent_spinner/history" ]; then
        ok "init --probe archives the closed run into history"
    else
        bad "init --probe archives the closed run into history"
    fi
}

scenario_probe_dedupe() {
    base="$1"

    dir="$base/same-route"
    setup_repo "$dir"
    out=$(ledger "$dir" init --probe --cheapest subagent --role subagent 2>&1)
    rows=$(awk -F'\t' '$1=="probe:subagent"' "$dir/.agent_spinner/roster.tsv" 2>/dev/null | wc -l | tr -d ' ')
    briefs=$(find "$dir/.agent_spinner/briefs" -type f 2>/dev/null | wc -l | tr -d ' ')
    printed=$(printf '%s\n' "$out" | sed -n 's/^probe rows: //p')
    check "a route passed to --cheapest and --role writes one probe row" test "$rows" = 1
    check "a route passed to --cheapest and --role renders one probe brief" test "$briefs" = 1
    check "the probe row count reports one created row for a repeated route" test "$printed" = 1
    check "the repeated-route brief exists" test -f "$dir/.agent_spinner/briefs/probe:subagent.txt"

    dir="$base/repeated-role"
    setup_repo "$dir"
    out=$(ledger "$dir" init --probe --role subagent --role subagent 2>&1)
    rows=$(awk -F'\t' '$1=="probe:subagent"' "$dir/.agent_spinner/roster.tsv" 2>/dev/null | wc -l | tr -d ' ')
    printed=$(printf '%s\n' "$out" | sed -n 's/^probe rows: //p')
    check "a route repeated twice in --role writes one probe row" test "$rows" = 1
    check "a route repeated twice in --role reports one created row" test "$printed" = 1
    out=$(ledger "$dir" init --probe --role subagent 2>&1)
    rows=$(awk -F'\t' '$1=="probe:subagent"' "$dir/.agent_spinner/roster.tsv" 2>/dev/null | wc -l | tr -d ' ')
    printed=$(printf '%s\n' "$out" | sed -n 's/^probe rows: //p')
    check "a route already in the roster is still skipped" test "$rows" = 1
    check "a skipped roster route reports zero created rows" test "$printed" = 0

    dir="$base/shared-slug"
    setup_repo "$dir"
    out=$(ledger "$dir" init --probe --cheapest subagent --role SUBAGENT 2>&1)
    rows=$(awk -F'\t' '$1=="probe:subagent"' "$dir/.agent_spinner/roster.tsv" 2>/dev/null | wc -l | tr -d ' ')
    printed=$(printf '%s\n' "$out" | sed -n 's/^probe rows: //p')
    check "two distinct routes sharing a slug write one probe row" test "$rows" = 1
    check "two distinct routes sharing a slug render one brief" test -f "$dir/.agent_spinner/briefs/probe:subagent.txt"
    check "two distinct routes sharing a slug report one created row" test "$printed" = 1
}

# --- record completeness ----------------------------------------------------

# The closing-report template `references/report-shapes.md` ships, so the
# scenario proves the shipped text, not a hand-copied copy.
closing_report_template() {
    awk '
        /^## Closing report$/ { section = 1; next }
        section && /^## / { exit }
        section && /^```text$/ { block = 1; next }
        block && /^```$/ { exit }
        block { print }
    ' "$REPO_ROOT/plugins/ai_dev/skills/agent_spinner/references/report-shapes.md"
}

# Replace report.md with a captured tally block and one prose line.
write_report_from_tally() {
    dir="$1"
    tally="$2"
    text="$3"
    cp "$tally" "$dir/.agent_spinner/report.md"
    printf '\n%s\n' "$text" >> "$dir/.agent_spinner/report.md"
}

scenario_record_completeness() {
    base="$1"

    dir="$base/records"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"beyond_brief":[{"text":"extra one"},{"text":"extra two"}],"own_authority":[{"text":"decided alone"}],"dropped_suspicions":[{"text":"maybe a defect"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    for rec_type in beyond_brief own_authority dropped_suspicion; do
        if grep -q "\"type\": \"$rec_type\"" "$dir/.agent_spinner/ledger.jsonl"; then
            ok "a return's $rec_type entry becomes a record"
        else
            bad "a return's $rec_type entry becomes a record"
        fi
    done
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "Run closed."
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] \
        && grep -q 'condition 2' "$dir/.agent_spinner/close.out" \
        && grep -q 'produce:a:beyond_brief:0' "$dir/.agent_spinner/close.out" \
        && grep -q 'produce:a:own_authority:0' "$dir/.agent_spinner/close.out" \
        && grep -q 'produce:a:dropped_suspicions:0' "$dir/.agent_spinner/close.out"; then
        ok "close refuses until beyond-brief, own-authority, and dropped-suspicion records are disposed"
    else
        bad "close refuses until beyond-brief, own-authority, and dropped-suspicion records are disposed (rc=$rc)"
    fi
    ledger "$dir" dispose --id 'produce:a:own_authority:0' --disposition applied >/dev/null 2>&1
    ledger "$dir" dispose --id 'produce:a:dropped_suspicions:0' --disposition applied >/dev/null 2>&1
    ledger "$dir" dispose --id 'produce:a:beyond_brief:0' --disposition applied >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] \
        && grep -q 'produce:a:beyond_brief:1' "$dir/.agent_spinner/close.out" \
        && ! grep -q 'produce:a:beyond_brief:0' "$dir/.agent_spinner/close.out"; then
        ok "disposing one beyond-brief record leaves its sibling on the same label open"
    else
        bad "disposing one beyond-brief record leaves its sibling on the same label open (rc=$rc)"
    fi
    ledger "$dir" dispose --id 'produce:a:beyond_brief:1' --disposition applied >/dev/null 2>&1
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "close accepts once every beyond-brief record is disposed by id"
    else
        bad "close accepts once every beyond-brief record is disposed by id"
    fi

    dir="$base/return-own-authority"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"own_authority":[{"text":"decided alone","own_decision":"decided alone"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "Run closed."
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] \
        && grep -q 'condition 2' "$dir/.agent_spinner/close.out" \
        && grep -q 'produce:a:own_authority:0' "$dir/.agent_spinner/close.out"; then
        ok "a return-supplied own-authority entry carrying own_decision still needs dispose --id"
    else
        bad "a return-supplied own-authority entry carrying own_decision still needs dispose --id (rc=$rc)"
    fi
    ledger "$dir" dispose --id 'produce:a:own_authority:0' --disposition applied >/dev/null 2>&1
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "disposing a return-supplied own-authority record by id clears condition 2"
    else
        bad "disposing a return-supplied own-authority record by id clears condition 2"
    fi

    dir="$base/flag"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit check:b >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --depth 2 >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" brief check:b --body "B" --relay produce:a --depth 1 >/dev/null 2>&1
    ledger "$dir" dispatch check:b >/dev/null 2>&1
    token=$(token_of "$dir" check:b)
    emit_return "$dir" check:b "$token" '{"beyond_brief":[{"text":"found beyond"}]}'
    ledger "$dir" accept check:b >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "Run closed."
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 9' "$dir/.agent_spinner/close.out"; then
        ok "a checker below its producer refuses on condition 9 before any flag"
    else
        bad "a checker below its producer refuses on condition 9 before any flag (rc=$rc)"
    fi
    ledger "$dir" dispose --flag check:b --reason "depth accepted for this run" >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] \
        && grep -q 'condition 2' "$dir/.agent_spinner/close.out" \
        && grep -q 'check:b:beyond_brief:0' "$dir/.agent_spinner/close.out" \
        && ! grep -q 'condition 9' "$dir/.agent_spinner/close.out"; then
        ok "a flag clears condition 9 and leaves the checker's beyond-brief record open"
    else
        bad "a flag clears condition 9 and leaves the checker's beyond-brief record open (rc=$rc)"
    fi
    ledger "$dir" dispose --id 'check:b:beyond_brief:0' --disposition applied >/dev/null 2>&1
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "close accepts once the flagged checker's beyond-brief record is disposed by id"
    else
        bad "close accepts once the flagged checker's beyond-brief record is disposed by id"
    fi

    dir="$base/pasted"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit check:b >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --depth 2 >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" brief check:b --body "B" --pasted-from produce:a --depth 1 >/dev/null 2>&1
    ledger "$dir" dispatch check:b >/dev/null 2>&1
    token=$(token_of "$dir" check:b)
    emit_return "$dir" check:b "$token" '{"confirmations":[{"text":"the finding held"}]}'
    ledger "$dir" accept check:b >/dev/null 2>&1
    if grep -q '"provenance": "recall-confirmed"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "a checker briefed --pasted-from its producer tags the confirmation recall-confirmed"
    else
        bad "a checker briefed --pasted-from its producer tags the confirmation recall-confirmed"
    fi
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "Run closed."
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "a pasted checker below its producer closes with no condition-9 refusal"
    else
        bad "a pasted checker below its producer closes with no condition-9 refusal"
    fi

    dir="$base/repair"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"verdict":"fail"}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    verdict=$(awk -F'\t' '$1 == "produce:a" { print $22 }' "$dir/.agent_spinner/roster.tsv")
    if [ "$verdict" = "fail" ]; then
        ok "accept persists a fail verdict on its row"
    else
        bad "accept persists a fail verdict on its row (verdict=$verdict)"
    fi
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

data = json.load(open(sys.argv[1]))
raise SystemExit(0 if any(entry.get("id") == "produce:a" for entry in data.get("repair_list", [])) else 1)
PY
    then
        ok "a fail verdict fills the repair list"
    else
        bad "a fail verdict fills the repair list"
    fi
    before=$(wc -l < "$dir/.agent_spinner/roster.tsv" | tr -d ' ')
    ledger "$dir" rows --phase repair --from-repair-list >/dev/null 2>&1
    after=$(wc -l < "$dir/.agent_spinner/roster.tsv" | tr -d ' ')
    if [ "$after" -gt "$before" ] && grep -q '^check:produce-a' "$dir/.agent_spinner/roster.tsv"; then
        ok "rows --from-repair-list creates a row from the persisted fail"
    else
        bad "rows --from-repair-list creates a row from the persisted fail"
    fi

    dir="$base/rules-relay"
    setup_repo "$dir"
    printf 'RULES ONE\n' > "$dir/shared-one.txt"
    printf 'RULES TWO\n' > "$dir/shared-two.txt"
    ledger "$dir" init --unit produce:a --unit check:b >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --shared-file "$dir/shared-one.txt" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    if ledger "$dir" brief check:b --phase check --body "B" --shared-file "$dir/shared-two.txt" --relay produce:a > "$dir/brief.out" 2>&1; then
        bad "a relayed checker in another phase is refused when its shared rules differ"
    else
        if grep -q 'shared blocks differ from producer produce:a' "$dir/brief.out"; then
            ok "a relayed checker in another phase is refused when its shared rules differ"
        else
            bad "a relayed checker in another phase is refused when its shared rules differ"
        fi
    fi

    dir="$base/rules-pasted"
    setup_repo "$dir"
    printf 'RULES ONE\n' > "$dir/shared-one.txt"
    printf 'RULES TWO\n' > "$dir/shared-two.txt"
    ledger "$dir" init --unit produce:a --unit check:c >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" --shared-file "$dir/shared-one.txt" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    if ledger "$dir" brief check:c --phase check --body "C" --shared-file "$dir/shared-two.txt" --pasted-from produce:a > "$dir/brief.out" 2>&1; then
        bad "a pasted checker in another phase is refused when its shared rules differ"
    else
        if grep -q 'shared blocks differ from producer produce:a' "$dir/brief.out"; then
            ok "a pasted checker in another phase is refused when its shared rules differ"
        else
            bad "a pasted checker in another phase is refused when its shared rules differ"
        fi
    fi

    dir="$base/own-fork"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"forks":[{"issue":"Keep or retire the page?","options":[{"id":"keep","text":"Keep","cost":"one edit"},{"id":"retire","text":"Retire","cost":"a link"}],"passages":[{"text":"alpha","anchor":"a.txt:1"}],"preferred":"keep"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "Run closed."
    ledger "$dir" dispose --fork 'produce:a:forks:0' --own-decision "chose keep" >/dev/null 2>&1
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "an own-authority call clears the fork with condition 2 covering own_authority"
    else
        bad "an own-authority call clears the fork with condition 2 covering own_authority"
    fi

    dir="$base/own-import"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"own_authority":[{"text":"decided alone"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "Run closed."
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'produce:a:own_authority:0' "$dir/.agent_spinner/close.out"; then
        ok "an imported own-authority record keeps close refusing until disposed by id"
    else
        bad "an imported own-authority record keeps close refusing until disposed by id (rc=$rc)"
    fi
    ledger "$dir" dispose --id 'produce:a:own_authority:0' --disposition applied >/dev/null 2>&1
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "close accepts once the imported own-authority record is disposed by id"
    else
        bad "close accepts once the imported own-authority record is disposed by id"
    fi

    dir="$base/repair-nopath"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"verdict":"fail"}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" status > "$dir/status.txt" 2>&1
    if awk '/^repair list:/{getline; print; exit}' "$dir/status.txt" | grep -q 'produce:a'; then
        ok "status names the failing item when its row has no path"
    else
        bad "status names the failing item when its row has no path"
    fi
}

scenario_report_lint() {
    base="$1"

    dir="$base/words"
    build_clean "$dir"
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    fenced=$(printf '```\nlog line: all 4 checks passed\n```')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$fenced"
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 skips a triple-backtick fence body"
    else
        bad "condition 11 skips a triple-backtick fence body"
    fi
    fenced=$(printf '~~~\nlog line: all 4 checks passed\n~~~')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$fenced"
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 skips a tilde fence body"
    else
        bad "condition 11 skips a tilde fence body"
    fi
    fenced=$(printf '````\n```\nlog line: all 4 checks passed\n```\n````')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$fenced"
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 keeps a three-backtick line inside a four-backtick fence body"
    else
        bad "condition 11 keeps a three-backtick line inside a four-backtick fence body"
    fi
    fenced=$(printf '~~~~\n~~~\nlog line: all 4 checks passed\n~~~\n~~~~')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$fenced"
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 keeps a three-tilde line inside a four-tilde fence body"
    else
        bad "condition 11 keeps a three-tilde line inside a four-tilde fence body"
    fi
    fenced=$(printf '```\n- ```\nlog line: all 4 checks passed\n```')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$fenced"
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 keeps a list-marked fence line inside a fence body"
    else
        bad "condition 11 keeps a list-marked fence line inside a fence body"
    fi
    listy=$(printf -- '- ```all``` is the token\nThe build is complete.')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$listy"
    close_assert "$dir" "condition 11 does not open a fence on a list item's inline code span" 'condition 11'
    listfence=$(printf -- '- ```\n  log line: all 4 checks passed\n  ```\nAfter the fence, the item is all done.')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$listfence"
    close_assert "$dir" "condition 11 closes a list-item fence on its indented continuation" 'condition 11'
    pathperiod='Results came [measured: x] from plugins/a.py. The build is complete.'
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$pathperiod"
    close_assert "$dir" "condition 11 keeps the sentence boundary after a path token" 'condition 11'
    tagpath='The build is verified [measured: tests/agent_spinner/run_all.sh].'
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$tagpath"
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 keeps a provenance tag that cites a path"
    else
        bad "condition 11 keeps a provenance tag that cites a path"
    fi
    bqfence=$(printf '> ```\n> log line: all 4 checks passed\n> ```')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$bqfence"
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 skips a fence nested in a blockquote"
    else
        bad "condition 11 skips a fence nested in a blockquote"
    fi
    bqwide=$(printf '>  ```\n>  log line: all 4 checks passed\n>  ```')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$bqwide"
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 skips a blockquote fence with a wide marker gap"
    else
        bad "condition 11 skips a blockquote fence with a wide marker gap"
    fi
    listwide=$(printf -- '-  ```\n   log line: all 4 checks passed\n   ```')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$listwide"
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 skips a list fence with a wide marker gap"
    else
        bad "condition 11 skips a list fence with a wide marker gap"
    fi
    bqlistfence=$(printf '> - ```\n>   log line: all 4 checks passed\n>   ```')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$bqlistfence"
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 skips a fence nested in a list item inside a blockquote"
    else
        bad "condition 11 skips a fence nested in a list item inside a blockquote"
    fi
    bqlistprose=$(printf '> - ```\n>   log line: all 4 checks passed\n>   ```\n> The build is complete.')
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$bqlistprose"
    close_assert "$dir" "condition 11 closes a blockquote-list fence before later prose" 'condition 11'
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" 'The token `all` passed.'
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 skips a single-backtick span"
    else
        bad "condition 11 skips a single-backtick span"
    fi
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" 'The token ``all`` passed.'
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 skips a double-backtick span"
    else
        bad "condition 11 skips a double-backtick span"
    fi
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" 'See plugins/verified/report.py for the change.'
    if ledger "$dir" close --stopped >/dev/null 2>&1; then
        ok "condition 11 skips a slash-bearing path token"
    else
        bad "condition 11 skips a slash-bearing path token"
    fi
    path_between="$(printf '%s\n%s\n%s' 'The docs are verified against the file [measured: check:build]' 'plugins/verified/report.py' 'and all checks pass.')"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$path_between"
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "condition 11 keeps a paragraph open across a path-only line"
    else
        bad "condition 11 keeps a paragraph open across a path-only line"
    fi
    tabbed="$(printf 'The build is complete\tplugins/verified/report.py.')"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$tabbed"
    close_assert "$dir" "condition 11 judges an assertion beside a tab-joined path token" 'condition 11'
    for word in verified complete confirmed all; do
        write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "The item is $word."
        close_assert "$dir" "condition 11 refuses an uncited $word" 'condition 11'
        write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "The item is $word [re-derived: check:a.txt]."
        if ledger "$dir" close >/dev/null 2>&1; then
            ok "condition 11 accepts a cited $word"
        else
            bad "condition 11 accepts a cited $word"
        fi
    done
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "Verified against the source."
    close_assert "$dir" "condition 11 refuses a sentence-initial Verified with no citation" 'condition 11'
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "Verified against the source [re-derived: check:a.txt]."
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "condition 11 accepts a cited sentence-initial Verified"
    else
        bad "condition 11 accepts a cited sentence-initial Verified"
    fi
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "Recall-confirmed by the checking pass."
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "a hyphenated recall-confirmed outside the tally is not an assertion word"
    else
        bad "a hyphenated recall-confirmed outside the tally is not an assertion word"
    fi
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "Recall confirmed by the checking pass."
    close_assert "$dir" "a spaced Recall confirmed is refused on condition 11" 'condition 11'
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "Recall confirmed by the checking pass [taken on a helper's word: check:b]."
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "a spaced Recall confirmed closes once a provenance tag is present"
    else
        bad "a spaced Recall confirmed closes once a provenance tag is present"
    fi
    wrapped="$(printf '%s\n%s' 'The docs are verified' '[measured: check:build].')"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$wrapped"
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "a citation wrapped onto the next line clears the assertion word"
    else
        bad "a citation wrapped onto the next line clears the assertion word"
    fi
    wrapped="$(printf '%s\n%s' 'The parser is verified [taken' "on a helper's word: check:b].")"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$wrapped"
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "a provenance tag wrapped mid-tag still clears the assertion word"
    else
        bad "a provenance tag wrapped mid-tag still clears the assertion word"
    fi
    wrapped="$(printf '%s\n%s' 'The line is recall-' 'confirmed by the pass.')"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$wrapped"
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "a hyphenated compound wrapped across lines is not an assertion word"
    else
        bad "a hyphenated compound wrapped across lines is not an assertion word"
    fi
    bullets="$(printf '%s\n%s' '- The parser is verified' '- The gate is complete [measured: gate:lint]')"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$bullets"
    close_assert "$dir" "condition 11 refuses an uncited assertion in a bullet beside a cited one" 'condition 11'
    table="$(printf '%s\n%s' '| parser | verified |' '| gate | complete [measured: gate:lint] |')"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$table"
    close_assert "$dir" "condition 11 refuses an uncited assertion in a table row beside a cited one" 'condition 11'
    quote="$(printf '%s\n%s' '> The parser is verified' '> [measured: check:build].')"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$quote"
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "a citation wrapped onto the blockquote's second line closes clean"
    else
        bad "a citation wrapped onto the blockquote's second line closes clean"
    fi
    quote="$(printf '%s\n%s' '> The parser is verified' '> against the source.')"
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$quote"
    close_assert "$dir" "condition 11 refuses an uncited blockquote sentence" 'condition 11'
    cp "$dir/.agent_spinner/tally.txt" "$dir/.agent_spinner/report.md"
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "a report carrying only the verbatim tally block closes clean"
    else
        bad "a report carrying only the verbatim tally block closes clean"
    fi
    write_report_from_tally "$dir" "$dir/.agent_spinner/tally.txt" "$(printf 'Modified: none.\nUnknown: none.\n\n**Found beyond the brief.** None.')"
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "a tally block beside the stop report's None. and none. lines closes clean"
    else
        bad "a tally block beside the stop report's None. and none. lines closes clean"
    fi

    dir="$base/template"
    build_clean "$dir"
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    cp "$dir/.agent_spinner/tally.txt" "$dir/.agent_spinner/report.md"
    printf '\n' >> "$dir/.agent_spinner/report.md"
    closing_report_template >> "$dir/.agent_spinner/report.md"
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "the report-shapes closing-report template closes clean"
    else
        bad "the report-shapes closing-report template closes clean"
    fi
    cp "$dir/.agent_spinner/tally.txt" "$dir/.agent_spinner/report.md"
    printf '\n' >> "$dir/.agent_spinner/report.md"
    closing_report_template | sed 's/^\(\*\*Established\.\*\*.*\)$/\1 The flag parser is verified against the file./' >> "$dir/.agent_spinner/report.md"
    close_assert "$dir" "the closing-report template with an uncited verified is refused on condition 11" 'condition 11'
}

scenario_record_completeness_docs() {
    dir="$1"
    mkdir -p "$dir"
    skill="$REPO_ROOT/plugins/ai_dev/skills/agent_spinner"
    if grep -q 'travels as a flag, not a record type' "$skill/SKILL.md"; then
        bad "SKILL.md retires the beyond-brief flag sentence"
    else
        ok "SKILL.md retires the beyond-brief flag sentence"
    fi
    if grep -q 'such as verified or complete' "$skill/references/run-protocol.md"; then
        bad "run-protocol retires its own assertion-word list"
    else
        ok "run-protocol retires its own assertion-word list"
    fi
    if grep -q 'an absolute claim whose backing fact sits below the read tier' "$skill/references/checks.md"; then
        bad "checks.md C10 points the report lint at the provenance table"
    else
        ok "checks.md C10 points the report lint at the provenance table"
    fi
    if grep -q 'Give each record one disposition' "$skill/SKILL.md"; then
        bad "SKILL.md states the disposition rule only inside the record-model passage"
    else
        ok "SKILL.md states the disposition rule only inside the record-model passage"
    fi
    if grep -q 'one disposition per record' "$skill/references/run-protocol.md"; then
        bad "run-protocol P6 points at <aggregation> for the disposition rule"
    else
        ok "run-protocol P6 points at <aggregation> for the disposition rule"
    fi
    if grep -rq 'relayed that record, and independently surfaced otherwise' "$skill"; then
        bad "the relay-only confirmation sentence is retired"
    else
        ok "the relay-only confirmation sentence is retired"
    fi
    if grep -rEq 'relayed the claim|relayed it|leaves the item out of the repair list' "$skill"; then
        bad "the recipes retire the relay-only and nit-only repair sentences"
    else
        ok "the recipes retire the relay-only and nit-only repair sentences"
    fi
    for file in SKILL.md references/run-protocol.md references/checks.md; do
        if grep -q 'Provenance tags' "$skill/$file"; then
            ok "$file points at the Provenance tags section"
        else
            bad "$file points at the Provenance tags section"
        fi
    done
    hits=$(grep -rlE '\[re-derived:|\[measured:' "$skill" | sed "s#^$skill/##" | sort | tr '\n' ' ')
    if [ "$hits" = "references/report-shapes.md " ]; then
        ok "the citation form is defined only in report-shapes.md"
    else
        bad "the citation form is defined only in report-shapes.md (found: $hits)"
    fi
    if awk '/<confirmation_provenance>/{f=1} f{print} /<\/confirmation_provenance>/{f=0}' "$skill/SKILL.md" | grep -q -- '--pasted-from'; then
        ok "<confirmation_provenance> states the relay and paste routes"
    else
        bad "<confirmation_provenance> states the relay and paste routes"
    fi
    if "$PY" - "$skill/references/run-protocol.md" <<'PY'
import re
import sys

text = open(sys.argv[1]).read()
match = re.search(r"### `close`(.*?)### Roster columns", text, re.S)
block = match.group(1) if match else ""
nums = [int(n) for n in re.findall(r"^(\d+)\. ", block, re.M)]
item11 = re.search(r"^11\. (.+?)(?=\n\n)", block, re.M | re.S)
ok = (
    nums == list(range(1, 12))
    and item11 is not None
    and "report" in item11.group(1)
    and "Provenance tags" in item11.group(1)
)
sys.exit(0 if ok else 1)
PY
    then
        ok "run-protocol close numbers 1 through 11 and item 11 states the report lint"
    else
        bad "run-protocol close numbers 1 through 11 and item 11 states the report lint"
    fi
}

scenario_narrowing_print() {
    dir="$1"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'the user chose the generic route' >/dev/null 2>&1
    ledger "$dir" close > "$dir/close.out" 2>&1
    if grep -Fxq 'narrowing: the user chose the generic route' "$dir/close.out"; then
        ok "close prints one narrowing line per narrowing record"
    else
        bad "close prints one narrowing line per narrowing record"
    fi
}

scenario_narrowing_gate() {
    base="$1"

    # A --rows narrowing retiring check rows opens one gate naming the text and
    # labels; close and close --stopped refuse it until answered.
    dir="$base/rows"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit check:a.txt --unit check:b.txt --unit-path produce:a=a.txt --unit-path check:a.txt=a.txt --unit-path check:b.txt=b.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'grouped verifier' --rows check:a.txt,check:b.txt >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
gates = [rec for rec in records if rec.get("type") == "user_gate"]
if len(gates) != 1:
    raise SystemExit("user_gate count is %d" % len(gates))
gate = gates[0]
if gate.get("state") != "open":
    raise SystemExit("gate state is %r" % gate.get("state"))
question = gate.get("question", "")
for token in ("grouped verifier", "check:a.txt", "check:b.txt"):
    if token not in question:
        raise SystemExit("question misses %s" % token)
narrowings = [rec for rec in records if rec.get("type") == "narrowing"]
if not narrowings:
    raise SystemExit("no narrowing record")
narrowing = narrowings[-1]
if narrowing.get("gate") != gate.get("id"):
    raise SystemExit("narrowing gate is %r" % narrowing.get("gate"))
if records.index(gate) > records.index(narrowing):
    raise SystemExit("gate does not precede the narrowing")
PY
    then
        ok "a --rows narrowing over check rows opens one gate naming the text and labels before the narrowing"
    else
        bad "a --rows narrowing over check rows opens one gate naming the text and labels before the narrowing"
    fi
    gate=$(last_narrowing_gate "$dir")
    ledger "$dir" close > "$dir/.agent_spinner/close-gated.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && [ -n "$gate" ] && grep -q "condition 6: user gate $gate has no answered record" "$dir/.agent_spinner/close-gated.out"; then
        ok "close refuses a check-removing narrowing's unanswered gate with condition 6"
    else
        bad "close refuses a check-removing narrowing's unanswered gate with condition 6 (rc=$rc)"
    fi
    ledger "$dir" close --stopped > "$dir/.agent_spinner/stopped-gated.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && [ -n "$gate" ] && grep -q "condition 6: user gate $gate has no answered record" "$dir/.agent_spinner/stopped-gated.out"; then
        ok "close --stopped refuses a check-removing narrowing's unanswered gate with condition 6"
    else
        bad "close --stopped refuses a check-removing narrowing's unanswered gate with condition 6 (rc=$rc)"
    fi
    ledger "$dir" dispose --gate "$gate" --answered 'approved grouped verifier' >/dev/null 2>&1
    ledger "$dir" close --stopped > "$dir/.agent_spinner/stopped.out" 2>&1
    rc=$?
    if [ "$rc" -eq 0 ] && grep -Fxq 'narrowing: grouped verifier' "$dir/.agent_spinner/stopped.out"; then
        ok "after its gate is answered close --stopped exits 0 and prints the narrowing"
    else
        bad "after its gate is answered close --stopped exits 0 and prints the narrowing (rc=$rc)"
    fi

    # A second check-removing narrowing gets a fresh gate id; the first
    # gate's answer never marks it answered.
    dir="$base/second"
    setup_repo "$dir"
    ledger "$dir" init --unit check:a.txt --unit check:b.txt --unit-path check:a.txt=a.txt --unit-path check:b.txt=b.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'first check retired' --rows check:a.txt >/dev/null 2>&1
    gate1=$(last_narrowing_gate "$dir")
    ledger "$dir" dispose --gate "$gate1" --answered 'approved first' >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'second check retired' --rows check:b.txt >/dev/null 2>&1
    gate2=$(last_narrowing_gate "$dir")
    if [ -n "$gate1" ] && [ -n "$gate2" ] && [ "$gate1" != "$gate2" ]; then
        ok "a second check-removing narrowing gets a distinct gate id"
    else
        bad "a second check-removing narrowing gets a distinct gate id ($gate1 vs $gate2)"
    fi
    if "$PY" - "$LEDGER" "$dir" "$gate2" <<'PY'
import importlib.util
import sys

spec = importlib.util.spec_from_file_location("run_ledger", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
ledger = module.Ledger(cwd=sys.argv[2])
open_ids = [gate.get("id") for gate in ledger.open_gates()]
if open_ids != [sys.argv[3]]:
    raise SystemExit("open_gates returned %r" % open_ids)
PY
    then
        ok "open_gates treats only the second gate as open after the first is answered"
    else
        bad "open_gates treats only the second gate as open after the first is answered"
    fi
    ledger "$dir" close > "$dir/.agent_spinner/close-gated.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q "condition 6: user gate $gate2 has no answered record" "$dir/.agent_spinner/close-gated.out"; then
        ok "the first gate's answer does not answer the second gate for close"
    else
        bad "the first gate's answer does not answer the second gate for close (rc=$rc)"
    fi
    ledger "$dir" close --stopped > "$dir/.agent_spinner/stopped-gated.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q "condition 6: user gate $gate2 has no answered record" "$dir/.agent_spinner/stopped-gated.out"; then
        ok "the first gate's answer does not answer the second gate for close --stopped"
    else
        bad "the first gate's answer does not answer the second gate for close --stopped (rc=$rc)"
    fi
    ledger "$dir" dispose --gate "$gate2" --answered 'approved second' >/dev/null 2>&1
    if ledger "$dir" close --stopped > "$dir/.agent_spinner/stopped.out" 2>&1; then
        ok "close --stopped passes once the second gate is answered"
    else
        bad "close --stopped passes once the second gate is answered"
    fi

    # A verify:<slug> row created by rows --phase verify --role verify is a
    # check row even though its label does not start with check:.
    dir="$base/verify"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"findings":[{"claim":"A defect","severity":"major","quote":"alpha","anchor":"a.txt:1"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" dispose --id 'produce:a:findings:*' --disposition applied >/dev/null 2>&1
    verify_label=$(ledger "$dir" rows --phase verify --role verify --from-records 'produce:a:findings:*' | sed -n 's/^row: //p' | head -1)
    case "$verify_label" in
        verify:*) verify_ok=1 ;;
        *) verify_ok=0 ;;
    esac
    if [ "$verify_ok" -eq 1 ] && ledger "$dir" dispose --narrowing 'verify row retired' --rows "$verify_label" >/dev/null 2>&1; then
        gate=$(last_narrowing_gate "$dir")
    else
        gate=""
    fi
    if [ -n "$gate" ]; then
        ok "a --rows narrowing over a verify:<slug> row opens a user gate"
    else
        bad "a --rows narrowing over a verify:<slug> row opens a user gate"
    fi
    ledger "$dir" close > "$dir/.agent_spinner/close-gated.out" 2>&1
    rc=$?
    if [ -n "$gate" ] && [ "$rc" -eq 3 ] && grep -q "condition 6: user gate $gate has no answered record" "$dir/.agent_spinner/close-gated.out"; then
        ok "close refuses the verify row's unanswered gate with condition 6"
    else
        bad "close refuses the verify row's unanswered gate with condition 6 (rc=$rc)"
    fi
    ledger "$dir" close --stopped > "$dir/.agent_spinner/stopped-gated.out" 2>&1
    rc=$?
    if [ -n "$gate" ] && [ "$rc" -eq 3 ] && grep -q "condition 6: user gate $gate has no answered record" "$dir/.agent_spinner/stopped-gated.out"; then
        ok "close --stopped refuses the verify row's unanswered gate with condition 6"
    else
        bad "close --stopped refuses the verify row's unanswered gate with condition 6 (rc=$rc)"
    fi
    ledger "$dir" dispose --gate "$gate" --answered 'approved verify retirement' >/dev/null 2>&1
    if ledger "$dir" close --stopped > "$dir/.agent_spinner/stopped.out" 2>&1; then
        ok "close --stopped passes once the verify row's gate is answered"
    else
        bad "close --stopped passes once the verify row's gate is answered"
    fi

    # A recheck:<slug> row is a check row too, and --drops names it.
    dir="$base/recheck"
    setup_repo "$dir"
    ledger "$dir" init --unit recheck:a --unit-path recheck:a=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief recheck:a --body "A" --kind recheck >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'recheck row sampled out' --drops recheck:a >/dev/null 2>&1
    gate=$(last_narrowing_gate "$dir")
    if [ -n "$gate" ]; then
        ok "a --drops narrowing over a recheck:<slug> row opens a user gate"
    else
        bad "a --drops narrowing over a recheck:<slug> row opens a user gate"
    fi
    ledger "$dir" close > "$dir/.agent_spinner/close-gated.out" 2>&1
    rc=$?
    if [ -n "$gate" ] && [ "$rc" -eq 3 ] && grep -q "condition 6: user gate $gate has no answered record" "$dir/.agent_spinner/close-gated.out"; then
        ok "close refuses the recheck row's unanswered gate with condition 6"
    else
        bad "close refuses the recheck row's unanswered gate with condition 6 (rc=$rc)"
    fi
    ledger "$dir" close --stopped > "$dir/.agent_spinner/stopped-gated.out" 2>&1
    rc=$?
    if [ -n "$gate" ] && [ "$rc" -eq 3 ] && grep -q "condition 6: user gate $gate has no answered record" "$dir/.agent_spinner/stopped-gated.out"; then
        ok "close --stopped refuses the recheck row's unanswered gate with condition 6"
    else
        bad "close --stopped refuses the recheck row's unanswered gate with condition 6 (rc=$rc)"
    fi
    ledger "$dir" dispose --gate "$gate" --answered 'approved recheck retirement' >/dev/null 2>&1
    if ledger "$dir" close --stopped > "$dir/.agent_spinner/stopped.out" 2>&1; then
        ok "close --stopped passes once the recheck row's gate is answered"
    else
        bad "close --stopped passes once the recheck row's gate is answered"
    fi

    # A recheck row created by rows --phase check --role recheck --from-records
    # is a check row too, though it carries role recheck and kind reader.
    dir="$base/rows-recheck"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"findings":[{"claim":"A defect","severity":"major","quote":"alpha","anchor":"a.txt:1"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" dispose --id 'produce:a:findings:*' --disposition applied >/dev/null 2>&1
    recheck_label=$(ledger "$dir" rows --phase check --role recheck --from-records 'produce:a:findings:*' | sed -n 's/^row: //p' | head -1)
    case "$recheck_label" in
        recheck:*) recheck_ok=1 ;;
        *) recheck_ok=0 ;;
    esac
    if [ "$recheck_ok" -eq 1 ] && ledger "$dir" dispose --narrowing 'rows-created recheck row retired' --rows "$recheck_label" >/dev/null 2>&1; then
        gate=$(last_narrowing_gate "$dir")
    else
        gate=""
    fi
    if [ -n "$gate" ]; then
        ok "a --rows narrowing over a rows-created recheck row opens a user gate"
    else
        bad "a --rows narrowing over a rows-created recheck row opens a user gate"
    fi

    # A grouped check row falls under the same gate.
    dir="$base/grouped"
    setup_repo "$dir"
    ledger "$dir" init --bound 60 >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    printf 'gamma\ndelta\n' > "$dir/b.txt"
    ledger "$dir" diff --add-checks --group pair=a.txt,b.txt >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'grouped row retired' --rows check:pair >/dev/null 2>&1
    gate=$(last_narrowing_gate "$dir")
    if [ -n "$gate" ] && grep -q '"type": "user_gate"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "a --rows narrowing over a grouped check row opens a user gate"
    else
        bad "a --rows narrowing over a grouped check row opens a user gate"
    fi

    # Narrowings that remove no check row open no gate and close as before.
    dir="$base/non-check"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b --bound 60 >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'stop after one writer' --rows produce:a >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'drop a non-check label' --drops produce:b >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'the user chose the generic route' >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'empty drops list' --drops "" >/dev/null 2>&1
    if grep -q '"type": "user_gate"' "$dir/.agent_spinner/ledger.jsonl"; then
        bad "a narrowing that removes no check row opens no user gate"
    else
        ok "a narrowing that removes no check row opens no user gate"
    fi
    if ledger "$dir" close --stopped > "$dir/.agent_spinner/stopped.out" 2>&1; then
        ok "close --stopped passes with only non-check narrowings"
    else
        bad "close --stopped passes with only non-check narrowings"
    fi
}

scenario_incident_surfacing() {
    base="$1"

    dir="$base/probe"
    setup_repo "$dir"
    ledger "$dir" init --probe --cheapest cheap >/dev/null 2>&1
    token=$(token_of "$dir" probe:cheap)
    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"},"incidents":[{"incident":"a command printed a live provider key into its transcript"}]}'
    ledger "$dir" accept --probe probe:cheap --stdin < "$dir/.agent_spinner/returns/probe:cheap.md" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
incidents = [r for r in records if r.get("type") == "incident"]
sys.exit(0 if [r.get("id") for r in incidents] == ["probe:cheap:incidents:0"] else 1)
PY
    then
        ok "accept --probe imports one incident with id probe:<slug>:incidents:0"
    else
        bad "accept --probe imports one incident with id probe:<slug>:incidents:0"
    fi
    if grep -q '"delegation_surface": "established"' "$dir/.agent_spinner/probe.json" && grep -q '"read_only": "unverified"' "$dir/.agent_spinner/probe.json"; then
        ok "a probe return with an incident still records its capabilities in probe.json"
    else
        bad "a probe return with an incident still records its capabilities in probe.json"
    fi

    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 2: record probe:cheap:incidents:0 has no disposition' "$dir/.agent_spinner/close.out" && grep -q '^incident: probe:cheap:incidents:0 \[undisposed\] ' "$dir/.agent_spinner/close.out"; then
        ok "an undisposed probe incident refuses close and prints its incident line"
    else
        bad "an undisposed probe incident refuses close and prints its incident line (rc=$rc)"
    fi
    ledger "$dir" dispose --id 'probe:cheap:incidents:0' --disposition deferred --pointer 'report: noted, no edit' >/dev/null 2>&1
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close-stopped.out" 2>&1
    rc=$?
    if [ "$rc" -eq 0 ] && grep -q '^incident: probe:cheap:incidents:0 \[deferred\] a command printed a live provider key into its transcript$' "$dir/.agent_spinner/close-stopped.out" && grep -q '^incidents 1$' "$dir/.agent_spinner/report.md"; then
        ok "a disposed probe incident closes stopped with its deferred line and tally count"
    else
        bad "a disposed probe incident closes stopped with its deferred line and tally count (rc=$rc)"
    fi

    dir="$base/refused"
    setup_repo "$dir"
    ledger "$dir" init --probe --cheapest cheap >/dev/null 2>&1
    token=$(token_of "$dir" probe:cheap)
    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"not_a_real_value","concurrency":"unverified","depth_control":"unverified"},"incidents":[{"incident":"reported before refusal"}]}'
    if ledger "$dir" accept --probe probe:cheap --stdin < "$dir/.agent_spinner/returns/probe:cheap.md" >/dev/null 2>&1; then
        bad "a probe return with an out-of-range capability is refused"
    else
        ok "a probe return with an out-of-range capability is refused"
    fi
    if ! grep -q '"type": "incident"' "$dir/.agent_spinner/ledger.jsonl" 2>/dev/null; then
        ok "a refused probe return imports no incident record"
    else
        bad "a refused probe return imports no incident record"
    fi
    emit_return "$dir" probe:cheap "$token" '{"capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"},"incidents":[{"incident":"reported before refusal"}]}'
    ledger "$dir" accept --probe probe:cheap --stdin < "$dir/.agent_spinner/returns/probe:cheap.md" >/dev/null 2>&1
    count=$(grep -c '"type": "incident"' "$dir/.agent_spinner/ledger.jsonl" 2>/dev/null || true)
    if [ "$count" = "1" ] && grep -q '"id": "probe:cheap:incidents:0"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "a corrected probe retry imports each incident id once"
    else
        bad "a corrected probe retry imports each incident id once (count=$count)"
    fi

    dir="$base/no-incidents"
    setup_repo "$dir"
    ledger "$dir" init --probe --cheapest cheap >/dev/null 2>&1
    token=$(token_of "$dir" probe:cheap)
    printf 'Return.\n\n```json\n{"label":"probe:cheap","brief":"%s","capabilities":{"delegation_surface":"established","concurrency":"unverified","depth_control":"unverified"}}\n```\n\nEND probe:cheap\n' "$token" > "$dir/.agent_spinner/returns/probe:cheap.md"
    if ledger "$dir" accept --probe probe:cheap --stdin < "$dir/.agent_spinner/returns/probe:cheap.md" >/dev/null 2>&1 && ! grep -q '"type": "incident"' "$dir/.agent_spinner/ledger.jsonl" 2>/dev/null && grep -q '"delegation_surface": "established"' "$dir/.agent_spinner/probe.json"; then
        ok "a probe return with no incidents key is accepted as before"
    else
        bad "a probe return with no incidents key is accepted as before"
    fi

    dir="$base/plain"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"incidents":[{"summary":"a helper saw an unexpected rewrite"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    if grep -q '^incident: produce:a:incidents:0 \[undisposed\] a helper saw an unexpected rewrite$' "$dir/.agent_spinner/close.out" && grep -q '^incidents 1$' "$dir/.agent_spinner/close.out"; then
        ok "a plain-accept incident prints the incident line and counts in the tally"
    else
        bad "a plain-accept incident prints the incident line and counts in the tally"
    fi

    dir="$base/classify"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"verdict":"maybe","incidents":[{"text":"a helper exposed a credential"}]}'
    ledger "$dir" accept produce:a --classify 'free text' --stdin < "$dir/.agent_spinner/returns/produce:a.md" >/dev/null 2>&1
    if grep -q '"id": "produce:a:incidents:0"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "a classified return imports its incidents list"
    else
        bad "a classified return imports its incidents list"
    fi
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 2: record produce:a:incidents:0 has no disposition' "$dir/.agent_spinner/close.out"; then
        ok "an undisposed classified incident keeps close refusing"
    else
        bad "an undisposed classified incident keeps close refusing (rc=$rc)"
    fi

    dir="$base/fallback"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"incidents":[{"what":"a key appeared in the log"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    at="$("$PY" -c 'import json, sys
for line in open(sys.argv[1], encoding="utf-8"):
    rec = json.loads(line)
    if rec.get("type") == "incident" and rec.get("id") == "produce:a:incidents:0":
        print(rec.get("at", ""))
        break' "$dir/.agent_spinner/ledger.jsonl")"
    if [ -n "$at" ] && grep -Eq '^incident: produce:a:incidents:0 \[undisposed\] .*a key appeared in the log' "$dir/.agent_spinner/close.out" && ! grep -Fq "$at" "$dir/.agent_spinner/close.out" && ! grep -Fq '"at"' "$dir/.agent_spinner/close.out" && ! grep -Eq '^incident: .*\]$' "$dir/.agent_spinner/close.out"; then
        ok "an incident entry with no text field falls back to its own JSON content without its at timestamp"
    else
        bad "an incident entry with no text field falls back to its own JSON content without its at timestamp"
    fi

    dir="$base/none"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    if grep -q '^incidents 0$' "$dir/.agent_spinner/close.out" && ! grep -q '^incident:' "$dir/.agent_spinner/close.out"; then
        ok "a run with no incident prints incidents 0 and no incident line"
    else
        bad "a run with no incident prints incidents 0 and no incident line"
    fi

    proto="$REPO_ROOT/plugins/ai_dev/skills/agent_spinner/references/run-protocol.md"
    if "$PY" - "$proto" <<'PY'
import re
import sys

text = open(sys.argv[1]).read()
match = re.search(r"### `close`(.*?)(?=\n### )", text, re.S)
block = match.group(1) if match else ""
flag = [
    line
    for line in text.splitlines()
    if line.startswith("- `--probe`: accept a probe return")
]
ok = (
    "incident:" in block
    and "tally block" in block
    and len(flag) == 1
    and "import" in flag[0]
    and not flag[0].endswith("accept a probe return and record its capabilities.")
)
sys.exit(0 if ok else 1)
PY
    then
        ok "run-protocol close names the incident lines and the probe flag names the import"
    else
        bad "run-protocol close names the incident lines and the probe flag names the import"
    fi
}

# Attribution credits a changed path to its writing row: reader and check rows
# never take a write, and an accepted writing row with no target path covers
# the pages its return names in examined or in an own_authority page field.
scenario_attribution_writing_rows() {
    base="$1"

    dir="$base/reader-writer-check"
    setup_repo "$dir"
    ledger "$dir" init --unit find:x --unit produce:y --unit-path find:x=a.txt --unit-path produce:y=a.txt --bound 60 --wave 3 >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    kind=$(awk -F '\t' '$1 == "check:a.txt" { print $6 }' "$dir/.agent_spinner/roster.tsv")
    if [ "$kind" = "check" ]; then
        ok "diff --add-checks creates the check row with kind check"
    else
        bad "diff --add-checks creates the check row with kind check (got: $kind)"
    fi
    ledger "$dir" diff > "$dir/diff2.txt" 2>&1
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
attr = {c.get("path"): c.get("attribution") for c in run.get("changes", [])}
sys.exit(0 if attr.get("a.txt") == "produce:y" else 1)
PY
    then
        ok "a reader row before the writer row and the added check row never take the write"
    else
        bad "a reader row before the writer row and the added check row never take the write"
    fi

    dir="$base/check-only"
    setup_repo "$dir"
    ledger "$dir" init --unit find:z --bound 60 >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    ledger "$dir" diff > "$dir/diff2.txt" 2>&1
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
attr = {c.get("path"): c.get("attribution") for c in run.get("changes", [])}
sys.exit(0 if attr.get("a.txt") == "orchestrator" else 1)
PY
    then
        ok "a check row alone at a changed path leaves the change with orchestrator"
    else
        bad "a check row alone at a changed path leaves the change with orchestrator"
    fi

    dir="$base/family-examined"
    setup_repo "$dir"
    printf 'one\n' > "$dir/p1.md"
    printf 'two\n' > "$dir/p2.md"
    printf 'three\n' > "$dir/p3.md"
    printf 'four\n' > "$dir/p4.md"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "pages"
    ledger "$dir" init --unit writer:family --bound 60 --wave 3 >/dev/null 2>&1
    ledger "$dir" brief writer:family --body "Repair the family pages." >/dev/null 2>&1
    ledger "$dir" snapshot writer:family p1.md p2.md p3.md >/dev/null 2>&1
    ledger "$dir" dispatch writer:family >/dev/null 2>&1
    token=$(token_of "$dir" writer:family)
    emit_return "$dir" writer:family "$token" '{"examined":[{"path":"p1.md","how":"full","receipt":"one"},{"path":"p2.md","how":"full","receipt":"two"},{"path":"p3.md","how":"full","receipt":"three"}]}'
    printf 'one changed\n' > "$dir/p1.md"
    printf 'two changed\n' > "$dir/p2.md"
    printf 'three changed\n' > "$dir/p3.md"
    printf 'four changed\n' > "$dir/p4.md"
    ledger "$dir" accept writer:family >/dev/null 2>&1
    ledger "$dir" diff >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
attr = {c.get("path"): c.get("attribution") for c in run.get("changes", [])}
expected = {
    "p1.md": "writer:family",
    "p2.md": "writer:family",
    "p3.md": "writer:family",
    "p4.md": "orchestrator",
}
sys.exit(0 if all(attr.get(k) == v for k, v in expected.items()) else 1)
PY
    then
        ok "a family writer's examined pages attribute to it and an unnamed page stays orchestrator"
    else
        bad "a family writer's examined pages attribute to it and an unnamed page stays orchestrator"
    fi

    dir="$base/family-own-authority"
    setup_repo "$dir"
    printf 'one\n' > "$dir/p1.md"
    printf 'two\n' > "$dir/p2.md"
    printf 'three\n' > "$dir/p3.md"
    printf 'four\n' > "$dir/p4.md"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "pages"
    ledger "$dir" init --unit writer:family --bound 60 --wave 3 >/dev/null 2>&1
    ledger "$dir" brief writer:family --body "Repair the family pages." >/dev/null 2>&1
    ledger "$dir" snapshot writer:family p1.md p2.md >/dev/null 2>&1
    ledger "$dir" dispatch writer:family >/dev/null 2>&1
    token=$(token_of "$dir" writer:family)
    emit_return "$dir" writer:family "$token" '{"examined":[{"path":"p1.md","how":"full","receipt":"one"},{"path":"p2.md","how":"full","receipt":"two"}],"own_authority":[{"text":"Repaired p3.md under the family authority","page":"p3.md"}]}'
    printf 'one changed\n' > "$dir/p1.md"
    printf 'two changed\n' > "$dir/p2.md"
    printf 'three changed\n' > "$dir/p3.md"
    printf 'four changed\n' > "$dir/p4.md"
    ledger "$dir" accept writer:family >/dev/null 2>&1
    ledger "$dir" diff >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
attr = {c.get("path"): c.get("attribution") for c in run.get("changes", [])}
expected = {
    "p1.md": "writer:family",
    "p2.md": "writer:family",
    "p3.md": "writer:family",
    "p4.md": "orchestrator",
}
sys.exit(0 if all(attr.get(k) == v for k, v in expected.items()) else 1)
PY
    then
        ok "a family writer's own_authority page attributes to it and an unnamed page stays orchestrator"
    else
        bad "a family writer's own_authority page attributes to it and an unnamed page stays orchestrator"
    fi

    dir="$base/repair-row"
    setup_repo "$dir"
    ledger "$dir" init --unit repair:a --unit-path repair:a=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief repair:a --body "Repair a.txt." --kind repair --target a.txt >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    ledger "$dir" diff >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
attr = {c.get("path"): c.get("attribution") for c in run.get("changes", [])}
sys.exit(0 if attr.get("a.txt") == "repair:a" else 1)
PY
    then
        ok "a repair row alone at a changed path attributes the change to the repair row"
    else
        bad "a repair row alone at a changed path attributes the change to the repair row"
    fi
}

scenario_outside_source() {
    base="$1"

    dir="$base/no-writer"
    setup_repo "$dir"
    printf 'c\n' > "$dir/c.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "add c"
    ledger "$dir" init >/dev/null 2>&1
    printf 'c changed\n' > "$dir/c.txt"
    ledger "$dir" diff >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
attr = {c.get("path"): c.get("attribution") for c in run.get("changes", [])}
sys.exit(0 if attr.get("c.txt") == "orchestrator" else 1)
PY
    then
        ok "an unowned changed path attributes to orchestrator before an outside-source disposition"
    else
        bad "an unowned changed path attributes to orchestrator before an outside-source disposition"
    fi
    ledger "$dir" dispose --path c.txt --outside-source 'concurrent edit' >/dev/null 2>&1
    ledger "$dir" diff >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
attr = {c.get("path"): c.get("attribution") for c in run.get("changes", [])}
sys.exit(0 if attr.get("c.txt") == "outside source" else 1)
PY
    then
        ok "an outside-source disposition attributes an unowned changed path to outside source"
    else
        bad "an outside-source disposition attributes an unowned changed path to outside source"
    fi
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/report.md"
    printf '\n# Report\n\nRun closed.\n' >> "$dir/.agent_spinner/report.md"
    if ledger "$dir" close >/dev/null 2>&1; then
        ok "close exits 0 with an outside-source change covered"
    else
        bad "close exits 0 with an outside-source change covered"
    fi

    dir="$base/writer-priority"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    ledger "$dir" diff >/dev/null 2>&1
    ledger "$dir" dispose --path a.txt --outside-source 'external process' >/dev/null 2>&1
    ledger "$dir" diff >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
attr = {c.get("path"): c.get("attribution") for c in run.get("changes", [])}
sys.exit(0 if attr.get("a.txt") == "produce:a" else 1)
PY
    then
        ok "a writing row keeps its attribution over an outside-source disposition on its path"
    else
        bad "a writing row keeps its attribution over an outside-source disposition on its path"
    fi

    dir="$base/writer-check"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    ledger "$dir" dispose --path a.txt --outside-source 'external process' >/dev/null 2>&1
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    if grep -q '^check:a.txt' "$dir/.agent_spinner/roster.tsv"; then
        ok "diff --add-checks keeps check:a.txt for a writing-row path with an outside-source disposition"
    else
        bad "diff --add-checks keeps check:a.txt for a writing-row path with an outside-source disposition"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
found = [
    r
    for r in records
    if r.get("type") == "check"
    and r.get("label") == "check:a.txt"
    and r.get("path") == "a.txt"
]
sys.exit(0 if found else 1)
PY
    then
        ok "diff --add-checks records a check record for a writing-row path with an outside-source disposition"
    else
        bad "diff --add-checks records a check record for a writing-row path with an outside-source disposition"
    fi
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 3: changed path a.txt' "$dir/.agent_spinner/close.out"; then
        ok "close --stopped refuses a writing-row path under condition 3 despite an outside-source disposition"
    else
        bad "close --stopped refuses a writing-row path under condition 3 despite an outside-source disposition (rc=$rc)"
    fi

    dir="$base/writer-check-accepted"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit-path produce:a=a.txt >/dev/null 2>&1
    printf 'alpha\nbeta\ndelta\n' > "$dir/a.txt"
    ledger "$dir" dispose --path a.txt --outside-source 'external process' >/dev/null 2>&1
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    ledger "$dir" brief check:a.txt --body "Check a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:a.txt >/dev/null 2>&1
    token=$(token_of "$dir" check:a.txt)
    emit_return "$dir" check:a.txt "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"delta"}]}'
    ledger "$dir" accept check:a.txt >/dev/null 2>&1
    if ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1; then
        ok "close --stopped accepts a writing-row path once its check is accepted despite an outside-source disposition"
    else
        bad "close --stopped accepts a writing-row path once its check is accepted despite an outside-source disposition"
    fi

    dir="$base/stray"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a >/dev/null 2>&1
    printf 'stray\n' > "$dir/stray.txt"
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && grep -q 'condition 5: tree guard sees stray.txt with no disposition' "$dir/.agent_spinner/close.out"; then
        ok "a stray path refuses condition 5 before any outside-source disposition"
    else
        bad "a stray path refuses condition 5 before any outside-source disposition (rc=$rc)"
    fi
    ledger "$dir" dispose --path stray.txt --outside-source 'external process' >/dev/null 2>&1
    out=$(ledger "$dir" status 2>&1)
    block=$(printf '%s\n' "$out" | sed -n '/^stray paths:$/,/^resume:$/p')
    if printf '%s\n' "$block" | grep -qx '  none' && ! printf '%s\n' "$block" | grep -q 'stray.txt'; then
        ok "status omits a stray path carrying an outside-source disposition"
    else
        bad "status omits a stray path carrying an outside-source disposition"
    fi
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close2.out" 2>&1
    rc=$?
    if [ "$rc" -eq 0 ] && ! grep -q 'condition 5' "$dir/.agent_spinner/close2.out"; then
        ok "close --stopped exits 0 with no condition 5 entry for an outside-source stray path"
    else
        bad "close --stopped exits 0 with no condition 5 entry for an outside-source stray path (rc=$rc)"
    fi

    dir="$base/refusals"
    setup_repo "$dir"
    ledger "$dir" init >/dev/null 2>&1
    if ledger "$dir" dispose --outside-source reason >/dev/null 2>&1; then
        bad "outside-source without --path is refused"
    else
        ok "outside-source without --path is refused"
    fi
    if ledger "$dir" dispose --path c.txt --outside-source '' >/dev/null 2>&1; then
        bad "outside-source with an empty reason is refused"
    else
        ok "outside-source with an empty reason is refused"
    fi
    if ledger "$dir" dispose --path c.txt --outside-source reason --routed gate >/dev/null 2>&1; then
        bad "outside-source combined with --routed is refused"
    else
        ok "outside-source combined with --routed is refused"
    fi
    if ledger "$dir" dispose --path c.txt --outside-source reason --open-fork f --issue i --question q >/dev/null 2>&1; then
        bad "outside-source combined with --open-fork is refused"
    else
        ok "outside-source combined with --open-fork is refused"
    fi
    if grep -q '"outside_source"' "$dir/.agent_spinner/ledger.jsonl" 2>/dev/null; then
        bad "outside-source refusals write no disposition record"
    else
        ok "outside-source refusals write no disposition record"
    fi

    dir="$base/add-checks-skip"
    setup_repo "$dir"
    printf 'c\n' > "$dir/c.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "add c"
    ledger "$dir" init >/dev/null 2>&1
    printf 'c changed\n' > "$dir/c.txt"
    ledger "$dir" dispose --path c.txt --outside-source 'concurrent edit' >/dev/null 2>&1
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    if grep -q '^check:c.txt' "$dir/.agent_spinner/roster.tsv" 2>/dev/null; then
        bad "diff --add-checks adds no check row for an outside-source unowned path"
    else
        ok "diff --add-checks adds no check row for an outside-source unowned path"
    fi
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
for change in run.get("changes", []):
    if change.get("path") == "c.txt":
        sys.exit(0 if change.get("checks") == [] else 1)
sys.exit(1)
PY
    then
        ok "diff --add-checks leaves checks empty for an outside-source unowned path"
    else
        bad "diff --add-checks leaves checks empty for an outside-source unowned path"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
if any(r.get("type") == "check" and r.get("path") == "c.txt" for r in records):
    raise SystemExit(1)
PY
    then
        ok "diff --add-checks records no check record for an outside-source unowned path"
    else
        bad "diff --add-checks records no check record for an outside-source unowned path"
    fi
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 0 ] && ! grep -q 'condition 1' "$dir/.agent_spinner/close.out"; then
        ok "close --stopped exits 0 with no condition 1 entry for an outside-source unowned path"
    else
        bad "close --stopped exits 0 with no condition 1 entry for an outside-source unowned path (rc=$rc)"
    fi

    dir="$base/add-checks-default"
    setup_repo "$dir"
    printf 'c\n' > "$dir/c.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "add c"
    ledger "$dir" init >/dev/null 2>&1
    printf 'c changed\n' > "$dir/c.txt"
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    if grep -q '^check:c.txt' "$dir/.agent_spinner/roster.tsv" && grep -q '"type": "check"' "$dir/.agent_spinner/ledger.jsonl"; then
        ok "diff --add-checks still adds a check row for an undisposed changed path"
    else
        bad "diff --add-checks still adds a check row for an undisposed changed path"
    fi

    proto="$REPO_ROOT/plugins/ai_dev/skills/agent_spinner/references/run-protocol.md"
    checks_doc="$REPO_ROOT/plugins/ai_dev/skills/agent_spinner/references/checks.md"
    if "$PY" - "$proto" "$checks_doc" <<'PY'
import re
import sys

text = open(sys.argv[1]).read()
checks_text = open(sys.argv[2]).read()
dispose = re.search(r"### `dispose`.*?(?=\n### )", text, re.S)
diff = re.search(r"### `diff`.*?(?=\n### )", text, re.S)
close = re.search(r"### `close`.*?(?=\n### )", text, re.S)
if not (dispose and diff and close):
    raise SystemExit(1)
cond3 = re.search(r"^3\. .*?(?=^4\.)", close.group(0), re.M | re.S)
cond5 = re.search(r"^5\. .*?(?=^6\.)", close.group(0), re.M | re.S)
c1 = re.search(r"## C1\..*?(?=\n## C2\.)", checks_text, re.S)
ok = (
    "--path PATH" in dispose.group(0)
    and "--outside-source REASON" in dispose.group(0)
    and "outside source" in diff.group(0)
    and cond3 is not None
    and cond5 is not None
    and "outside-source path disposition" in cond3.group(0)
    and "outside-source path disposition" in cond5.group(0)
    and c1 is not None
    and "outside-source disposition" in c1.group(0)
)
sys.exit(0 if ok else 1)
PY
    then
        ok "run-protocol and checks.md document the outside-source path disposition"
    else
        bad "run-protocol and checks.md document the outside-source path disposition"
    fi
}

# Grouped check rows: one check row over a homogeneous class of changed paths.
scenario_grouped_checks() {
    base="$1"

    # Acceptance 1 and 2: one grouped row, one ledger record carrying paths,
    # per-path row for the outside path, snapshot receipts, classification with
    # narrowing, and a clean close with checks 1.
    dir="$base/group-close"
    setup_repo "$dir"
    printf 'delta\n' > "$dir/c.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "third changed path"
    ledger "$dir" init --bound 60 >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    printf 'gamma\ndelta\n' > "$dir/b.txt"
    printf 'delta\nepsilon\n' > "$dir/c.txt"
    if ledger "$dir" diff --add-checks --group pair=a.txt,b.txt >/dev/null 2>&1; then
        ok "diff --add-checks accepts a grouped check definition"
    else
        bad "diff --add-checks accepts a grouped check definition"
    fi
    if "$PY" - "$dir/.agent_spinner/roster.tsv" <<'PY'
import sys

rows = [line.rstrip("\n").split("\t") for line in open(sys.argv[1]) if line.strip()]
pair = [r for r in rows if r[0] == "check:pair"]
if len(pair) != 1:
    raise SystemExit("check:pair row count is %d" % len(pair))
r = pair[0]
if r[2] != "check" or r[3] != "pair" or r[4] != "" or r[5] != "check":
    raise SystemExit("bad grouped row: %r" % r)
labels = [r[0] for r in rows]
if "check:a.txt" in labels or "check:b.txt" in labels:
    raise SystemExit("grouped path kept a per-path check row")
if "check:c.txt" not in labels:
    raise SystemExit("outside path lost its per-path check row")
PY
    then
        ok "a grouped row carries kind check, an empty path, and no per-path rows for covered paths"
    else
        bad "a grouped row carries kind check, an empty path, and no per-path rows for covered paths"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
pair = [
    rec for rec in records
    if rec.get("type") == "check" and rec.get("label") == "check:pair"
]
if len(pair) != 1:
    raise SystemExit("check:pair record count is %d" % len(pair))
if pair[0].get("paths") != ["a.txt", "b.txt"]:
    raise SystemExit("bad grouped check paths: %r" % pair[0].get("paths"))
PY
    then
        ok "one ledger check record carries the ordered covered-path list"
    else
        bad "one ledger check record carries the ordered covered-path list"
    fi
    if "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

run = json.load(open(sys.argv[1]))
changes = {c.get("path"): c for c in run.get("changes", [])}
if "check:pair" not in changes.get("a.txt", {}).get("checks", []):
    raise SystemExit("a.txt does not name check:pair")
if "check:pair" not in changes.get("b.txt", {}).get("checks", []):
    raise SystemExit("b.txt does not name check:pair")
if "check:c.txt" not in changes.get("c.txt", {}).get("checks", []):
    raise SystemExit("c.txt does not name check:c.txt")
if "check:pair" in changes.get("c.txt", {}).get("checks", []):
    raise SystemExit("c.txt wrongly names check:pair")
PY
    then
        ok "the grouped label attaches to each covered change and c.txt keeps its own check"
    else
        bad "the grouped label attaches to each covered change and c.txt keeps its own check"
    fi

    ledger "$dir" snapshot check:pair a.txt b.txt >/dev/null 2>&1
    check "snapshot records a.txt under snapshots/inputs/check:pair" \
        test -f "$dir/.agent_spinner/snapshots/inputs/check:pair/a.txt"
    check "snapshot records b.txt under snapshots/inputs/check:pair" \
        test -f "$dir/.agent_spinner/snapshots/inputs/check:pair/b.txt"
    ledger "$dir" brief check:pair --checker --body "Check the grouped pair. Diffs: diffs/a.txt.diff and diffs/b.txt.diff. Snapshot copies: snapshots/inputs/check:pair/a.txt and snapshots/inputs/check:pair/b.txt." >/dev/null 2>&1
    if "$PY" - "$dir" <<'PY'
import json
import os
import sys

root = sys.argv[1]
brief = open(os.path.join(root, ".agent_spinner", "briefs", "check:pair.txt")).read()
for token in (
    "diffs/a.txt.diff",
    "diffs/b.txt.diff",
    "snapshots/inputs/check:pair/a.txt",
    "snapshots/inputs/check:pair/b.txt",
):
    if token not in brief:
        raise SystemExit("brief misses %s" % token)
rows = {}
for line in open(os.path.join(root, ".agent_spinner", "roster.tsv")):
    parts = line.rstrip("\n").split("\t")
    rows[parts[0]] = parts
versions = json.loads(rows["check:pair"][9] or "{}")
if "target" in versions or "target_path" in versions:
    raise SystemExit("grouped brief recorded a single target: %r" % versions)
PY
    then
        ok "the grouped brief names each covered path's diff and snapshot copy with no single target"
    else
        bad "the grouped brief names each covered path's diff and snapshot copy with no single target"
    fi

    ledger "$dir" close > "$dir/.agent_spinner/before-close.out" 2>&1
    if grep -q 'condition 3: changed path a.txt' "$dir/.agent_spinner/before-close.out" && grep -q 'condition 3: changed path b.txt' "$dir/.agent_spinner/before-close.out"; then
        ok "an unaccepted grouped row covers none of its paths under condition 3"
    else
        bad "an unaccepted grouped row covers none of its paths under condition 3"
    fi

    ledger "$dir" dispatch check:pair >/dev/null 2>&1
    token=$(token_of "$dir" check:pair)
    # Rewrite the live a.txt so only the recorded snapshot copy carries the
    # receipt the grouped return cites.
    printf 'live-rewrite\n' > "$dir/a.txt"
    emit_return "$dir" check:pair "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"gamma"},{"path":"b.txt","how":"full","receipt":"delta"}]}'
    if ledger "$dir" accept check:pair >/dev/null 2>&1; then
        ok "a valid grouped return finds each examined path's receipt in its snapshot copy"
    else
        bad "a valid grouped return finds each examined path's receipt in its snapshot copy"
    fi
    ledger "$dir" brief check:c.txt --body "Check c.txt." --target c.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:c.txt >/dev/null 2>&1
    ledger "$dir" accept check:c.txt --stdin --classify 'sampled out; grouped row covers the pair' < /dev/null >/dev/null 2>&1
    ledger "$dir" dispose --narrowing 'sampled out; grouped row covers the pair' --drops check:c.txt >/dev/null 2>&1
    gate=$(last_narrowing_gate "$dir")
    ledger "$dir" close > "$dir/.agent_spinner/close-gated.out" 2>&1
    rc=$?
    if [ "$rc" -eq 3 ] && [ -n "$gate" ] && grep -q "condition 6: user gate $gate has no answered record" "$dir/.agent_spinner/close-gated.out"; then
        ok "a narrowing that drops the grouped scenario's classified check opens a user gate"
    else
        bad "a narrowing that drops the grouped scenario's classified check opens a user gate (rc=$rc)"
    fi
    ledger "$dir" dispose --gate "$gate" --answered 'approved sampled-out check' >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/report.md"
    ledger "$dir" close > "$dir/.agent_spinner/close.out" 2>&1
    rc=$?
    if [ "$rc" -eq 0 ] && grep -q '^checks 1$' "$dir/.agent_spinner/close.out"; then
        ok "close exits 0 and prints checks 1 with an accepted grouped row and a narrowed classified row"
    else
        bad "close exits 0 and prints checks 1 with an accepted grouped row and a narrowed classified row (rc=$rc)"
    fi

    # Acceptance 3: an accepted grouped row covering a.txt stops produce:a
    # counting toward wave_size 1.
    dir="$base/wave"
    setup_repo "$dir"
    printf 'delta\n' > "$dir/c.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "third changed path"
    ledger "$dir" init --unit produce:a --unit produce:c --unit-path produce:a=a.txt --unit-path produce:c=c.txt --wave 1 --bound 60 >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    printf 'gamma\ndelta\n' > "$dir/b.txt"
    printf 'delta\nepsilon\n' > "$dir/c.txt"
    ledger "$dir" brief produce:a --body "Write a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" brief produce:c --body "Write c.txt." --target c.txt >/dev/null 2>&1
    ledger "$dir" diff --add-checks --group pair=a.txt,b.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"gamma"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" dispatch produce:c > "$dir/.agent_spinner/wave-refused.out" 2>&1
    rc=$?
    if [ "$rc" -ne 0 ] && grep -q 'wave size 1 reached' "$dir/.agent_spinner/wave-refused.out"; then
        ok "an unaccepted grouped row leaves produce:a counting toward wave_size"
    else
        bad "an unaccepted grouped row leaves produce:a counting toward wave_size (rc=$rc)"
    fi
    ledger "$dir" snapshot check:pair a.txt b.txt >/dev/null 2>&1
    ledger "$dir" brief check:pair --checker --body "Check the grouped pair. Diffs: diffs/a.txt.diff and diffs/b.txt.diff. Snapshot copies: snapshots/inputs/check:pair/a.txt and snapshots/inputs/check:pair/b.txt." >/dev/null 2>&1
    ledger "$dir" dispatch check:pair >/dev/null 2>&1
    token=$(token_of "$dir" check:pair)
    emit_return "$dir" check:pair "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"gamma"},{"path":"b.txt","how":"full","receipt":"delta"}]}'
    ledger "$dir" accept check:pair >/dev/null 2>&1
    if ledger "$dir" dispatch produce:c >/dev/null 2>&1; then
        ok "an accepted grouped row covering a.txt admits the next writer at wave_size 1"
    else
        bad "an accepted grouped row covering a.txt admits the next writer at wave_size 1"
    fi

    # Acceptance 4: idempotent grouped diff and stopped dropped_check naming.
    dir="$base/idempotent"
    setup_repo "$dir"
    ledger "$dir" init --bound 60 >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    printf 'gamma\ndelta\n' > "$dir/b.txt"
    ledger "$dir" diff --add-checks --group pair=a.txt,b.txt >/dev/null 2>&1
    if ledger "$dir" diff --add-checks --group pair=a.txt,b.txt >/dev/null 2>&1 \
        && ledger "$dir" diff --add-checks >/dev/null 2>&1; then
        ok "re-running a grouped diff and a plain diff --add-checks exit 0"
    else
        bad "re-running a grouped diff and a plain diff --add-checks exit 0"
    fi
    if ledger "$dir" diff --add-checks --group pair=b.txt,a.txt >/dev/null 2>&1; then
        ok "re-running a grouped diff with the same paths in a different order exits 0"
    else
        bad "re-running a grouped diff with the same paths in a different order exits 0"
    fi
    if "$PY" - "$dir" <<'PY'
import json
import os
import sys

root = sys.argv[1]
run_dir = os.path.join(root, ".agent_spinner")
rows = [line.rstrip("\n").split("\t") for line in open(os.path.join(run_dir, "roster.tsv")) if line.strip()]
pair = [r for r in rows if r[0] == "check:pair"]
if len(pair) != 1:
    raise SystemExit("check:pair roster rows: %d" % len(pair))
labels = [r[0] for r in rows]
if "check:a.txt" in labels or "check:b.txt" in labels:
    raise SystemExit("per-path check row appeared on re-run")
records = [json.loads(line) for line in open(os.path.join(run_dir, "ledger.jsonl")) if line.strip()]
pair_records = [
    rec for rec in records
    if rec.get("type") == "check" and rec.get("label") == "check:pair"
]
if len(pair_records) != 1:
    raise SystemExit("check:pair ledger records: %d" % len(pair_records))
if pair_records[0].get("paths") != ["a.txt", "b.txt"]:
    raise SystemExit("bad paths after re-run: %r" % pair_records[0].get("paths"))
run = json.load(open(os.path.join(run_dir, "run.json")))
changes = {c.get("path"): c for c in run.get("changes", [])}
for path in ("a.txt", "b.txt"):
    if "check:pair" not in changes.get(path, {}).get("checks", []):
        raise SystemExit("%s lost check:pair" % path)
PY
    then
        ok "re-running a grouped diff keeps one row, one record, and both change mappings"
    else
        bad "re-running a grouped diff keeps one row, one record, and both change mappings"
    fi
    ledger "$dir" close --stopped > "$dir/.agent_spinner/close.out" 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
for path in ("a.txt", "b.txt"):
    found = [
        rec for rec in records
        if rec.get("type") == "stopped"
        and rec.get("path") == path
        and not rec.get("label")
    ]
    if len(found) != 1:
        raise SystemExit("%s path stopped records: %d" % (path, len(found)))
    if "check:pair" not in (found[0].get("dropped_check") or []):
        raise SystemExit("%s dropped_check misses check:pair: %r" % (path, found[0].get("dropped_check")))
PY
    then
        ok "close --stopped names check:pair in each covered path's dropped_check"
    else
        bad "close --stopped names check:pair in each covered path's dropped_check"
    fi

    # Acceptance 5: refusals leave roster, ledger, and run.json unchanged.
    assert_group_refused() {
        rdir="$1"
        rlabel="$2"
        shift 2
        cp "$rdir/.agent_spinner/roster.tsv" "$rdir/.agent_spinner/scratch/roster.before"
        cp "$rdir/.agent_spinner/ledger.jsonl" "$rdir/.agent_spinner/scratch/ledger.before"
        cp "$rdir/.agent_spinner/run.json" "$rdir/.agent_spinner/scratch/run.before"
        if ledger "$rdir" "$@" >/dev/null 2>&1; then
            bad "$rlabel exits non-zero"
            return
        fi
        if cmp -s "$rdir/.agent_spinner/roster.tsv" "$rdir/.agent_spinner/scratch/roster.before" \
            && cmp -s "$rdir/.agent_spinner/ledger.jsonl" "$rdir/.agent_spinner/scratch/ledger.before" \
            && cmp -s "$rdir/.agent_spinner/run.json" "$rdir/.agent_spinner/scratch/run.before"; then
            ok "$rlabel is refused leaving roster, ledger, and run.json unchanged"
        else
            bad "$rlabel is refused leaving roster, ledger, and run.json unchanged"
        fi
    }

    dir="$base/refusals"
    setup_repo "$dir"
    printf 'delta\n' > "$dir/c.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "third changed path"
    ledger "$dir" init --bound 60 >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    printf 'gamma\ndelta\n' > "$dir/b.txt"
    printf 'delta\nepsilon\n' > "$dir/c.txt"
    ledger "$dir" diff >/dev/null 2>&1
    assert_group_refused "$dir" "a group naming an unknown path" diff --add-checks --group pair=a.txt,missing.txt
    assert_group_refused "$dir" "a path named in two groups" diff --add-checks --group g1=a.txt --group g2=a.txt
    assert_group_refused "$dir" "two group names that slugify alike" diff --add-checks --group 'pair one=a.txt' --group pair-one=b.txt
    assert_group_refused "$dir" "a group slug equal to a changed path's slug" diff --add-checks --group c.txt=a.txt
    assert_group_refused "$dir" "--group without --add-checks" diff --group pair=a.txt

    dir="$base/refuse-existing"
    setup_repo "$dir"
    ledger "$dir" init --bound 60 >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    printf 'gamma\ndelta\n' > "$dir/b.txt"
    ledger "$dir" diff --add-checks >/dev/null 2>&1
    assert_group_refused "$dir" "a group covering a path with an existing per-path check row" diff --add-checks --group pair=a.txt,b.txt

    dir="$base/refuse-existing-group"
    setup_repo "$dir"
    ledger "$dir" init --bound 60 >/dev/null 2>&1
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    printf 'gamma\ndelta\n' > "$dir/b.txt"
    ledger "$dir" diff --add-checks --group pair=a.txt,b.txt >/dev/null 2>&1
    assert_group_refused "$dir" "a path already covered by another grouped check row" diff --add-checks --group other=a.txt,b.txt
    printf 'collide\n' > "$dir/pair"
    assert_group_refused "$dir" "a changed path whose slug matches an existing grouped check row" diff --add-checks
    rm -f "$dir/pair"
    printf 'new\n' > "$dir/c.txt"
    assert_group_refused "$dir" "a group that changes an existing grouped row's covered paths" diff --add-checks --group pair=a.txt,b.txt,c.txt
}

scenario_examined_absolute_paths() {
    base="$1"

    # A live in-root file outside the snapshot and baseline trees: an absolute
    # examined path normalizes to a root-relative path with no recorded copy and
    # is refused for having no recorded input version, not accepted from the
    # live file.
    dir="$base/live-absolute"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read live.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    printf 'live bytes\n' > "$dir/live.txt"
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" "{\"examined\":[{\"path\":\"$dir/live.txt\",\"how\":\"full\",\"receipt\":\"live bytes\"}]}"
    out=$(ledger "$dir" accept check:r 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "no recorded input version"; then
        ok "an absolute live in-root examined path with no recorded copy is refused for having no recorded input version"
    else
        bad "an absolute live in-root examined path with no recorded copy is refused for having no recorded input version (rc=$rc)"
    fi
    check "the live-file refusal names the examined path" grep -Fq "live.txt" <<< "$out"

    # An absolute examined path outside the working root normalizes to a ../
    # path and is refused as outside the recorded input tree, naming the path.
    sandbox="$(mktemp -d "${TMPDIR:-/tmp}/ledger-examined-outside.XXXXXX")"
    dir="$sandbox/a/b/c/repo"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read outside.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    outside="$sandbox/outside.txt"
    printf 'outside bytes\n' > "$outside"
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" "{\"examined\":[{\"path\":\"$outside\",\"how\":\"full\",\"receipt\":\"outside bytes\"}]}"
    out=$(ledger "$dir" accept check:r 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "outside the recorded input tree"; then
        ok "an absolute examined path outside the working root is refused as outside the recorded input tree"
    else
        bad "an absolute examined path outside the working root is refused as outside the recorded input tree (rc=$rc)"
    fi
    check "the outside-tree refusal names the examined path" grep -Fq "outside.txt" <<< "$out"
    rm -rf "$sandbox"

    # A relative examined path backed by a snapshot copy is accepted.
    dir="$base/relative-snapshot"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "a relative examined path backed by a snapshot copy is accepted"
    else
        bad "a relative examined path backed by a snapshot copy is accepted"
    fi

    # An absolute in-root examined path normalizes to its root-relative form and
    # is accepted when a snapshot copy exists.
    dir="$base/absolute-snapshot"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" "{\"examined\":[{\"path\":\"$dir/a.txt\",\"how\":\"full\",\"receipt\":\"alpha\"}]}"
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "an absolute in-root examined path with a snapshot copy normalizes and is accepted"
    else
        bad "an absolute in-root examined path with a snapshot copy normalizes and is accepted"
    fi

    # An absolute in-root examined path with no recorded copy is refused rather
    # than falling back to the live working-tree file.
    dir="$base/absolute-no-copy"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" "{\"examined\":[{\"path\":\"$dir/a.txt\",\"how\":\"full\",\"receipt\":\"alpha\"}]}"
    out=$(ledger "$dir" accept check:r 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "no recorded input version"; then
        ok "an absolute in-root examined path with no recorded copy is refused rather than read from the live file"
    else
        bad "an absolute in-root examined path with no recorded copy is refused rather than read from the live file (rc=$rc)"
    fi

    # An absolute in-root examined path covers its root-relative obligation.
    dir="$base/absolute-obligation"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader --obligation a.txt >/dev/null 2>&1
    ledger "$dir" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" "{\"examined\":[{\"path\":\"$dir/a.txt\",\"how\":\"full\",\"receipt\":\"alpha\"}]}"
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "an absolute in-root examined path covers its root-relative obligation"
    else
        bad "an absolute in-root examined path covers its root-relative obligation"
    fi

    checks_doc="$REPO_ROOT/plugins/ai_dev/skills/agent_spinner/references/checks.md"
    proto="$REPO_ROOT/plugins/ai_dev/skills/agent_spinner/references/run-protocol.md"
    if "$PY" - "$checks_doc" "$proto" <<'PY'
import re
import sys

def collapse(text):
    return re.sub(r"\s+", " ", text)

checks_text = open(sys.argv[1]).read()
proto_text = open(sys.argv[2]).read()
c8 = re.search(r"## C8\..*?(?=\n## C9\.)", checks_text, re.S)
examined = re.search(r"^- `examined` is a list.*?(?=\n- |\n\n)", proto_text, re.M | re.S)
rejections = re.search(
    r"`accept` applies every rejection rule.*?A blind row returning the withheld text it must not see\.",
    proto_text,
    re.S,
)
c8_text = collapse(c8.group(0)) if c8 else ""
examined_text = collapse(examined.group(0)) if examined else ""
rejections_text = collapse(rejections.group(0)) if rejections else ""
ok = (
    "norm_path" in c8_text
    and "outside the recorded input tree" in c8_text
    and "never against the live file" in c8_text
    and "norm_path" in examined_text
    and "recorded input copy" in examined_text
    and "outside the recorded input tree" in examined_text
    and "outside the working root's recorded input tree" in rejections_text
)
sys.exit(0 if ok else 1)
PY
    then
        ok "checks.md C8 and run-protocol document the normalized examined-path rule and the outside-tree refusal"
    else
        bad "checks.md C8 and run-protocol document the normalized examined-path rule and the outside-tree refusal"
    fi

    # The rendered absolute snapshot-copy path a relayed brief names as a
    # materialized input is accepted as the recorded copy directly.
    dir="$base/absolute-copy-path"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit check:c --unit-path produce:a=a.txt --unit-path check:c=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "Read a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    token=$(token_of "$dir" produce:a)
    emit_return "$dir" produce:a "$token" '{"examined":[{"path":"a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept produce:a >/dev/null 2>&1
    ledger "$dir" brief check:c --body "Check produce:a." --target a.txt --kind reader --relay produce:a >/dev/null 2>&1
    ledger "$dir" dispatch check:c >/dev/null 2>&1
    copy_path="$dir/.agent_spinner/snapshots/inputs/check:c/returns/produce:a.md"
    token=$(token_of "$dir" check:c)
    emit_return "$dir" check:c "$token" "{\"examined\":[{\"path\":\"$copy_path\",\"how\":\"full\",\"receipt\":\"Return for produce:a.\"}]}"
    if ledger "$dir" accept check:c >/dev/null 2>&1; then
        ok "an examined path at the rendered absolute snapshot-copy path is accepted as the recorded copy"
    else
        bad "an examined path at the rendered absolute snapshot-copy path is accepted as the recorded copy"
    fi
}

scenario_snapshot_copy_paths() {
    base="$1"

    # A relative snapshot-copy examined path maps to the original file and the
    # coverage record stores that original path.
    dir="$base/relative"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:r/a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "a relative snapshot-copy examined path is accepted"
    else
        bad "a relative snapshot-copy examined path is accepted"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
examined = [rec for rec in records if rec.get("type") == "examined"][-1]
entries = examined.get("entries") or []
sys.exit(0 if entries == [{"path": "a.txt", "how": "full"}] else 1)
PY
    then
        ok "accept records the original path for a relative snapshot copy"
    else
        bad "accept records the original path for a relative snapshot copy"
    fi

    # An absolute snapshot-copy examined path maps to the same original path.
    dir="$base/absolute"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" "{\"examined\":[{\"path\":\"$dir/.agent_spinner/snapshots/inputs/check:r/a.txt\",\"how\":\"full\",\"receipt\":\"alpha\"}]}"
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "an absolute snapshot-copy examined path is accepted"
    else
        bad "an absolute snapshot-copy examined path is accepted"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
examined = [rec for rec in records if rec.get("type") == "examined"][-1]
entries = examined.get("entries") or []
sys.exit(0 if entries == [{"path": "a.txt", "how": "full"}] else 1)
PY
    then
        ok "accept records the original path for an absolute snapshot copy"
    else
        bad "accept records the original path for an absolute snapshot copy"
    fi

    # A snapshot-copy examined path covers the obligation its original path names.
    dir="$base/obligation"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader --obligation a.txt >/dev/null 2>&1
    ledger "$dir" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:r/a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "a snapshot-copy examined path covers the obligation its original path names"
    else
        bad "a snapshot-copy examined path covers the obligation its original path names"
    fi

    # A baseline input copy maps to the original path for a writer row too.
    dir="$base/baseline"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:w --unit-path produce:w=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:w --body "Write a.txt." --target a.txt >/dev/null 2>&1
    ledger "$dir" dispatch produce:w >/dev/null 2>&1
    token=$(token_of "$dir" produce:w)
    emit_return "$dir" produce:w "$token" '{"examined":[{"path":".agent_spinner/baseline/inputs/produce:w/a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir" accept produce:w >/dev/null 2>&1; then
        ok "a baseline input-copy examined path is accepted as the original file"
    else
        bad "a baseline input-copy examined path is accepted as the original file"
    fi

    # A snapshot copy under another label, a receipt missing from the recorded
    # copy, and a path never recorded are all refused.
    dir="$base/refusals"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --unit check:other --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" brief check:other --body "Read b.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir" snapshot check:other b.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:other/b.txt","how":"full","receipt":"gamma"}]}'
    out=$(ledger "$dir" accept check:r 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "no recorded input version"; then
        ok "a snapshot path belonging to another label is refused"
    else
        bad "a snapshot path belonging to another label is refused (rc=$rc)"
    fi
    emit_return "$dir" check:r "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:r/a.txt","how":"full","receipt":"delta"}]}'
    out=$(ledger "$dir" accept check:r 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "missing from the recorded input version"; then
        ok "a snapshot-copy examined path with a receipt absent from the recorded copy is refused"
    else
        bad "a snapshot-copy examined path with a receipt absent from the recorded copy is refused (rc=$rc)"
    fi
    emit_return "$dir" check:r "$token" '{"examined":[{"path":"b.txt","how":"full","receipt":"gamma"}]}'
    out=$(ledger "$dir" accept check:r 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "no recorded input version"; then
        ok "an examined path never recorded is still refused"
    else
        bad "an examined path never recorded is still refused (rc=$rc)"
    fi

    # A copy under a nested roster label belongs to the child label: the parent
    # label may not map it or admit it, while the child label may.
    dir="$base/nested-labels"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --unit 'check:r/sub' --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read b.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" brief 'check:r/sub' --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r b.txt >/dev/null 2>&1
    ledger "$dir" snapshot 'check:r/sub' a.txt >/dev/null 2>&1
    check "the nested label writes its copy under its own directory" \
        test -f "$dir/.agent_spinner/snapshots/inputs/check:r/sub/a.txt"
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:r/sub/a.txt","how":"full","receipt":"alpha"}]}'
    out=$(ledger "$dir" accept check:r 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "no recorded input version"; then
        ok "a snapshot copy under a nested roster label is refused for the parent label"
    else
        bad "a snapshot copy under a nested roster label is refused for the parent label (rc=$rc)"
    fi
    emit_return "$dir" check:r "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:r/b.txt","how":"full","receipt":"gamma"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "the parent label still accepts its own snapshot copy"
    else
        bad "the parent label still accepts its own snapshot copy"
    fi
    ledger "$dir" dispatch 'check:r/sub' >/dev/null 2>&1
    token=$(token_of "$dir" 'check:r/sub')
    mkdir -p "$dir/.agent_spinner/returns/check:r"
    emit_return "$dir" 'check:r/sub' "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:r/sub/a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir" accept 'check:r/sub' >/dev/null 2>&1; then
        ok "the nested label accepts its own snapshot copy"
    else
        bad "the nested label accepts its own snapshot copy"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
examined = [rec for rec in records if rec.get("type") == "examined" and rec.get("label") == "check:r/sub"][-1]
entries = examined.get("entries") or []
sys.exit(0 if entries == [{"path": "a.txt", "how": "full"}] else 1)
PY
    then
        ok "accept records the original path for the nested label's own copy"
    else
        bad "accept records the original path for the nested label's own copy"
    fi
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/snapshots/inputs/check:r/sub/a.txt"}}}
{"kind": "call", "at": "2026-01-01T00:00:01+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/snapshots/inputs/check:r/b.txt"}}}
LOG
    ledger "$dir" accept check:r --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit" and rec.get("label") == "check:r"][-1]
outside = set(audit["outside_reads"])
sys.exit(0 if outside == {".agent_spinner/snapshots/inputs/check:r/sub/a.txt"} else 1)
PY
    then
        ok "a nested label's snapshot copy is not admitted for the parent label"
    else
        bad "a nested label's snapshot copy is not admitted for the parent label"
    fi

    # A parent label's copy of a file whose path begins with the nested label's
    # suffix stays with the parent label, even though the flattened copy path
    # lies under the nested label's directory prefix.
    dir="$base/nested-collision"
    setup_repo "$dir"
    mkdir -p "$dir/sub"
    printf 'alpha-sub\n' > "$dir/sub/a.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "nested path"
    ledger "$dir" init --unit check:r --unit 'check:r/sub' --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read sub/a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" brief 'check:r/sub' --body "Read b.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot check:r sub/a.txt >/dev/null 2>&1
    ledger "$dir" snapshot 'check:r/sub' b.txt >/dev/null 2>&1
    check "the parent label writes its nested-path copy under the child suffix" \
        test -f "$dir/.agent_spinner/snapshots/inputs/check:r/sub/a.txt"
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:r/sub/a.txt","how":"full","receipt":"alpha-sub"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "the parent label accepts its copy of a file under the child suffix"
    else
        bad "the parent label accepts its copy of a file under the child suffix"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
examined = [rec for rec in records if rec.get("type") == "examined" and rec.get("label") == "check:r"][-1]
entries = examined.get("entries") or []
sys.exit(0 if entries == [{"path": "sub/a.txt", "how": "full"}] else 1)
PY
    then
        ok "accept records the nested original path for the parent label's copy"
    else
        bad "accept records the nested original path for the parent label's copy"
    fi
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/snapshots/inputs/check:r/sub/a.txt"}}}
LOG
    ledger "$dir" accept check:r --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
audit = [rec for rec in records if rec.get("type") == "audit" and rec.get("label") == "check:r"][-1]
sys.exit(0 if audit["outside_reads"] == [] else 1)
PY
    then
        ok "the parent label's nested-path copy is admitted for the parent label"
    else
        bad "the parent label's nested-path copy is admitted for the parent label"
    fi
    ledger "$dir" dispatch 'check:r/sub' >/dev/null 2>&1
    token=$(token_of "$dir" 'check:r/sub')
    mkdir -p "$dir/.agent_spinner/returns/check:r"
    emit_return "$dir" 'check:r/sub' "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:r/sub/a.txt","how":"full","receipt":"alpha-sub"}]}'
    out=$(ledger "$dir" accept 'check:r/sub' 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "no recorded input version"; then
        ok "the nested label refuses the parent label's nested-path copy"
    else
        bad "the nested label refuses the parent label's nested-path copy (rc=$rc)"
    fi

    # When both nested labels snapshot paths that flatten to the same copy
    # destination, the label whose copy is on disk owns it, not the longer label.
    dir="$base/nested-snapshot-collision"
    setup_repo "$dir"
    mkdir -p "$dir/sub"
    printf 'alpha-sub\n' > "$dir/sub/a.txt"
    printf 'alpha-root\n' > "$dir/a.txt"
    git -C "$dir" add -A
    git -C "$dir" commit -qm "colliding nested paths"
    ledger "$dir" init --unit check:r --unit 'check:r/sub' --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read sub/a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" brief 'check:r/sub' --body "Read a.txt." --kind reader >/dev/null 2>&1
    ledger "$dir" snapshot 'check:r/sub' a.txt >/dev/null 2>&1
    ledger "$dir" snapshot check:r sub/a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:r/sub/a.txt","how":"full","receipt":"alpha-sub"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "the parent label accepts its copy after colliding snapshot destinations"
    else
        bad "the parent label accepts its copy after colliding snapshot destinations"
    fi
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
examined = [rec for rec in records if rec.get("type") == "examined" and rec.get("label") == "check:r"][-1]
entries = examined.get("entries") or []
sys.exit(0 if entries == [{"path": "sub/a.txt", "how": "full"}] else 1)
PY
    then
        ok "accept records the original path after colliding snapshot destinations"
    else
        bad "accept records the original path after colliding snapshot destinations"
    fi
    ledger "$dir" dispatch 'check:r/sub' >/dev/null 2>&1
    token=$(token_of "$dir" 'check:r/sub')
    mkdir -p "$dir/.agent_spinner/returns/check:r"
    emit_return "$dir" 'check:r/sub' "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:r/sub/a.txt","how":"full","receipt":"alpha-root"}]}'
    out=$(ledger "$dir" accept 'check:r/sub' 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "no recorded input version"; then
        ok "the nested label refuses the parent label's copy after a colliding snapshot"
    else
        bad "the nested label refuses the parent label's copy after a colliding snapshot (rc=$rc)"
    fi

    # An audit log that read the snapshot copy counts the matching examined
    # entry as full-by-tool rather than splitting it from the original path.
    dir="$base/tally"
    setup_repo "$dir"
    ledger "$dir" init --unit check:r --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader --obligation a.txt >/dev/null 2>&1
    ledger "$dir" snapshot check:r a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":".agent_spinner/snapshots/inputs/check:r/a.txt","how":"full","receipt":"alpha"}]}'
    ledger "$dir" accept check:r >/dev/null 2>&1
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/snapshots/inputs/check:r/a.txt"}}}
LOG
    ledger "$dir" accept check:r --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    if grep -q 'coverage-full-by-tool 1' "$dir/.agent_spinner/tally.txt" && grep -q 'coverage-receipt-only 0' "$dir/.agent_spinner/tally.txt"; then
        ok "an audit read of a snapshot copy counts the mapped examined entry as full-by-tool"
    else
        bad "an audit read of a snapshot copy counts the mapped examined entry as full-by-tool"
    fi
}

scenario_baseline_copy_coverage() {
    dir="$1"
    setup_repo "$dir"
    # Dirty a.txt before init so record_baseline writes baseline/copies/a.txt.
    printf 'alpha\nbeta\ngamma\n' > "$dir/a.txt"
    ledger "$dir" init --unit check:r --bound 60 >/dev/null 2>&1
    ledger "$dir" brief check:r --body "Read a.txt." --kind reader --obligation a.txt >/dev/null 2>&1
    ledger "$dir" dispatch check:r >/dev/null 2>&1
    token=$(token_of "$dir" check:r)
    emit_return "$dir" check:r "$token" '{"examined":[{"path":".agent_spinner/baseline/copies/a.txt","how":"full","receipt":"alpha"}]}'
    if ledger "$dir" accept check:r >/dev/null 2>&1; then
        ok "an examined entry naming the baseline copy covers its original obligation"
    else
        bad "an examined entry naming the baseline copy covers its original obligation"
    fi
    write_format_a "$dir/fmt-a.json"
    cat > "$dir/log.jsonl" <<'LOG'
{"kind": "call", "at": "2026-01-01T00:00:00+00:00", "call": {"tool": "reader", "args": {"target": ".agent_spinner/baseline/copies/a.txt"}}}
LOG
    ledger "$dir" accept check:r --log "$dir/log.jsonl" --log-format "$dir/fmt-a.json" >/dev/null 2>&1
    ledger "$dir" close 2>/dev/null | sed -n '/TALLY-BEGIN/,/TALLY-END/p' > "$dir/.agent_spinner/tally.txt"
    if grep -q 'coverage-full-by-tool 1' "$dir/.agent_spinner/tally.txt" && grep -q 'coverage-receipt-only 0' "$dir/.agent_spinner/tally.txt"; then
        ok "an audit read of the baseline copy counts the examined entry as full-by-tool"
    else
        bad "an audit read of the baseline copy counts the examined entry as full-by-tool"
    fi
}

scenario_dispatch_attach() {
    base="$1"

    dir="$base/main"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit check:c --unit repair:r --unit recheck:k --unit-path produce:a=a.txt --unit-path check:c=a.txt --unit-path repair:r=a.txt --unit-path recheck:k=a.txt --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" brief repair:r --body "R" --kind repair --target a.txt >/dev/null 2>&1
    ledger "$dir" brief recheck:k --body "K" --kind recheck --target a.txt >/dev/null 2>&1
    if ledger "$dir" dispatch produce:a >/dev/null 2>&1; then
        ok "a pending briefed row dispatches before its pass"
    else
        bad "a pending briefed row dispatches before its pass"
    fi
    if ledger "$dir" dispatch produce:a --helper-id abc >/dev/null 2>&1; then
        ok "a dispatched row attaches a later helper id"
    else
        bad "a dispatched row attaches a later helper id"
    fi
    row=$(awk -F'\t' '$1=="produce:a"{print $7, $8, $11}' "$dir/.agent_spinner/roster.tsv")
    check "attaching a helper id keeps attempts 1 and records the id" \
        test "$row" = "dispatched 1 abc"
    if "$PY" - "$dir/.agent_spinner/ledger.jsonl" <<'PY'
import json
import sys

records = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
attaches = [
    rec
    for rec in records
    if rec.get("type") == "dispatch_attach"
    and rec.get("label") == "produce:a"
    and rec.get("helper_id") == "abc"
]
sys.exit(0 if len(attaches) == 1 else 1)
PY
    then
        ok "the ledger records the helper-id attach"
    else
        bad "the ledger records the helper-id attach"
    fi

    dispatched_before=$(awk -F'\t' '$1=="produce:a"{print $17}' "$dir/.agent_spinner/roster.tsv")
    out=$(ledger "$dir" dispatch produce:a 2>&1)
    rc=$?
    if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -Fq "dispatch LABEL --helper-id ID"; then
        ok "a plain repeat dispatch on a dispatched row is refused naming dispatch LABEL --helper-id ID"
    else
        bad "a plain repeat dispatch on a dispatched row is refused naming dispatch LABEL --helper-id ID (rc=$rc)"
    fi
    row=$(awk -F'\t' '$1=="produce:a"{print $8, $17}' "$dir/.agent_spinner/roster.tsv")
    check "the plain repeat refusal leaves attempts and dispatched_at unchanged" \
        test "$row" = "1 $dispatched_before"

    out=$(ledger "$dir" dispatch produce:a --helper-id abc 2>&1)
    rc=$?
    attempts=$(awk -F'\t' '$1=="produce:a"{print $8}' "$dir/.agent_spinner/roster.tsv")
    if [ "$rc" -ne 0 ] && [ "$attempts" = 1 ]; then
        ok "a repeat helper id equal to the recorded value leaves attempts 1"
    else
        bad "a repeat helper id equal to the recorded value leaves attempts 1 (rc=$rc attempts=$attempts)"
    fi

    for pair in "model --model M model_req 13" "effort --effort E effort_req 14" "route --route R spawn_route 12"; do
        # shellcheck disable=SC2086  # the tuple is split into name, flag, value, column name, and index on purpose
        set -- $pair
        if ledger "$dir" dispatch produce:a "$2" "$3" >/dev/null 2>&1; then
            ok "dispatch --$1 attaches to the same attempt"
        else
            bad "dispatch --$1 attaches to the same attempt"
        fi
        fields=$(awk -F'\t' '$1=="produce:a"{print $8, $'"$5"'}' "$dir/.agent_spinner/roster.tsv")
        check "dispatch --$1 keeps attempts 1 and records $3 on the roster" \
            test "$fields" = "1 $3"
    done

    ledger "$dir" dispatch repair:r >/dev/null 2>&1
    ledger "$dir" dispatch recheck:k >/dev/null 2>&1
    for label in repair:r recheck:k; do
        if ledger "$dir" dispatch "$label" --helper-id abc >/dev/null 2>&1; then
            ok "a dispatched $label row with its first dispatch record attaches a helper id"
        else
            bad "a dispatched $label row with its first dispatch record attaches a helper id"
        fi
        row=$(awk -F'\t' -v l="$label" '$1==l{print $7, $8, $11}' "$dir/.agent_spinner/roster.tsv")
        check "the $label attach keeps attempts 1 and records the id" \
            test "$row" = "dispatched 1 abc"
    done

    dir="$base/guards"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:a --unit produce:b --unit-path produce:a=a.txt --unit-path produce:b=b.txt --wave 1 --bound 60 >/dev/null 2>&1
    ledger "$dir" brief produce:a --body "A" >/dev/null 2>&1
    ledger "$dir" brief produce:b --body "B" >/dev/null 2>&1
    ledger "$dir" dispatch produce:a >/dev/null 2>&1
    ledger "$dir" dispose --open-gate g1 --question "Proceed?" >/dev/null 2>&1
    "$PY" - "$dir/.agent_spinner/run.json" <<'PY'
import json
import sys

path = sys.argv[1]
data = json.load(open(path))
data["owned_targets"] = [{"path": "a.txt", "family": "task", "gate": "task_audit"}]
open(path, "w").write(json.dumps(data, indent=2, sort_keys=True) + "\n")
PY
    if ledger "$dir" dispatch produce:a --helper-id abc >/dev/null 2>&1; then
        ok "a dispatched writer at the wave cap with an open gate and an owned target attaches its helper id"
    else
        bad "a dispatched writer at the wave cap with an open gate and an owned target attaches its helper id"
    fi
    row=$(awk -F'\t' '$1=="produce:a"{print $8, $11}' "$dir/.agent_spinner/roster.tsv")
    check "the guarded writer attach keeps attempts 1 and records the id" \
        test "$row" = "1 abc"
    if ledger "$dir" dispatch produce:b >/dev/null 2>&1; then
        bad "the wave cap still refuses a fresh writer after the attach"
    else
        ok "the wave cap still refuses a fresh writer after the attach"
    fi

    dir="$base/unreturned"
    setup_repo "$dir"
    ledger "$dir" init --unit produce:u --bound 1 >/dev/null 2>&1
    ledger "$dir" brief produce:u --body "U" >/dev/null 2>&1
    ledger "$dir" dispatch produce:u --helper-id H1 >/dev/null 2>&1
    ledger "$dir" accept produce:u --wait >/dev/null 2>&1
    if ledger "$dir" dispatch produce:u >/dev/null 2>&1; then
        ok "an unreturned row is re-dispatched for its second attempt"
    else
        bad "an unreturned row is re-dispatched for its second attempt"
    fi
    attempts=$(awk -F'\t' '$1=="produce:u"{print $8}' "$dir/.agent_spinner/roster.tsv")
    check "the second-attempt dispatch records attempts 2" test "$attempts" = 2
    if ledger "$dir" dispatch produce:u --helper-id abc >/dev/null 2>&1; then
        ok "a row dispatched for attempt 2 attaches a helper id"
    else
        bad "a row dispatched for attempt 2 attaches a helper id"
    fi
    row=$(awk -F'\t' '$1=="produce:u"{print $7, $8, $11}' "$dir/.agent_spinner/roster.tsv")
    check "the attempt-2 attach keeps attempts 2 and records the id" \
        test "$row" = "dispatched 2 abc"
    if ledger "$dir" dispatch produce:u >/dev/null 2>&1; then
        bad "a plain repeat dispatch on the attempt-2 row is refused"
    else
        ok "a plain repeat dispatch on the attempt-2 row is refused"
    fi
    attempts=$(awk -F'\t' '$1=="produce:u"{print $8}' "$dir/.agent_spinner/roster.tsv")
    check "the refused plain repeat on the attempt-2 row keeps attempts 2" test "$attempts" = 2
}

# --- runner -----------------------------------------------------------------

run_all_scenarios() {
    root="$1"
    mkdir -p "$root"
    scenario_help "$root/help"
    scenario_slugs "$root/slugs"
    scenario_probe "$root/probe"
    scenario_probe_accept_contract "$root/probe-accept-contract"
    scenario_probe_containment "$root/probe-containment"
    scenario_brief_lint "$root/brief-lint"
    scenario_dispatch "$root/dispatch"
    scenario_dispatch_brief_missing "$root/dispatch-brief-missing"
    scenario_dispatch_phase_probe_nonprobe "$root/dispatch-phase-probe-nonprobe"
    scenario_dispatch_brief_unhashed "$root/dispatch-brief-unhashed"
    scenario_dispatch_attach "$root/dispatch-attach"
    scenario_spawn_recording "$root/spawn"
    scenario_rejection "$root/rejection"
    scenario_joins "$root/joins"
    scenario_diff "$root/diff"
    scenario_grouped_checks "$root/grouped-checks"
    scenario_ignored_residue "$root/ignored-residue"
    scenario_ignored_residue_no_change "$root/ignored-residue-no-change"
    scenario_nonrepo_walk "$root/nonrepo"
    scenario_readonly_root "$root/readonly-root"
    scenario_readonly_root_reader "$root/readonly-root-reader"
    scenario_root_relative_inputs "$root/root-relative-inputs"
    scenario_root_every_verb "$root/root-every-verb"
    scenario_input_contracts "$root/input-contracts"
    scenario_small_return "$root/small-return"
    scenario_approved_edits "$root/approved"
    scenario_counters "$root/counters"
    scenario_gate_expect "$root/gate-expect"
    scenario_close_conditions "$root/close"
    scenario_close_writes_tally "$root/close-writes-tally"
    scenario_narrowing_print "$root/narrowing-print"
    scenario_narrowing_gate "$root/narrowing-gate"
    scenario_incident_surfacing "$root/incident-surfacing"
    scenario_attribution_writing_rows "$root/attribution-writing-rows"
    scenario_outside_source "$root/outside-source"
    scenario_run_directory "$root/run-directory"
    scenario_scratch_directory "$root/scratch-directory"
    scenario_repo_safety "$root/repo-safety"
    scenario_accept_stdin "$root/accept-stdin"
    scenario_attach "$root/attach"
    scenario_rows "$root/rows"
    scenario_rows_add "$root/rows-add"
    scenario_show_search "$root/show-search"
    scenario_snapshot "$root/snapshot"
    scenario_snapshot_outside_root "$root/snapshot-outside-root"
    scenario_examined_absolute_paths "$root/examined-absolute-paths"
    scenario_snapshot_copy_paths "$root/snapshot-copy-paths"
    scenario_baseline_copy_coverage "$root/baseline-copy-coverage"
    scenario_brief_contract "$root/brief-contract"
    scenario_brief_obligation_contract "$root/brief-obligation-contract"
    scenario_brief_writer_channel "$root/brief-writer-channel"
    scenario_brief_materializes_inputs "$root/brief-materializes-inputs"
    scenario_brief_withheld_inputs "$root/brief-withheld-inputs"
    scenario_brief_reserved_inputs "$root/brief-reserved-inputs"
    scenario_brief_acceptance_refusals "$root/brief-acceptance-refusals"
    scenario_brief_reserved_nested_labels "$root/brief-reserved-nested-labels"
    scenario_findings_schema "$root/findings-schema"
    scenario_reader_two_inputs "$root/reader-two-inputs"
    scenario_snapshot_receipt "$root/snapshot-receipt"
    scenario_placeholder_tag_receipt "$root/placeholder-tag-receipt"
    scenario_quoted_placeholder_words "$root/quoted-placeholder-words"
    scenario_ansi_receipt "$root/ansi-receipt"
    scenario_snapshot_after_dispatch "$root/snapshot-after-dispatch"
    scenario_snapshot_two_calls "$root/snapshot-two-calls"
    scenario_rebrief "$root/rebrief"
    scenario_status "$root/status"
    scenario_status_fresh_and_record "$root/status-fresh"
    scenario_stray_paths "$root/stray-paths"
    scenario_stray_paths_recorded "$root/stray-recorded"
    scenario_stray_close "$root/stray-close"
    scenario_no_helper "$root/no-helper"
    scenario_gate_scope "$root/gate-scope"
    scenario_hostile_git "$root/hostile-git"
    scenario_recorded_versions "$root/recorded-versions"
    scenario_recall_tags "$root/recall-tags"
    scenario_start_markers "$root/start-markers"
    scenario_markers "$root/markers"
    scenario_checklist_lint "$root/checklist"
    scenario_packets "$root/packets"
    scenario_surfaced_finding_packet "$root/surfaced-finding-packet"
    scenario_fork_passages "$root/fork-passages"
    scenario_objection_close "$root/objection-close"
    scenario_surfaced_fork_close "$root/surfaced-fork-close"
    scenario_open_fork "$root/open-fork"
    scenario_failed_source "$root/failed-source"
    scenario_dispose_rows "$root/dispose-rows"
    scenario_unreturned_redispatch "$root/unreturned-redispatch"
    scenario_unattached_dispatch "$root/unattached-dispatch"
    scenario_delivery_running "$root/delivery-running"
    scenario_stopped_row_lists "$root/stopped-rows"
    scenario_stopped_settlement "$root/stopped-settlement"
    scenario_stopped_unrowed_change "$root/stopped-unrowed"
    scenario_stopped_report_tally "$root/stopped-report"
    scenario_stopped_landed_write "$root/stopped-landed"
    scenario_audit "$root/audit"
    scenario_return_channel_admission "$root/return-channel-admission"
    scenario_snapshot_only_admission "$root/snapshot-only-admission"
    scenario_repeat_audit_incidents "$root/audit-repeat"
    scenario_own_session_windows "$root/own-session-windows"
    scenario_tally_coverage "$root/tally-coverage"
    scenario_classify_narrowing "$root/classify-narrowing"
    scenario_tally_check_count "$root/tally-check-count"
    scenario_probe_readonly_metadata "$root/probe-readonly"
    scenario_probe_after_close "$root/probe-after-close"
    scenario_probe_dedupe "$root/probe-dedupe"
    scenario_log_format_docs "$root/log-format-docs"
    scenario_version_floor "$root/version-floor"
    scenario_phase_count "$root/phase-count"
    scenario_exclude_prune "$root/exclude-prune"
    scenario_docs "$root/docs"
    scenario_record_completeness "$root/record-completeness"
    scenario_report_lint "$root/report-lint"
    scenario_record_completeness_docs "$root/record-docs"
}

main() {
    for arg in "$@"; do
        case "$arg" in
            --help|-h)
                cat <<USAGE
Usage: bash tests/agent_spinner/script_tests/ledger_run.sh

Runs the run-ledger script tests under the oldest and newest python3 on the
machine. Each scenario stages its own repository under script_tests/scratch/.
USAGE
                exit 0
                ;;
        esac
    done

    rm -rf "$SCRATCH"
    write_helper_files

    versions="$(python_versions)"
    if [ -z "$versions" ]; then
        printf 'ledger_run.sh: no python3 found\n' >&2
        exit 1
    fi

    count=$(printf '%s\n' "$versions" | wc -l | tr -d ' ')
    oldest_line=$(printf '%s\n' "$versions" | head -1)
    newest_line=$(printf '%s\n' "$versions" | tail -1)
    oldest_version=${oldest_line%% *}
    oldest_path=${oldest_line#* }
    newest_version=${newest_line%% *}
    newest_path=${newest_line#* }

    printf 'ledger_run: oldest python3 %s (%s)\n' "$oldest_version" "$oldest_path"
    printf 'ledger_run: newest python3 %s (%s)\n' "$newest_version" "$newest_path"
    if [ "$count" -eq 1 ]; then
        printf 'ledger_run: only one python3 found; running once\n'
    fi

    run_one() {
        version="$1"
        path="$2"
        printf '\n=== python %s ===\n' "$version"
        PY="$path"
        export PY
        run_all_scenarios "$SCRATCH/py-$version"
    }

    run_one "$oldest_version" "$oldest_path"
    if [ "$count" -gt 1 ] && [ "$oldest_path" != "$newest_path" ]; then
        run_one "$newest_version" "$newest_path"
    fi

    printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
    if [ "$FAIL" -gt 0 ]; then
        printf 'failures:\n'
        printf '%s' "$FAILURES" | while IFS= read -r line; do
            [ -n "$line" ] && printf '  - %s\n' "$line"
        done
        exit 1
    fi
    exit 0
}

main "$@"
