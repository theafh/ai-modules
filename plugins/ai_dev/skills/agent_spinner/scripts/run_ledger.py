#!/usr/bin/env python3
"""run_ledger.py - keep one helper run's records on disk.

The ledger works through verbs, its subcommands. Every verb works on
``.agent_spinner/`` under the working root, which defaults to the current
directory and is selected explicitly with ``--root DIR``. The ledger records
the spawns the orchestrator makes and launches no helper itself. It imports
only the standard library and needs Python 3.9 or newer.

The files are the contract. Their layout and formats define the ledger's
behaviour, so an orchestrator on a host that cannot run python3 can keep the
same files by hand.
"""

from __future__ import annotations

import argparse
import csv
import datetime
import difflib
import fnmatch
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time

MIN_VERSION = (3, 9)
RUN_NAME = ".agent_spinner"
# The known positive every counter is measured against before its count means
# anything. `init --counter` and `diff --count` both read it.
CONTROL_MARKER = "CONTROL_MARKER\n"

COLUMNS = [
    "label",
    "phase",
    "role",
    "item",
    "path",
    "kind",
    "state",
    "attempts",
    "brief_hash",
    "input_versions",
    "helper_id",
    "spawn_route",
    "model_req",
    "effort_req",
    "model_obs",
    "effort_obs",
    "dispatched_at",
    "start_marker_time",
    "returned_at",
    "source",
    "stamp_owner",
    "verdict",
    "read_only_declared",
    "delivery",
]

TERMINAL = ("accepted", "inability", "failed", "unreturned", "dropped")
RETURN_KEYS = [
    "label",
    "brief",
    "status",
    "verdict",
    "examined",
    "checklist",
    "findings",
    "forks",
    "objections",
    "beyond_brief",
    "incidents",
    "own_authority",
    "alternatives",
    "brief_corrections",
    "dropped_suspicions",
    "notes",
]
RETURN_STATUS_VALUES = ("done", "inability")
RETURN_VERDICT_VALUES = ("pass", "fail")
EXAMINED_HOW_VALUES = ("full", "searched", "unreachable")
CHECKLIST_VERDICT_VALUES = ("pass", "fail")
FINDING_REQUIRED_FIELDS = ("claim", "severity", "quote", "anchor")
FINDING_DEFAULT_FIELDS = (
    ("verdict", "confirmed"),
    ("confidence", "low"),
    ("claim_type", "defect"),
)
VERDICT_VALUES = ("confirmed", "narrowed", "refuted", "right diagnosis with a different fix")
CONFIDENCE_VALUES = ("high", "medium", "low")
CLAIM_TYPE_VALUES = ("defect", "residual", "class", "receipt")
# Probe capabilities carry the observation vocabulary; the fixed keys the
# ledger itself writes carry only their own values, so a helper cannot record
# `none` as a delegation or `established` as a read-only source.
PROBE_CAPABILITY_VALUES = ("established", "assumed_absent", "unverified")
PROBE_FIXED_VALUES = {
    "read_only": ("established", "unverified"),
    "read_only_source": ("role-metadata", "none"),
    "model": ("observed", "unobserved"),
    "depth": ("observed", "unobserved"),
}
FORK_OPTION_MIN = 2
FORK_OPTION_MAX = 4
# The five list keys validate_return inspects, each with the fields it requires
# of an entry. `cmd_brief` renders these same lists into the closing block, and
# `validate_return` reads its field names from them, so the template a helper
# reads and the checks `accept` runs cannot drift. `checklist` carries no `n`
# here because `accept` never requires one. The findings list carries every
# field the brief renders; `validate_return` requires the four in
# FINDING_REQUIRED_FIELDS and records a default for each optional one.
RETURN_LIST_FIELDS = (
    ("examined", ("path", "how", "receipt")),
    ("checklist", ("verdict", "span")),
    ("findings", FINDING_REQUIRED_FIELDS + tuple(field for field, _ in FINDING_DEFAULT_FIELDS)),
    ("forks", ("issue", "options", "preferred", "passages")),
    ("objections", ("text", "fork", "option")),
)
RETURN_LIST_KEY_FIELDS = dict(RETURN_LIST_FIELDS)
FORK_OPTION_FIELDS = ("id", "text", "cost")
RECORD_LISTS = [
    "findings",
    "forks",
    "objections",
    "incidents",
    "own_authority",
    "alternatives",
    "brief_corrections",
    "beyond_brief",
    "dropped_suspicions",
    "confirmations",
    "gaps",
]
DISPOSITION_TYPES = (
    "finding",
    "fork",
    "incident",
    "own_authority",
    "confirmation",
    "alternative",
    "objection",
    "beyond_brief",
    "dropped_suspicion",
)
# The assertion words the report lint (close condition 11) flags when a
# sentence carries no provenance tag. `references/report-shapes.md`
# `## Provenance tags` holds the one table of these words and the tag forms the
# lint accepts; `none` stays out because the report uses it as the empty-part
# marker.
ASSERTION_WORDS = ("verified", "complete", "confirmed", "all")
PROVENANCE_TAG_RE = re.compile(
    r"\[(?:measured|re-derived|taken on a helper's word|blind by log|"
    r"blind by prompt):\s*[^\]]+\]"
)
ASSERTION_RE = re.compile(
    r"(?<![\w-])(%s)(?![\w-])" % "|".join(ASSERTION_WORDS), re.IGNORECASE
)
SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")
# A line that opens a new markdown block, so a list item, table row, heading,
# fence, or blockquote never joins the paragraph before it. A continuation line
# that opens no block still joins, so a wrapped sentence or tag stays one
# sentence. `#` counts only as an ATX heading, so prose such as `#42` joins.
BLOCK_OPEN_RE = re.compile(
    r"^(?:[-*+]\s|\d+\.\s|\||#{1,6}(?:\s|$)|```|~~~)"
)
PLACEHOLDER_MARKERS = ("todo", "tbd", "fixme", "xxx")
# Characters that may surround a lone marker word without turning it into a
# quoted line, such as `TBD.`, `[todo]`, or `<TODO>`. A sentence containing a
# marker word keeps other letters and so is not stripped to a marker.
PLACEHOLDER_EDGE_CHARS = " \t\r\n[](){}<>\"'`*_.,;:!?#-"
HTML_COMMENT_RE = re.compile(r"^<!--(.*)-->$", re.S)
STATE_VALUES = (
    "pending",
    "dispatched",
    "violation",
    "accepted",
    "inability",
    "failed",
    "unreturned",
    "unknown",
    "dropped",
)
DELIVERY_VALUES = ("notice", "inline", "batch")


def row_delivery(row):
    """Return a row's dispatch delivery, defaulting an unset value to notice."""
    return (row.get("delivery") or "notice").strip() or "notice"


def row_is_unattached(row):
    """Return whether a row is an unattached notice-delivery dispatch.

    An inline or batch row runs without a host helper id, and a notice row
    with a helper id attached is a running helper; only a dispatched notice
    row with no helper id is unattached.
    """
    return (
        row.get("state") == "dispatched"
        and not (row.get("helper_id") or "").strip()
        and row_delivery(row) == "notice"
    )


def now_utc():
    return datetime.datetime.now(datetime.timezone.utc).replace(
        microsecond=0
    ).isoformat()


def now_utc_precise():
    """Return a UTC ISO 8601 timestamp that keeps microseconds."""
    return datetime.datetime.now(datetime.timezone.utc).isoformat(
        timespec="microseconds"
    )


def die(message, code=2):
    sys.stderr.write("run_ledger.py: %s\n" % message)
    raise SystemExit(code)


def check_interpreter(version=None):
    version = version if version is not None else sys.version_info
    if tuple(version[:2]) < MIN_VERSION:
        die(
            "needs Python %d.%d or newer; running %d.%d"
            % (MIN_VERSION[0], MIN_VERSION[1], version[0], version[1])
        )


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_text(text):
    return sha256_bytes(text.encode("utf-8", "replace"))


def short_hash(text, n=8):
    return sha256_text(text)[:n]


def slugify(value):
    value = value.strip().lower()
    value = re.sub(r"[^a-z0-9._-]+", "-", value)
    value = value.strip("-._")
    return value or "item"


def read_text(path):
    try:
        with open(path, "rb") as fh:
            return fh.read().decode("utf-8", "replace")
    except FileNotFoundError:
        return ""


def atomic_write(path, data):
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=parent or ".")
    try:
        with os.fdopen(fd, "wb") as fh:
            if isinstance(data, str):
                data = data.encode("utf-8", "replace")
            fh.write(data)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


class Lock(object):
    def __init__(self, path):
        self.path = path
        self.fh = None

    def __enter__(self):
        import fcntl

        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        self.fh = open(self.path, "a+")
        fcntl.flock(self.fh.fileno(), fcntl.LOCK_EX)
        return self

    def __exit__(self, *exc):
        import fcntl

        if self.fh is not None:
            fcntl.flock(self.fh.fileno(), fcntl.LOCK_UN)
            self.fh.close()
        return False


def repo_root(cwd):
    proc = subprocess.run(
        ["git", "--no-optional-locks", "-C", cwd, "rev-parse", "--show-toplevel"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if proc.returncode == 0:
        text = proc.stdout.decode("utf-8", "replace").strip()
        if text:
            return os.path.realpath(text), True
    return os.path.realpath(cwd), False


def norm_path(root, path):
    if os.path.isabs(path):
        target = os.path.realpath(path)
    else:
        target = os.path.realpath(os.path.join(root, path))
    try:
        rel = os.path.relpath(target, root)
    except ValueError:
        rel = target
    return rel.replace(os.sep, "/")


def resolve_input_path(led, path):
    if not path:
        return path
    if os.path.isabs(path):
        return path
    return os.path.join(led.root, path)


def git(args, root, check=False):
    cmd = ["git", "--no-optional-locks", "-C", root] + list(args)
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if check and proc.returncode != 0:
        die(
            "git %s failed: %s"
            % (" ".join(args), proc.stderr.decode("utf-8", "replace").strip())
        )
    return proc


def git_status(root):
    proc = git(["status", "--porcelain", "-z", "--untracked-files=all"], root)
    if proc.returncode != 0:
        return []
    out = proc.stdout.decode("utf-8", "replace")
    entries = []
    parts = out.split("\0")
    i = 0
    while i < len(parts):
        entry = parts[i]
        i += 1
        if not entry:
            continue
        code = entry[:2]
        path = entry[3:]
        if code[:1] in ("R", "C") and i < len(parts):
            # The following NUL field is the rename or copy source. Consume it
            # so it is not read as another entry, and keep the new path the
            # entry already carries so the change is measured where it landed.
            i += 1
        entries.append((code, path))
    return entries


def git_head(root):
    proc = git(["rev-parse", "HEAD"], root)
    if proc.returncode != 0:
        return ""
    return proc.stdout.decode("utf-8", "replace").strip()


def git_stash_list(root):
    proc = git(["stash", "list"], root)
    return proc.stdout.decode("utf-8", "replace").strip()


def git_ignored(root):
    proc = git(["ls-files", "-z", "--others", "--ignored", "--exclude-standard"], root)
    if proc.returncode != 0:
        return []
    return sorted(p for p in proc.stdout.decode("utf-8", "replace").split("\0") if p)


def git_tracked(root):
    proc = git(["ls-files", "-z"], root)
    if proc.returncode != 0:
        return []
    return [p for p in proc.stdout.decode("utf-8", "replace").split("\0") if p]


def file_hash(path):
    try:
        with open(path, "rb") as fh:
            return sha256_bytes(fh.read())
    except (FileNotFoundError, IsADirectoryError):
        return ""


def under_run_dir(root, rel):
    run_rel = RUN_NAME
    return rel == run_rel or rel.startswith(run_rel + "/")


def recorded_copy_paths(led, label):
    """Return the normalized snapshot and baseline input copies a label recorded."""
    copies = set()
    if not label:
        return copies
    snapshots = (led.run.get("snapshots") or {}).get(label) or {}
    if isinstance(snapshots, dict):
        for original in snapshots.get("paths") or []:
            if not original:
                continue
            copies.add(
                norm_path(
                    led.root,
                    led.path("snapshots", "inputs", label, original),
                )
            )
    row = led.row_or_none(label)
    versions = {}
    if row is not None:
        try:
            versions = json.loads(row.get("input_versions") or "{}")
        except ValueError:
            versions = {}
        if not isinstance(versions, dict):
            versions = {}
    if versions:
        target = versions.get("target_path")
        if target:
            recorded_dir = (
                "snapshots"
                if row is not None and row.get("kind") == "reader"
                else "baseline"
            )
            copies.add(
                norm_path(
                    led.root,
                    led.path(recorded_dir, "inputs", label, target),
                )
            )
        acceptance = versions.get("acceptance_path")
        if acceptance:
            copies.add(norm_path(led.root, acceptance))
        for relay in versions.get("relayed") or {}:
            copies.add(
                norm_path(
                    led.root,
                    led.path(
                        "snapshots", "inputs", label, "returns", "%s.md" % relay
                    ),
                )
            )
        for name, key in (("request.txt", "request"), ("intent.md", "intent")):
            if versions.get(key):
                copies.add(
                    norm_path(
                        led.root,
                        led.path("snapshots", "inputs", label, name),
                    )
                )
    return copies


def record_copy_owner(led, rel, label):
    """Record the label that last wrote a snapshot or baseline input copy."""
    if not label:
        return
    owners = led.run.get("copy_owners")
    if not isinstance(owners, dict):
        owners = {}
        led.run["copy_owners"] = owners
    owners[norm_path(led.root, rel)] = label


def copy_owner_label(led, rel, label=""):
    """Return the roster label that recorded a snapshot or baseline input copy.

    Ownership is the label that last wrote the flattened copy path, recorded in
    ``run.json`` when the copy was written, so two labels whose flattened copy
    paths collide resolve to the label whose copy is on disk rather than to the
    longer label name. When no write record exists, a unique recorded owner
    wins and an ambiguous path has no owner.
    """
    owners_map = led.run.get("copy_owners")
    if isinstance(owners_map, dict):
        owner = owners_map.get(rel)
        if owner:
            return owner
    candidates = [row.get("label") or "" for row in led.rows]
    if label:
        candidates.append(label)
    owners = []
    for candidate in candidates:
        if not candidate or candidate in owners:
            continue
        if rel in recorded_copy_paths(led, candidate):
            owners.append(candidate)
    if len(owners) == 1:
        return owners[0]
    return ""


def snapshot_input_original(led, label, rel):
    """Map a copy under the label's snapshot or baseline inputs, or a baseline
    copy, to its original.

    ``rel`` is a repo-relative normalized path. A path under
    ``.agent_spinner/snapshots/inputs/<label>/`` or
    ``.agent_spinner/baseline/inputs/<label>/`` maps to the repo-relative path
    it copies, a path under ``.agent_spinner/baseline/copies/`` maps to the
    repo-relative path it copies, and every other path returns unchanged. Only
    the row's own label maps a label-scoped copy, so a copy under another label
    stays unmapped and is refused.
    """
    if label:
        for parts in (("snapshots", "inputs", label), ("baseline", "inputs", label)):
            base = norm_path(led.root, led.path(*parts))
            if rel.startswith(base + "/"):
                if copy_owner_label(led, rel, label) != label:
                    return rel
                return rel[len(base) + 1 :]
    copies_base = norm_path(led.root, led.path("baseline", "copies"))
    if rel.startswith(copies_base + "/"):
        return rel[len(copies_base) + 1 :]
    return rel


def parse_utc(text):
    if not text:
        return None
    try:
        return datetime.datetime.fromisoformat(text)
    except ValueError:
        return None


def collapse_ws(text):
    return re.sub(r"\s+", " ", text or "").strip()


LIST_ITEM_RE = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+(.+?)\s*$")
CHECKLIST_RE = re.compile(r"^\s*\d+[.)]\s+(.+?)\s*$")


def list_items(text):
    """Return every list item's text, whitespace collapsed, in order."""
    items = []
    for line in (text or "").splitlines():
        match = LIST_ITEM_RE.match(line)
        if match:
            items.append(collapse_ws(match.group(1)))
    return items


def checklist_lines(text):
    """Return the brief body's numbered checklist lines, collapsed."""
    lines = []
    for line in (text or "").splitlines():
        match = CHECKLIST_RE.match(line)
        if match:
            lines.append(collapse_ws(match.group(1)))
    return lines


def section_text(text, heading):
    """Return the markdown section under ``heading``, or an empty string."""
    target = collapse_ws(str(heading).lstrip("#")).lower()
    out = []
    inside = False
    level = 0
    for line in (text or "").splitlines():
        match = re.match(r"^(#{1,6})\s+(.*?)\s*$", line)
        if match:
            title = collapse_ws(match.group(2)).lower()
            if not inside and title == target:
                inside = True
                level = len(match.group(1))
                continue
            if inside and len(match.group(1)) <= level:
                break
        if inside:
            out.append(line)
    return "\n".join(out)


def path_values(obj, spec):
    """Read a key path, iterating each list a ``[]`` segment names."""
    if not spec:
        return []
    current = [obj]
    for part in str(spec).split("."):
        iterate = part.endswith("[]")
        key = part[:-2] if iterate else part
        nxt = []
        for cur in current:
            if not isinstance(cur, dict) or key not in cur:
                continue
            value = cur[key]
            if iterate:
                if isinstance(value, list):
                    nxt.extend(value)
            else:
                nxt.append(value)
        current = nxt
    return current


def first_value(obj, spec):
    values = path_values(obj, spec)
    return values[0] if values else None


def resolve_fork_entry(data, name):
    """Resolve a return's fork reference to its index and fork object."""
    forks = data.get("forks") or []
    if not isinstance(forks, list):
        return None, None
    label = data.get("label", "")
    wanted = str(name)
    for index, fork in enumerate(forks):
        if not isinstance(fork, dict):
            continue
        names = {str(index), "forks:%d" % index, "%s:forks:%d" % (label, index)}
        if fork.get("id") is not None:
            names.add(str(fork.get("id")))
        if wanted in names:
            return index, fork
    return None, None


def read_rows(path):
    if not os.path.exists(path):
        return []
    rows = []
    with open(path, newline="", encoding="utf-8") as fh:
        reader = csv.reader(fh, delimiter="\t")
        for parts in reader:
            if not parts:
                continue
            row = {}
            for idx, name in enumerate(COLUMNS):
                row[name] = parts[idx] if idx < len(parts) else ""
            for name in COLUMNS:
                row.setdefault(name, "")
            rows.append(row)
    return rows


def write_rows(path, rows):
    lines = []
    for row in rows:
        values = [str(row.get(name, "")) for name in COLUMNS]
        lines.append("\t".join(values))
    atomic_write(path, "\n".join(lines) + ("\n" if lines else ""))


class Ledger(object):
    def __init__(self, cwd=None, require_run=True):
        self.cwd = os.path.realpath(cwd or os.getcwd())
        self.root, self.is_repo = repo_root(self.cwd)
        self.run_dir = os.path.join(self.root, RUN_NAME)
        self.run_json_path = os.path.join(self.run_dir, "run.json")
        self.roster_path = os.path.join(self.run_dir, "roster.tsv")
        self.ledger_path = os.path.join(self.run_dir, "ledger.jsonl")
        self.run = self.load_run()
        self.rows = read_rows(self.roster_path)
        if require_run and not self.run:
            die("no open run under %s; run init first" % self.run_dir)

    def path(self, *parts):
        return os.path.join(self.run_dir, *parts)

    def load_run(self):
        text = read_text(self.run_json_path)
        if not text.strip():
            return {}
        try:
            return json.loads(text)
        except ValueError:
            die("unreadable run.json")

    def save_run(self):
        atomic_write(self.run_json_path, json.dumps(self.run, indent=2, sort_keys=True) + "\n")

    def save_rows(self):
        write_rows(self.roster_path, self.rows)

    def lock(self):
        return Lock(self.path(".lock"))

    def append(self, record):
        record = dict(record)
        record.setdefault("at", now_utc())
        with open(self.ledger_path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, sort_keys=True) + "\n")
        return record

    def records(self):
        text = read_text(self.ledger_path)
        out = []
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except ValueError:
                continue
        return out

    def find_row(self, label):
        for row in self.rows:
            if row.get("label") == label:
                return row
        die("no roster row labelled %s" % label)

    def row_or_none(self, label):
        for row in self.rows:
            if row.get("label") == label:
                return row
        return None

    def add_row(self, row):
        base = {name: "" for name in COLUMNS}
        base.update(row)
        self.rows.append(base)
        return base

    def save(self):
        self.save_run()
        self.save_rows()

    def state_counts(self):
        counts = {}
        for row in self.rows:
            state = row.get("state") or "pending"
            counts[state] = counts.get(state, 0) + 1
        return counts

    def records_of(self, label):
        return [
            rec
            for rec in self.records()
            if rec.get("label") == label or rec.get("row") == label
        ]

    def open_gates(self):
        answered = set()
        for rec in self.records():
            if rec.get("type") == "gate_answered":
                answered.add(rec.get("gate_id"))
        gates = []
        for rec in self.records():
            if rec.get("type") == "user_gate" and rec.get("id") not in answered:
                gates.append(rec)
        return gates

    def dispositions(self):
        out = {}
        for rec in self.records():
            if rec.get("type") == "disposition":
                out.setdefault(rec.get("target"), []).append(rec)
        return out

    def flags_for(self, label):
        return [
            rec
            for rec in self.records()
            if rec.get("type") == "flag" and rec.get("label") == label
        ]

    def owned_target_for(self, rel):
        """Return the owned target a normalised path names, or None."""
        for target in self.run.get("owned_targets", []):
            if norm_path(self.root, target.get("path", "")) == rel:
                return target
        return None

    def answered_fork_paths(self, rel):
        """Return the answered fork records whose path field names ``rel``.

        A fork is answered by a ``gate_answered`` record whose ``gate_id``
        names the fork's own id or the packet id the fork's ``surfaced``
        disposition carries. An ``own_authority`` record never answers a fork.
        """
        answered = set(
            rec.get("gate_id")
            for rec in self.records()
            if rec.get("type") == "gate_answered"
        )
        dispositions = self.dispositions()
        out = []
        for rec in self.records():
            if rec.get("type") != "fork" or not rec.get("path"):
                continue
            if norm_path(self.root, rec.get("path")) != rel:
                continue
            packets = set(
                disp.get("packet")
                for disp in dispositions.get(rec.get("id"), [])
                if disp.get("disposition") == "surfaced" and disp.get("packet")
            )
            if rec.get("id") in answered or packets & answered:
                out.append(rec)
        return out

    def routed_disposition_index(self, rel):
        """Return the record index of a path's routed disposition, or None."""
        for index, rec in enumerate(self.records()):
            if rec.get("type") != "disposition" or rec.get("disposition") != "routed":
                continue
            path = rec.get("path") or rec.get("target") or ""
            if norm_path(self.root, path) == rel:
                return index
        return None

    def outside_source_disposition(self, rel):
        """Return a path's outside-source disposition record, or None."""
        for rec in self.records():
            if rec.get("type") != "disposition" or rec.get("disposition") != "outside_source":
                continue
            path = rec.get("path") or rec.get("target") or ""
            if path and norm_path(self.root, path) == rel:
                return rec
        return None

    def writer_dispatch_index(self, rel):
        """Return the record index of the path's first writer dispatch, or None."""
        writers = set(row.get("label") for row in self.rows if row_is_writer(row))
        for index, rec in enumerate(self.records()):
            if rec.get("type") != "dispatch" or rec.get("label") not in writers:
                continue
            if norm_path(self.root, rec.get("path") or "") == rel:
                return index
        return None

    def stamped_path_findings(self):
        """Return (path, owned target, reason) for each condition-10 failure.

        A changed owned-target path clears only on an answered fork naming the
        path, whatever the write changed; a routed disposition alone never
        clears it. A routed disposition that postdates the path's first writer
        dispatch always fails, naming the path.
        """
        changed = set(
            change.get("path")
            for change in self.run.get("changes", [])
            if not change.get("path", "").startswith("<")
        )
        findings = []
        for target in self.run.get("owned_targets", []):
            rel = norm_path(self.root, target.get("path", ""))
            if rel not in changed:
                continue
            routed_at = self.routed_disposition_index(rel)
            if routed_at is not None:
                dispatched_at = self.writer_dispatch_index(rel)
                if dispatched_at is not None and routed_at > dispatched_at:
                    findings.append(
                        (rel, target, "routed disposition postdates the writer dispatch")
                    )
                    continue
            if not self.answered_fork_paths(rel):
                findings.append((rel, target, "no answered fork naming the path"))
        return findings

    def stamped_changed_paths(self):
        """Return (path, owned target) pairs a changed stamp still lacks routing for."""
        return [(rel, target) for rel, target, _ in self.stamped_path_findings()]

    def blind_label(self, label):
        """Return a row's derived blind label, or "" for a row that is not blind."""
        if label not in (self.run.get("withheld_sources") or {}):
            return ""
        for rec in reversed(self.records()):
            if rec.get("type") == "blind_label" and rec.get("label") == label:
                return rec.get("blind") or "blind by prompt"
        # A blind row with no audit stays blind by prompt.
        return "blind by prompt"

    def open_packets(self):
        answered = set(
            rec.get("gate_id")
            for rec in self.records()
            if rec.get("type") == "gate_answered"
        )
        packets = []
        for rec in self.records():
            if (
                rec.get("type") == "disposition"
                and rec.get("disposition") == "surfaced"
                and rec.get("packet")
                and rec.get("packet") not in answered
                and rec.get("packet") not in packets
            ):
                packets.append(rec.get("packet"))
        return packets

    def surfaced_unanswered_forks(self):
        """Return the fork records that are surfaced and carry no answer record.

        Close condition 6 refuses a surfaced fork with no answer, so the
        ``status`` block lists the same forks where the orchestrator looks.
        """
        dispositions = self.dispositions()
        answered = set(
            rec.get("gate_id")
            for rec in self.records()
            if rec.get("type") == "gate_answered"
        )
        forks = []
        for rec in self.records():
            if rec.get("type") != "fork":
                continue
            surfaced = [
                disp
                for disp in dispositions.get(rec.get("id"), [])
                if disp.get("disposition") == "surfaced"
            ]
            if not surfaced:
                continue
            packets = set(
                disp.get("packet") for disp in surfaced if disp.get("packet")
            )
            if rec.get("id") in answered or packets & answered:
                continue
            forks.append(rec)
        return forks

    def audit_for(self, label):
        return [
            rec
            for rec in self.records()
            if rec.get("type") == "audit" and rec.get("label") == label
        ]

    def coverage_counts(self):
        audits = {}
        for rec in self.records():
            if rec.get("type") == "audit":
                label = rec.get("label") or ""
                audits.setdefault(label, set()).update(
                    snapshot_input_original(self, label, norm_path(self.root, path))
                    for path in (rec.get("full_reads") or [])
                    if path
                )
        counts = {
            "full-by-tool": 0,
            "receipt-only": 0,
            "searched": 0,
            "unexamined": 0,
        }
        for rec in self.records():
            if rec.get("type") != "examined":
                continue
            label = rec.get("label") or ""
            full = audits.get(label, set())
            for entry in rec.get("entries") or []:
                how = entry.get("how")
                path = entry.get("path") or ""
                rel = (
                    snapshot_input_original(self, label, norm_path(self.root, path))
                    if path
                    else ""
                )
                if how == "full":
                    if rel in full:
                        counts["full-by-tool"] += 1
                    else:
                        counts["receipt-only"] += 1
                elif how == "searched":
                    counts["searched"] += 1
                else:
                    counts["unexamined"] += 1
        return counts

    def admitted_inputs(self, row):
        """Return the normalized recorded-copy paths a row may read.

        Only copies recorded under the run directory are admitted: the row's
        own brief, start marker, and return; the relayed upstream return at
        `.agent_spinner/returns/<relay>.md`; the snapshot and baseline copies
        under the run directory; the run's per-file diffs under `diffs/`; and
        any path the row's permission block explicitly permits. A live
        working-tree path named in the brief body is never admitted.
        """
        label = row.get("label", "")
        admitted = set(
            [
                norm_path(self.root, os.path.join(RUN_NAME, "briefs", "%s.txt" % label)),
                norm_path(self.root, os.path.join(RUN_NAME, "returns", "%s.start" % label)),
                norm_path(self.root, os.path.join(RUN_NAME, "returns", "%s.md" % label)),
            ]
        )
        copy_dirs = (
            (("snapshots", "inputs", label), True),
            (("baseline", "inputs", label), True),
            (("baseline", "copies"), False),
        )
        for parts, labeled in copy_dirs:
            base = self.path(*parts)
            if not os.path.isdir(base):
                continue
            for dirpath, _dirnames, filenames in os.walk(base):
                for name in filenames:
                    rel = norm_path(self.root, os.path.join(dirpath, name))
                    if labeled and copy_owner_label(self, rel, label) != label:
                        continue
                    admitted.add(rel)
        diffs_base = self.path("diffs")
        if os.path.isdir(diffs_base):
            for dirpath, _dirnames, filenames in os.walk(diffs_base):
                for name in filenames:
                    admitted.add(norm_path(self.root, os.path.join(dirpath, name)))
        permissions = self.run.get("permissions", {}).get(label, {})
        for path in permissions.get("permits", {}).get("paths", []):
            admitted.add(norm_path(self.root, path))
        try:
            versions = json.loads(row.get("input_versions") or "{}")
        except ValueError:
            versions = {}
        for relay in versions.get("relayed") or {}:
            admitted.add(
                norm_path(self.root, os.path.join(RUN_NAME, "returns", "%s.md" % relay))
            )
            admitted.add(
                norm_path(
                    self.root,
                    os.path.join(
                        RUN_NAME, "snapshots", "inputs", label, "returns", "%s.md" % relay
                    ),
                )
            )
        for name, key in (("request.txt", "request"), ("intent.md", "intent")):
            snapshot_input = os.path.join(
                RUN_NAME, "snapshots", "inputs", label, name
            )
            if versions.get(key) and os.path.isfile(
                os.path.join(self.root, snapshot_input)
            ):
                admitted.add(norm_path(self.root, snapshot_input))
        if versions.get("target_path"):
            recorded_dir = "snapshots" if row.get("kind") == "reader" else "baseline"
            admitted.add(
                norm_path(
                    self.root,
                    os.path.join(
                        RUN_NAME,
                        recorded_dir,
                        "inputs",
                        label,
                        versions["target_path"],
                    ),
                )
            )
        if versions.get("acceptance_path"):
            accepted = versions["acceptance_path"]
            if under_run_dir(self.root, accepted):
                admitted.add(norm_path(self.root, accepted))
            else:
                admitted.add(
                    norm_path(
                        self.root,
                        os.path.join(
                            RUN_NAME, "snapshots", "inputs", label, accepted
                        ),
                    )
                )
        return admitted

    def row_window(self, row):
        """Return the lower and upper bounds of a row's own-session window."""
        lower = parse_utc(row.get("dispatched_at"))
        if lower is None:
            lower = parse_utc(row.get("start_marker_time"))
        if lower is None:
            brief = self.path("briefs", "%s.txt" % row.get("label", ""))
            if os.path.exists(brief):
                lower = datetime.datetime.fromtimestamp(
                    os.path.getmtime(brief), datetime.timezone.utc
                )
        upper = parse_utc(row.get("returned_at"))
        # Log records and returned_at stay second-granular, so truncate both
        # bounds to whole seconds before comparing; a microsecond-precise
        # dispatched_at must not push the lower bound past a same-second read.
        if lower is not None:
            lower = lower.replace(microsecond=0)
        if upper is not None:
            upper = upper.replace(microsecond=0)
        return lower, upper


def parse_key_value(items, what):
    out = {}
    for item in items or []:
        if "=" not in item:
            die("%s needs NAME=VALUE, got %r" % (what, item))
        key, value = item.split("=", 1)
        out[key.strip()] = value
    return out


def counter_entry(pattern):
    """A counter stored with its pattern and whether its control passed."""
    try:
        control = bool(re.search(pattern, CONTROL_MARKER))
    except re.error:
        control = False
    return {"pattern": pattern, "control": control}


def parse_unit(spec):
    if ":" not in spec:
        die("unit must be role:item, got %r" % spec)
    role, item = spec.split(":", 1)
    if not role.strip() or not item.strip():
        die("unit must name a role and an item, got %r" % spec)
    return role.strip(), item.strip()


def parse_unit_specs(specs):
    """Validate role:item specs and return (role, item, slug, label) tuples."""
    units = []
    seen_slugs = {}
    seen_labels = {}
    for spec in specs or []:
        role, item = parse_unit(spec)
        if not item.strip():
            die("blank slug in unit %r" % spec)
        slug = slugify(item)
        label = "%s:%s" % (role, item)
        key = slug.casefold()
        if key in seen_slugs:
            die("slug %r collides with %r (case-folded)" % (item, seen_slugs[key]))
        if label in seen_labels:
            die("label %r is used by two units" % label)
        seen_slugs[key] = item
        seen_labels[label] = True
        units.append((role, item, slug, label))
    return units


def unit_row(phase, role, item, slug, label, path):
    """Build one roster row in the field set cmd_init writes."""
    return {
        "label": label,
        "phase": phase,
        "role": role,
        "item": slug,
        "path": path,
        "kind": "writer" if role in ("produce", "write", "writer") else "reader",
        "state": "pending",
        "attempts": "0",
        "stamp_owner": "",
    }


# ---------------------------------------------------------------------------
# init and probe
# ---------------------------------------------------------------------------


def plant_extension(argv):
    for arg in argv:
        if re.match(r"^\.[A-Za-z0-9]+$", arg):
            return arg.lower()
    for arg in argv:
        ext = os.path.splitext(arg)[1].lower()
        if ext in (".md", ".sh", ".py", ".json", ".txt", ".ts"):
            return ext
    return ".md"


def gate_spec(name, command):
    try:
        argv = shlex.split(command)
    except ValueError as exc:
        die("gate %s has an unparsable command: %s" % (name, exc))
    if not argv:
        die("gate %s has an empty command" % name)
    if not any("{controls}" in arg for arg in argv):
        die(
            "gate %s command needs a {controls} placeholder: %s"
            % (name, command)
        )
    return {"name": name, "argv": argv, "auto_fix": False, "plant": "", "reports_plant": False}


def run_gate_argv(argv, root, controls_dir):
    rendered = []
    for arg in argv:
        rendered.append(arg.replace("{controls}", controls_dir))
    try:
        proc = subprocess.run(
            rendered, cwd=root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
        )
    except OSError as exc:
        return None, str(exc)
    return proc.returncode, proc.stdout.decode("utf-8", "replace")


def hashed_walk(root):
    hashes = {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [
            name for name in dirnames if name not in (RUN_NAME, ".git")
        ]
        for name in filenames:
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            if under_run_dir(root, rel):
                continue
            hashes[rel] = file_hash(full)
    return hashes


def store_hashed_walk(led):
    base = led.path("baseline")
    hashes = hashed_walk(led.root)
    atomic_write(
        os.path.join(base, "walk.json"),
        json.dumps(hashes, indent=2, sort_keys=True) + "\n",
    )
    copies = os.path.join(base, "walk-copies")
    for rel in hashes:
        src = os.path.join(led.root, rel)
        dest = os.path.join(copies, rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.copyfile(src, dest)
    return hashes


def record_baseline(led, request_text, intent_text):
    base = led.path("baseline")
    os.makedirs(base, exist_ok=True)
    head = git_head(led.root)
    status = git_status(led.root)
    stash = git_stash_list(led.root)
    ignored = [p for p in git_ignored(led.root) if not under_run_dir(led.root, p)]
    atomic_write(os.path.join(base, "HEAD"), head + "\n")
    atomic_write(
        os.path.join(base, "status"),
        "\n".join("%s %s" % (code, path) for code, path in status) + ("\n" if status else ""),
    )
    atomic_write(os.path.join(base, "stash-list"), stash + ("\n" if stash else ""))
    atomic_write(os.path.join(base, "ignored"), "\n".join(ignored) + ("\n" if ignored else ""))
    hashes = {}
    for code, path in status:
        if under_run_dir(led.root, path):
            continue
        full = os.path.join(led.root, path)
        if os.path.isfile(full):
            hashes[path] = file_hash(full)
            dest = os.path.join(base, "copies", path)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.copyfile(full, dest)
    atomic_write(os.path.join(base, "hashes.json"), json.dumps(hashes, indent=2, sort_keys=True) + "\n")
    return head, status, stash, ignored, hashes


def archive_closed_run(led):
    """Move a closed run's files into history/ and clear the live run."""
    history = os.path.join(led.run_dir, "history", led.run.get("run_id") or "closed")
    os.makedirs(history, exist_ok=True)
    for name in os.listdir(led.run_dir):
        if name in ("history", ".gitignore", ".lock"):
            continue
        src = os.path.join(led.run_dir, name)
        dest = os.path.join(history, name)
        shutil.move(src, dest)
    led.run = {}
    led.rows = []


def cmd_init(args):
    led = Ledger(cwd=args.root, require_run=False)
    os.makedirs(led.run_dir, exist_ok=True)

    if args.probe:
        return init_probe(led, args)
    if args.readonly_route:
        die("--readonly-route applies to init --probe only")

    if led.run:
        if led.run.get("closed"):
            archive_closed_run(led)
        else:
            die("a run is already open; re-enter it with attach")

    # A gate the caller marks auto-fixing is refused even when no definition
    # accompanies the mark. The run body says init refuses a gate the caller
    # marks as auto-fixing, and silently recording a bare mark would let a
    # later --update path believe an auto-fix gate is registered.
    auto_fix = list(args.auto_fix_gate or [])
    if auto_fix:
        die(
            "gate %s is marked auto-fixing; the ledger refuses an auto-fix gate"
            % auto_fix[0]
        )
    gates = {}
    for item in args.gate or []:
        if "=" not in item:
            die("gate needs NAME=COMMAND, got %r" % item)
        name, command = item.split("=", 1)
        gates[name.strip()] = gate_spec(name.strip(), command)

    labels = parse_unit_specs(args.unit)

    for spec in args.exclude or []:
        if ":" not in spec:
            die("exclude needs LABEL:REASON, got %r" % spec)
        label, reason = spec.split(":", 1)
        if not label.strip() or not reason.strip():
            die("exclude needs a label and a reason, got %r" % spec)

    unit_paths = parse_key_value(args.unit_path, "unit-path")

    request = read_text(resolve_input_path(led, args.request)) if args.request else ""
    intent = read_text(resolve_input_path(led, args.intent)) if args.intent else request
    atomic_write(led.path("request.txt"), request)
    atomic_write(led.path("intent.md"), intent)
    atomic_write(led.path("preamble.md"), "# Preamble\n\nHold every hard rule in this run.\n")
    atomic_write(led.path("facts.tsv"), "fact\ttier\tsource\n")

    for sub in (
        "access",
        "kinds",
        "items",
        "briefs",
        "returns",
        "baseline",
        "snapshots",
        "diffs",
        "gates",
        "outbound",
        "controls",
        "scratch",
        "history",
    ):
        os.makedirs(led.path(sub), exist_ok=True)
    atomic_write(os.path.join(led.run_dir, ".gitignore"), "*\n")

    controls = led.path("controls")
    gate_records = {}
    for name, spec in gates.items():
        ext = plant_extension(spec["argv"])
        gate_controls = os.path.join(controls, slugify(name))
        os.makedirs(gate_controls, exist_ok=True)
        plant_name = "known-positive" + ext
        plant_path = os.path.join(gate_controls, plant_name)
        atomic_write(
            plant_path,
            "CONTROL_DEFECT\nCONTROL_MARKER\n#bad heading\n",
        )
        rc, output = run_gate_argv(spec["argv"], led.root, gate_controls)
        spec = dict(spec)
        spec["plant"] = os.path.relpath(plant_path, led.root)
        spec["reports_plant"] = bool(output and plant_name in output)
        spec["baseline_rc"] = rc
        spec["baseline_output"] = output or ""
        spec["controls"] = os.path.relpath(gate_controls, led.root)
        gate_records[name] = spec

    run_id = datetime.datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + short_hash(led.cwd, 4)
    led.run = {
        "run_id": run_id,
        "created": now_utc(),
        "phase_order": [args.phase],
        "bound": int(args.bound),
        "wave_size": int(args.wave),
        "severity_ladder": args.severity or ["blocker", "major", "minor"],
        "baseline_commit": git_head(led.root),
        "gates": gate_records,
        "exclusions": [],
        "owned_targets": [],
        "brief_tokens": {},
        "brief_hashes": {},
        "shared_blocks": {},
        "obligations": {},
        "permissions": {},
        "producers": {},
        "pasted_from": {},
        "shared_hashes": {},
        "depths": {},
        "counters": {},
        "changes": [],
        "repair_list": [],
        "closed": False,
        "is_repo": led.is_repo,
        "probe_capabilities": {},
    }
    for spec in args.exclude or []:
        label, reason = spec.split(":", 1)
        led.run["exclusions"].append({"label": label.strip(), "reason": reason.strip()})
        with open(led.path("exclusions.tsv"), "a", encoding="utf-8") as fh:
            fh.write("%s\t%s\n" % (label.strip(), reason.strip()))
    for spec in args.owned_target or []:
        parts = spec.split(":")
        if len(parts) < 3:
            die("owned-target needs PATH:FAMILY:GATE, got %r" % spec)
        led.run["owned_targets"].append(
            {"path": parts[0], "family": parts[1], "gate": ":".join(parts[2:])}
        )
    for name, value in parse_key_value(args.counter, "counter").items():
        led.run["counters"][name] = counter_entry(value)
    if not led.is_repo:
        store_hashed_walk(led)
        led.run["hashed_walk"] = True
        led.append({"type": "narrowing", "text": "working root is not a repository; hashed walk stands in"})

    for role, item, slug, label in labels:
        led.add_row(
            unit_row(args.phase, role, item, slug, label, unit_paths.get(label, ""))
        )

    record_baseline(led, request, intent)
    led.save()

    print("run: %s" % run_id)
    print("rows: %d" % len(led.rows))
    print("exclusions: %d" % len(led.run["exclusions"]))
    print("gates: %d" % len([g for g in gate_records.values() if not g.get("auto_fix")]))
    print(
        "known positives: %d"
        % len([g for g in gate_records.values() if g.get("reports_plant")])
    )
    return 0


def probe_brief(route, token, bound):
    slug = slugify(route)
    return (
        "# Probe brief\n\n"
        "Route: %s\n\n"
        "Report what you observed without writing a file; put the fenced json block and the END line in your final message.\n"
        "Establish each capability from the host's spawn surface and your own tool list; the delegation capability records whether the host's spawn surface accepted and spawned through the probed route, which is distinct from the helper's own capability to spawn nested helpers. Read no environment variable, configuration file, credential file, or secret store, and run no command that prints one; record a capability those two sources leave open as unverified.\n"
        "State each capability as established, assumed_absent, or unverified. Name the probed capabilities `delegation_surface` for the delegation capability (a key whose name contains `delegat` or `spawn`), `depth_control` for the depth or effort control, and `concurrency` for concurrency; record no other key whose name contains `delegat` or `spawn`. Record the probed route the host's spawn surface accepted and spawned through as `established` under `delegation_surface`, distinct from the helper's own nested-spawn capability. Leave the read-only lever out: it is read from the route's declared role metadata, and the ledger records the observed model and effort from its own flags.\n"
        "The JSON block needs `brief` and either a `capabilities` object mapping each capability name to established, assumed_absent, or unverified, or flat top-level capability keys; put any notes in the text before the JSON block.\n"
        "Read only this probe brief and the host spawn surface and tool list you observe for the capability probe. Read no `.agent_spinner` run state, no other row's brief or return, and never the ledger; write no file and run no shell command that writes.\n"
        "Return a fenced json block ending with END probe:%s; the orchestrator relays that return with accept --probe probe:%s --stdin\n"
        "The return's `brief` key carries this token verbatim: %s\n"
        "Bound: %d seconds\n%s\n"
        % (route, slug, slug, token, bound, token)
    )


def init_probe(led, args):
    raw_routes = []
    if args.cheapest:
        raw_routes.append(args.cheapest)
    raw_routes.extend(args.role or [])
    if not raw_routes:
        die("init --probe needs --cheapest ROUTE or --role ROUTE")
    routes = []
    seen_routes = set()
    for route in raw_routes:
        if route in seen_routes:
            continue
        seen_routes.add(route)
        routes.append(route)
    atomic_write(os.path.join(led.run_dir, ".gitignore"), "*\n")
    if led.run.get("closed"):
        archive_closed_run(led)
    for sub in ("briefs", "returns", "controls", "history"):
        os.makedirs(led.path(sub), exist_ok=True)
    if os.path.exists(led.roster_path) and led.run:
        die("a run is already open; re-enter it with attach")
    existing = read_rows(led.roster_path)
    labels = set(row.get("label") for row in existing)
    readonly_routes = set(args.readonly_route or [])
    bound = int(args.bound)
    created = 0
    for route in routes:
        slug = slugify(route)
        label = "probe:%s" % slug
        if label in labels:
            continue
        token = short_hash("probe:%s" % slug)
        atomic_write(led.path("briefs", "%s.txt" % label), probe_brief(route, token, bound))
        led.add_row(
            {
                "label": label,
                "phase": "probe",
                "role": "probe",
                "item": slug,
                "kind": "probe",
                "state": "pending",
                "attempts": "0",
                "brief_hash": sha256_text(probe_brief(route, token, bound)),
                "input_versions": json.dumps({"token": token}),
                "spawn_route": route,
                "read_only_declared": "readonly" if route in readonly_routes else "",
            }
        )
        labels.add(label)
        created += 1
    write_rows(led.roster_path, led.rows)
    print("probe rows: %d" % created)
    print("run: none (init opens it)")
    return 0


# ---------------------------------------------------------------------------
# brief
# ---------------------------------------------------------------------------


STEERING_WORDS = (
    "you will find",
    "must fail",
    "should fail",
    "the bug is",
    "confirm that",
    "prove that",
    "there is a defect",
)


def reserved_snapshot_input_paths(led):
    """Return normalized relative reserved input paths under snapshots/inputs."""
    reserved = set()
    relays = [row.get("label") for row in led.rows if row.get("label")]
    for row in led.rows:
        label = row.get("label")
        if not label:
            continue
        base = norm_path(led.root, led.path("snapshots", "inputs", label))
        reserved.add(base + "/request.txt")
        reserved.add(base + "/intent.md")
        for relay in relays:
            reserved.add(
                norm_path(
                    led.root,
                    os.path.join(base, "returns", "%s.md" % relay),
                )
            )
    return reserved


def clear_reserved_snapshot_inputs(led, label):
    """Remove brief-materialized reserved copies under one label's inputs."""
    base = norm_path(led.root, led.path("snapshots", "inputs", label))
    reserved = reserved_snapshot_input_paths(led)
    candidates = [base + "/request.txt", base + "/intent.md"]
    for row in led.rows:
        relay = row.get("label")
        if relay:
            candidates.append(
                norm_path(
                    led.root,
                    os.path.join(base, "returns", "%s.md" % relay),
                )
            )
    for rel in candidates:
        if rel not in reserved:
            continue
        path = os.path.join(led.root, rel)
        if os.path.isfile(path) or os.path.islink(path):
            os.unlink(path)


def render_permission_block(perms):
    lines = ["## Permissions", ""]
    for bucket in ("permits", "forbids"):
        for kind in ("paths", "commands"):
            values = perms.get(bucket, {}).get(kind, [])
            lines.append("%s %s: %s" % (bucket, kind, ", ".join(values) if values else "none"))
    return "\n".join(lines) + "\n"


def render_return_block(led, label, token):
    """Render the closing block from the same sets validate_return enforces."""
    ladder = list(led.run.get("severity_ladder") or [])
    ladder_text = " | ".join(ladder) if ladder else "the run's severity ladder"
    examined = RETURN_LIST_KEY_FIELDS["examined"]
    checklist = RETURN_LIST_KEY_FIELDS["checklist"]
    findings = RETURN_LIST_KEY_FIELDS["findings"]
    forks = RETURN_LIST_KEY_FIELDS["forks"]
    objections = RETURN_LIST_KEY_FIELDS["objections"]
    obligations = list(led.run.get("obligations", {}).get(label, []) or [])
    details = {
        "examined": "`%s` resolves relative to the working root and must "
        "resolve to a recorded input version copy "
        "(`.agent_spinner/snapshots/inputs/<label>/<path>` or "
        "`.agent_spinner/baseline/inputs/<label>/<path>`), "
        "`%s` takes %s, and `%s` repeats a verbatim "
        "line from the recorded input version for `%s`, and may omit ANSI CSI "
        "and OSC escape sequences from that line; every path passed to `brief "
        "--obligation` must appear in `examined`"
        % (
            examined[0],
            examined[1],
            " | ".join(EXAMINED_HOW_VALUES),
            examined[2],
            examined[0],
        ),
        "checklist": "`%s` takes %s, and `%s` cites the line, required on "
        "every checklist line"
        % (checklist[0], " | ".join(CHECKLIST_VERDICT_VALUES), checklist[1]),
        "findings": "`%s` takes %s" % (findings[1], ladder_text),
        "forks": "`%s` holds %d to %d option objects, each with %s, and `%s` "
        "holds one or more objects each with `text` and `anchor`, the passages "
        "the fork touches"
        % (
            forks[1],
            FORK_OPTION_MIN,
            FORK_OPTION_MAX,
            ", ".join("`%s`" % field for field in FORK_OPTION_FIELDS[:-1])
            + ", and `%s`" % FORK_OPTION_FIELDS[-1],
            forks[3],
        ),
        "objections": "`%s` names a fork as `forks:<index>`, where the index "
        "is 0-based, and `%s` names an option `%s` of that fork"
        % (objections[1], objections[2], FORK_OPTION_FIELDS[0]),
    }
    lines = ["## Return"]
    lines.append(
        "Return template: one fenced json block with these keys, in this order: %s."
        % ", ".join(RETURN_KEYS)
    )
    lines.append("Repeat the brief token: %s" % token)
    lines.append(
        "The return's `brief` key carries that token verbatim, and `label` echoes %s."
        % label
    )
    lines.append(
        "Accepted values `accept` enforces: status %s; verdict %s."
        % (" | ".join(RETURN_STATUS_VALUES), " | ".join(RETURN_VERDICT_VALUES))
    )
    lines.append(
        "A finding's own `verdict` takes %s, its `confidence` takes %s, and its "
        "`claim_type` takes %s; these differ from the return-level `verdict` above."
        % (
            " | ".join(VERDICT_VALUES),
            " | ".join(CONFIDENCE_VALUES),
            " | ".join(CLAIM_TYPE_VALUES),
        )
    )
    lines.append("Each list key holds objects with these fields:")
    for key, fields in RETURN_LIST_FIELDS:
        lines.append(
            "- %s: objects with %s; %s."
            % (key, ", ".join("`%s`" % field for field in fields), details[key])
        )
    if obligations:
        lines.append(
            "Obligation paths that must appear in `examined`: %s."
            % ", ".join(obligations)
        )
    return "\n".join(lines) + "\n"


def cmd_brief(args):
    led = Ledger(cwd=args.root)
    row = led.find_row(args.label)
    phase = args.phase or row.get("phase") or led.run.get("phase_order", ["work"])[0]
    row["phase"] = phase
    if phase not in led.run.get("phase_order", []):
        led.run.setdefault("phase_order", []).append(phase)

    body = (
        read_text(resolve_input_path(led, args.body_file))
        if args.body_file
        else (args.body or "")
    )
    shared = (
        read_text(resolve_input_path(led, args.shared_file))
        if args.shared_file
        else read_text(led.path("preamble.md"))
    )
    shared_hash = sha256_text(shared)
    recorded = led.run.setdefault("shared_blocks", {}).get(phase)
    if recorded and recorded != shared_hash:
        die("shared blocks differ within phase %s; refusing the brief" % phase)
    led.run["shared_blocks"][phase] = shared_hash

    perms = {"permits": {"paths": [], "commands": []}, "forbids": {"paths": [], "commands": []}}
    for bucket in ("permits", "forbids"):
        for kind in ("paths", "commands"):
            key = "%s_%s" % (bucket[:-1], kind[:-1])
            perms[bucket][kind] = list(getattr(args, key) or [])
    for kind in ("paths", "commands"):
        both = set(perms["permits"][kind]) & set(perms["forbids"][kind])
        if both:
            die("brief names %s under both permits and forbids: %s" % (kind, ", ".join(sorted(both))))

    obligations = list(args.obligation or [])
    relays = list(args.relay or [])
    input_versions = {"relayed": {}, "withheld": []}
    for relay in relays:
        upstream = led.row_or_none(relay)
        if not upstream or upstream.get("state") not in ("accepted", "inability"):
            die("relay %s names an upstream row that is not accepted" % relay)
        if not args.withheld and not os.path.isfile(
            led.path("returns", "%s.md" % relay)
        ):
            die(
                "relay %s has no return file at .agent_spinner/returns/%s.md; "
                "refusing brief %s" % (relay, relay, args.label)
            )
        led.run.setdefault("producers", {})[args.label] = relay

    pasted = list(args.pasted_from or [])
    for pasted_label in pasted:
        upstream = led.row_or_none(pasted_label)
        if not upstream or upstream.get("state") not in ("accepted", "inability"):
            die("pasted-from %s names an upstream row that is not accepted" % pasted_label)
        led.run.setdefault("pasted_from", {})[args.label] = pasted_label

    withheld_hashes = []
    if args.withheld:
        withheld_text = sys.stdin.read()
        withheld_hashes.append(sha256_text(withheld_text))
        # Only the hash reaches the run files. The blind row's input versions
        # carry the hash alone, and no path or body is recorded.
        led.run.setdefault("withheld_sources", {}).setdefault(args.label, []).append(
            {"hash": withheld_hashes[-1]}
        )
    input_versions["withheld"] = withheld_hashes

    # A checker shares its rules file byte for byte with its producer, wherever
    # the two rows sit: a relayed checker names its producer in `producers`, a
    # pasted one names it in `pasted_from`. Condition 9 and the close advisory
    # keep reading `producers` alone, so this fallback serves only this check.
    producer_for_rules = (relays[-1] if relays else "") or (
        pasted[-1] if pasted else ""
    )
    if producer_for_rules:
        producer_shared = led.run.setdefault("shared_hashes", {}).get(
            producer_for_rules
        )
        if producer_shared and producer_shared != shared_hash:
            die(
                "shared blocks differ from producer %s; refusing the brief"
                % producer_for_rules
            )
    led.run.setdefault("shared_hashes", {})[args.label] = shared_hash

    if args.kind:
        row["kind"] = args.kind

    if args.target and grouped_check_record(led, args.label) is not None:
        die(
            "grouped check row %s takes no single --target; use snapshot with its covered paths"
            % args.label
        )
    target = row.get("path") or args.target or ""
    refuse_writer_on_owned_target(led, row, target)
    if target:
        target = norm_path(led.root, target)
        if os.path.isabs(target) or target == ".." or target.startswith("../"):
            die(
                "brief target %s resolves outside the project; refusing row %s"
                % (target, args.label)
            )
        if row.get("kind") == "reader":
            reserved_keys = {
                rel.casefold() for rel in reserved_snapshot_input_paths(led)
            }
            candidates = [target]
            if args.target:
                extra = norm_path(led.root, args.target)
                if extra != target:
                    candidates.append(extra)
            for candidate in candidates:
                dest_rel = norm_path(
                    led.root,
                    led.path("snapshots", "inputs", args.label, candidate),
                )
                if dest_rel.casefold() in reserved_keys:
                    die(
                        "brief target %s resolves to reserved snapshot input %s; "
                        "refusing row %s" % (candidate, dest_rel, args.label)
                    )
        row["path"] = target
        recorded_dir = "snapshots" if row.get("kind") == "reader" else "baseline"
        src = os.path.join(led.root, target)
        if os.path.isfile(src):
            dest = os.path.join(led.path(recorded_dir, "inputs", args.label), target)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.copyfile(src, dest)
            record_copy_owner(led, dest, args.label)
            input_versions["target"] = file_hash(dest)
            input_versions["target_path"] = target

    if args.acceptance:
        spec = args.acceptance
        if "#" in spec:
            source_path, heading = spec.split("#", 1)
        else:
            source_path, heading = spec, ""
        full = os.path.join(led.root, source_path)
        if not os.path.isfile(full):
            die("acceptance source %s does not exist" % source_path)
        source_text = read_text(full)
        if heading:
            source_text = section_text(source_text, heading)
            if not source_text.strip():
                die(
                    "acceptance source %s has no section %r"
                    % (source_path, heading)
                )
        items = list_items(source_text)
        if not items:
            die("acceptance source %s carries no list items" % source_path)
        lines = checklist_lines(body)
        if len(lines) < len(items):
            die(
                "checklist has %d lines for %d acceptance items in %s"
                % (len(lines), len(items), source_path)
            )
        unmatched = [item for item in items if not any(item in line for line in lines)]
        if unmatched:
            die(
                "checklist misses acceptance items: %s" % "; ".join(unmatched)
            )
        source_rel = norm_path(led.root, full)
        if os.path.isabs(source_rel) or source_rel == ".." or source_rel.startswith("../"):
            die(
                "acceptance source %s resolves outside the project; refusing"
                % source_path
            )
        accepted_dest = os.path.join(
            led.path("snapshots", "inputs", args.label), source_rel
        )
        dest_rel = norm_path(led.root, accepted_dest)
        reserved_keys = {
            rel.casefold() for rel in reserved_snapshot_input_paths(led)
        }
        if (
            dest_rel.casefold() in reserved_keys
            or source_rel.casefold() in reserved_keys
        ):
            die(
                "acceptance source %s resolves to reserved snapshot input %s; refusing"
                % (source_path, dest_rel)
            )
        os.makedirs(os.path.dirname(accepted_dest), exist_ok=True)
        shutil.copyfile(full, accepted_dest)
        record_copy_owner(led, accepted_dest, args.label)
        input_versions["acceptance"] = file_hash(accepted_dest)
        input_versions["acceptance_path"] = norm_path(led.root, accepted_dest)
        if heading:
            input_versions["acceptance_heading"] = heading

    token = short_hash(led.run.get("baseline_commit", "") + args.label + body + shared)
    led.run.setdefault("brief_tokens", {})[args.label] = token
    led.run.setdefault("obligations", {})[args.label] = obligations
    led.run.setdefault("permissions", {})[args.label] = perms
    if args.depth is not None:
        led.run.setdefault("depths", {})[args.label] = int(args.depth)

    snapshot_base = led.path("snapshots", "inputs", args.label)
    clear_reserved_snapshot_inputs(led, args.label)
    materialized = []
    if relays and not args.withheld:
        for relay in relays:
            src = led.path("returns", "%s.md" % relay)
            rel = os.path.join("returns", "%s.md" % relay)
            dest = os.path.join(snapshot_base, rel)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.copyfile(src, dest)
            record_copy_owner(led, dest, args.label)
            input_versions["relayed"][relay] = file_hash(dest)
            materialized.append(dest)
        for name, key in (("request.txt", "request"), ("intent.md", "intent")):
            src = led.path(name)
            if os.path.isfile(src):
                dest = os.path.join(snapshot_base, name)
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                shutil.copyfile(src, dest)
                record_copy_owner(led, dest, args.label)
                input_versions[key] = file_hash(dest)
                input_versions[key + "_path"] = norm_path(led.root, dest)
                materialized.append(dest)

    checker = bool(args.checker) or row.get("role") in ("check", "checker")
    warning = ""
    if checker:
        lowered = (shared + "\n" + body).lower()
        hits = [word for word in STEERING_WORDS if word in lowered]
        if hits:
            warning = "warning: checker brief carries steering words: %s\n" % ", ".join(hits)

    closing = [render_return_block(led, args.label, token).rstrip("\n")]
    if materialized:
        closing.insert(
            0,
            "Read these materialized inputs at their absolute paths: %s"
            % ", ".join(materialized),
        )
    writable = bool(row.get("path")) or bool(perms["permits"]["paths"])
    if writable and row_is_writer(row):
        closing.append(
            "Return channel: write %s as your last act; that file holds the return "
            "json block and then the line END %s as its last line."
            % (led.path("returns", "%s.md" % args.label), args.label)
        )
    else:
        closing.append(
            "Return channel: end your final message with the return json block "
            "and then the line END %s as its last line." % args.label
        )
    closing.append("Delegate no part of your item; perform your own item.")
    closing.append("Capabilities stated as facts: use only what this brief establishes.")
    closing.append("Bound: %d seconds." % int(led.run.get("bound", 900)))

    text = (
        "# Brief %s\n\nphase: %s\nrole: %s\nitem: %s\n\n%s\n\n%s\n\n%s\n%s"
        % (
            args.label,
            phase,
            row.get("role", ""),
            row.get("item", ""),
            shared,
            body,
            render_permission_block(perms),
            "\n".join(closing) + "\n",
        )
    )
    dest = led.path("briefs", "%s.txt" % args.label)
    prior_hash = row.get("brief_hash", "")
    superseded = ""
    if os.path.exists(dest):
        attempts_dir = led.path("attempts")
        os.makedirs(attempts_dir, exist_ok=True)
        attempt = 1
        while os.path.exists(os.path.join(attempts_dir, "%s.%d.txt" % (args.label, attempt))):
            attempt += 1
        superseded = "attempts/%s.%d.txt" % (args.label, attempt)
        shutil.move(dest, os.path.join(led.run_dir, superseded))
    atomic_write(dest, text)
    row["brief_hash"] = sha256_text(text)
    row["input_versions"] = json.dumps(input_versions, sort_keys=True)
    row["stamp_owner"] = args.stamp_owner or row.get("stamp_owner", "")
    led.save()
    if superseded:
        # A re-brief is a ledger event, so a corrected brief is recorded rather
        # than reconstructed by hand from a brief the second call overwrote.
        led.append(
            {
                "type": "rebrief",
                "label": args.label,
                "phase": phase,
                "attempt": superseded.rsplit(".", 2)[-2],
                "superseded": superseded,
                "superseded_hash": prior_hash,
                "brief_hash": row["brief_hash"],
            }
        )
    if warning:
        sys.stderr.write(warning)
    print("brief: %s" % args.label)
    print("token: %s" % token)
    return 0


# ---------------------------------------------------------------------------
# dispatch
# ---------------------------------------------------------------------------


def row_is_writer(row):
    return row.get("kind") in ("writer", "write", "produce") or row.get("role") in (
        "produce",
        "write",
        "writer",
    )


def row_is_checker(row):
    return row.get("kind") in ("check", "checker", "recheck") or row.get("role") in (
        "check",
        "checker",
        "verify",
        "verifier",
        "recheck",
    )


def classified_labels(led):
    """Rows closed by ``accept --classify`` that no later accept re-closed."""
    classified = set()
    accepted = set()
    for rec in led.records():
        if rec.get("type") == "classification":
            classified.add(rec.get("label"))
        elif rec.get("type") == "accept":
            accepted.add(rec.get("label"))
    return classified - accepted


def next_narrowing_gate_id(led):
    """Return the next deterministic narrowing gate id, never reused."""
    existing = set()
    highest = 0
    for rec in led.records():
        if rec.get("type") == "user_gate":
            gate_id = rec.get("id")
            existing.add(gate_id)
            match = re.match(r"^narrowing:(\d+)$", str(gate_id or ""))
            if match:
                highest = max(highest, int(match.group(1)))
        elif rec.get("type") == "gate_answered":
            existing.add(rec.get("gate_id"))
    number = highest + 1
    while "narrowing:%d" % number in existing:
        number += 1
    return "narrowing:%d" % number


def narrowing_drops(led):
    """Every label a narrowing's ``drops`` list names, old string shape included."""
    drops = set()
    for rec in led.records():
        if rec.get("type") != "narrowing":
            continue
        value = rec.get("drops") or []
        if isinstance(value, str):
            value = value.split(",")
        for label in value:
            label = str(label).strip()
            if label:
                drops.add(label)
    return drops


def grouped_check_record(led, label):
    """Return the ledger check record carrying a grouped row's covered paths."""
    for rec in led.records():
        if (
            rec.get("type") == "check"
            and rec.get("label") == label
            and isinstance(rec.get("paths"), list)
        ):
            return rec
    return None


def grouped_label_for_path(led, rel):
    """Return the label of an existing grouped check row covering ``rel``."""
    for rec in led.records():
        if rec.get("type") != "check" or not isinstance(rec.get("paths"), list):
            continue
        for path in rec.get("paths"):
            if path and norm_path(led.root, path) == rel:
                return rec.get("label")
    return ""


def check_labels_for_path(led, rel):
    """Return every check label covering a changed path, per-path or grouped."""
    labels = []
    for other in led.rows:
        if other.get("label", "").startswith("check:") and other.get("path"):
            if norm_path(led.root, other.get("path")) == rel and other.get("label") not in labels:
                labels.append(other.get("label"))
    for rec in led.records():
        if rec.get("type") != "check" or not isinstance(rec.get("paths"), list):
            continue
        for path in rec.get("paths"):
            if path and norm_path(led.root, path) == rel and rec.get("label") not in labels:
                labels.append(rec.get("label"))
    return labels


def writer_unchecked(led, row, classified, narrowed):
    """A writer row the wave cap counts as unchecked.

    In-flight writers always count. A written (accepted) writer counts until an
    accepted check from another row covers its path; a writer with no unit path
    carries no path any check can cover, so it stops counting once accepted. A
    classified check row covers its path only when a narrowing names it, as
    ``change_covered`` reads it. An accepted grouped check row covers every
    path its check record's ``paths`` list names.
    """
    state = row.get("state")
    if state == "dispatched":
        return True
    if state != "accepted" or not row.get("path"):
        return False
    rel = norm_path(led.root, row.get("path"))
    for other in led.rows:
        if other.get("label") == row.get("label"):
            continue
        if other.get("state") != "accepted" or not row_is_checker(other):
            continue
        if other.get("label") in classified and other.get("label") not in narrowed:
            continue
        if other.get("path") and norm_path(led.root, other.get("path")) == rel:
            return False
        grouped = grouped_check_record(led, other.get("label"))
        if grouped is not None:
            for covered in grouped.get("paths") or []:
                if covered and norm_path(led.root, covered) == rel:
                    return False
    return True


def refuse_writer_on_owned_target(led, row, target):
    """Refuse a writer on an owned target until an answered fork names the path."""
    if not row_is_writer(row) or not target:
        return
    rel = norm_path(led.root, target)
    if led.owned_target_for(rel) is None:
        return
    if led.answered_fork_paths(rel):
        return
    die(
        "writer %s targets owned path %s; an answered fork naming the path must precede it"
        % (row.get("label"), rel)
    )


def cmd_dispatch(args):
    led = Ledger(cwd=args.root)
    if os.path.exists(led.path("STOP")):
        die("STOP is present; nothing new is dispatched")
    row = led.find_row(args.label)
    if row.get("phase") == "probe" and not led.run:
        die("probe row needs an open run; run init first")
    # An unreturned row is terminal and still earns the contract's single
    # re-invocation, so it is the one terminal state a dispatch moves back to
    # dispatched. The attempt cap below refuses a third dispatch.
    if row.get("state") in ("accepted", "inability", "failed", "dropped"):
        die("row %s is already terminal (%s)" % (args.label, row.get("state")))
    # An attach updates a row already dispatched for its current pass. It
    # consumes no attempt, re-gates nothing, and keeps dispatched_at, so it
    # runs before the attempt cap, the writer guards, and the repair and
    # recheck guards.
    if row.get("state") == "dispatched":
        changes = {}
        if args.helper_id is not None and args.helper_id != row.get("helper_id", ""):
            changes["helper_id"] = args.helper_id
        if args.model is not None and args.model != row.get("model_req", ""):
            changes["model_req"] = args.model
        if args.effort is not None and args.effort != row.get("effort_req", ""):
            changes["effort_req"] = args.effort
        if args.route is not None and args.route != row.get("spawn_route", ""):
            changes["spawn_route"] = args.route
        if args.delivery is not None and args.delivery != row_delivery(row):
            changes["delivery"] = args.delivery
        if not changes:
            die(
                "row %s is already dispatched; a plain repeat dispatch is refused, "
                "attach the host helper id with dispatch LABEL --helper-id ID "
                "(for example dispatch %s --helper-id ID)"
                % (args.label, args.label)
            )
        for field, value in changes.items():
            row[field] = value
        led.append(
            {
                "type": "dispatch_attach",
                "label": args.label,
                "kind": row.get("kind"),
                "path": row.get("path"),
                "item": row.get("item"),
                "attempt": row.get("attempts"),
                "route": row.get("spawn_route"),
                "helper_id": row.get("helper_id"),
                "delivery": row_delivery(row),
                "changed": sorted(changes),
            }
        )
        led.save()
        print("attached: %s" % args.label)
        return 0
    if int(row.get("attempts") or 0) >= 2:
        die("row %s already had two attempts; a third is refused" % args.label)

    if row_is_writer(row):
        refuse_writer_on_owned_target(led, row, row.get("path"))
        wave = int(led.run.get("wave_size", 2))
        classified = classified_labels(led)
        narrowed = narrowing_drops(led)
        unchecked = [
            r
            for r in led.rows
            if row_is_writer(r) and writer_unchecked(led, r, classified, narrowed)
        ]
        if len(unchecked) >= wave:
            die("wave size %d reached: %d written rows are unchecked" % (wave, len(unchecked)))
        if led.open_gates():
            die("a user gate is open; a writer row waits for its answer")

    if row.get("kind") == "repair" and row.get("path"):
        prior = [
            rec
            for rec in led.records()
            if rec.get("type") == "dispatch"
            and rec.get("kind") == "repair"
            and rec.get("path") == row.get("path")
        ]
        if prior:
            die("path %s was already repaired once; a second repair is refused" % row.get("path"))
    if row.get("kind") == "recheck":
        prior = [
            rec
            for rec in led.records()
            if rec.get("type") == "dispatch"
            and rec.get("kind") == "recheck"
            and rec.get("path") == row.get("path")
        ]
        if prior:
            die("item %s was already re-checked once; a second re-check is refused" % row.get("item"))

    # A probe row is the phase:probe, kind:probe row init_probe writes. A row
    # from init --phase probe carries phase:probe with kind writer or reader,
    # so it is non-probe and needs a rendered, hashed brief like any other row.
    if not (row.get("phase") == "probe" and row.get("kind") == "probe"):
        if not os.path.isfile(led.path("briefs", "%s.txt" % args.label)):
            die(
                "brief for row %s is missing at briefs/%s.txt; run brief first"
                % (args.label, args.label)
            )
        if not (row.get("brief_hash") or "").strip():
            die(
                "brief for row %s is unhashed (empty brief_hash); run brief first"
                % args.label
            )

    row["state"] = "dispatched"
    row["attempts"] = str(int(row.get("attempts") or 0) + 1)
    row["dispatched_at"] = now_utc_precise()
    row["spawn_route"] = args.route or row.get("spawn_route") or "generic"
    row["helper_id"] = args.helper_id or row.get("helper_id", "")
    row["model_req"] = args.model if args.model is not None else row.get("model_req", "")
    row["effort_req"] = args.effort if args.effort is not None else row.get("effort_req", "")
    delivery = args.delivery if args.delivery is not None else row_delivery(row)
    row["delivery"] = delivery
    led.append(
        {
            "type": "dispatch",
            "label": args.label,
            "kind": row.get("kind"),
            "path": row.get("path"),
            "item": row.get("item"),
            "attempt": row["attempts"],
            "route": row["spawn_route"],
            "helper_id": row["helper_id"],
            "delivery": delivery,
        }
    )
    led.save()
    print("dispatched: %s" % args.label)
    return 0


# ---------------------------------------------------------------------------
# accept
# ---------------------------------------------------------------------------


def fenced_blocks(text):
    pattern = re.compile(r"```([A-Za-z0-9_-]*)[ \t]*\n(.*?)\n```", re.S)
    return pattern.findall(text)


def is_empty_html_comment(value):
    if not isinstance(value, str):
        return False
    match = HTML_COMMENT_RE.match(value.strip())
    return bool(match) and not match.group(1).strip()


def is_placeholder(value):
    if value is None:
        return True
    if not isinstance(value, str):
        return False
    text = value.strip()
    if not text:
        return True
    if text in ("...", "\u2026"):
        return True
    # A non-empty HTML comment is a quoted line even when its only text is a
    # marker word; an empty or whitespace-only comment stays a placeholder.
    comment = HTML_COMMENT_RE.match(text)
    if comment:
        return not comment.group(1).strip()
    tag = re.match(r"^<([^>]+)>$", text)
    if tag:
        interior = tag.group(1)
        if interior in ("...", "\u2026"):
            return True
        if re.match(r"^[a-z][a-z0-9_-]*$", interior):
            return True
    core = text.strip(PLACEHOLDER_EDGE_CHARS).lower()
    return core in PLACEHOLDER_MARKERS


ANSI_CSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
ANSI_OSC_RE = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")


def strip_ansi(text):
    """Remove ANSI CSI and OSC escape sequences from text."""
    text = ANSI_CSI_RE.sub("", text)
    return ANSI_OSC_RE.sub("", text)


def recorded_input_path(led, label, rel):
    candidates = [
        led.path("snapshots", "inputs", label, rel),
        led.path("baseline", "inputs", label, rel),
        led.path("baseline", "copies", rel),
    ]
    for path in candidates:
        if os.path.isfile(path):
            return path
    return ""


def recorded_copy_path(led, label, rel):
    """Return the recorded copy at rel when rel already lies under a copy tree."""
    for parts in (("snapshots", "inputs", label), ("baseline", "inputs", label)):
        base = norm_path(led.root, led.path(*parts))
        if (rel == base or rel.startswith(base + "/")) and copy_owner_label(
            led, rel, label
        ) == label:
            path = os.path.join(led.root, rel)
            return path if os.path.isfile(path) else ""
    base = norm_path(led.root, led.path("baseline", "copies"))
    if rel == base or rel.startswith(base + "/"):
        path = os.path.join(led.root, rel)
        return path if os.path.isfile(path) else ""
    return ""


def examined_coverage_path(led, label, raw):
    """Return the repo-relative original path an examined entry names."""
    if is_placeholder(raw):
        return raw
    return snapshot_input_original(led, label, norm_path(led.root, raw))


def validate_return(led, row, text, source):
    errors = []
    label = row.get("label", "")
    stripped = text.rstrip("\n").rstrip()
    lines = [line.rstrip() for line in stripped.splitlines() if line.strip()]
    end_ok = bool(lines) and lines[-1] == "END %s" % label
    if not end_ok:
        errors.append("missing END line (expected END %s)" % label)

    blocks = fenced_blocks(text)
    if len(blocks) != 1:
        errors.append("block count is %d, expected exactly one" % len(blocks))
        return errors, None
    language, body = blocks[0]
    try:
        data = json.loads(body)
    except ValueError as exc:
        errors.append("json block is unreadable: %s" % exc)
        return errors, None
    if not isinstance(data, dict):
        errors.append("json block is not an object")
        return errors, None

    if data.get("label") != label:
        errors.append("echoed label %r disagrees with %r" % (data.get("label"), label))
    token = led.run.get("brief_tokens", {}).get(label, "")
    if not token or data.get("brief") != token:
        errors.append("brief token disagrees with the roster")

    for key in RETURN_KEYS:
        if key not in data:
            errors.append("required key missing: %s" % key)
    if data.get("status") not in RETURN_STATUS_VALUES:
        errors.append("status %r is outside done|inability" % data.get("status"))
    if data.get("verdict") not in RETURN_VERDICT_VALUES:
        errors.append("verdict %r is outside pass|fail" % data.get("verdict"))

    examined_fields = RETURN_LIST_KEY_FIELDS["examined"]
    examined = data.get("examined") or []
    if not isinstance(examined, list):
        errors.append("examined is not a list")
        examined = []
    examined_paths = []
    snapshot_entry = (led.run.get("snapshots") or {}).get(label) or {}
    if not isinstance(snapshot_entry, dict):
        snapshot_entry = {}
    snapshot_paths = set(snapshot_entry.get("paths") or [])
    snapshot_path_times = snapshot_entry.get("paths_at") or {}
    if not isinstance(snapshot_path_times, dict):
        snapshot_path_times = {}
    fallback_snapshot_time = snapshot_entry.get("snapshotted_at")
    dispatched_time = parse_utc(row.get("dispatched_at"))
    for entry in examined:
        if not isinstance(entry, dict):
            errors.append("examined entry is not an object")
            continue
        path = entry.get(examined_fields[0], "")
        how = entry.get(examined_fields[1], "")
        receipt = entry.get(examined_fields[2], "")
        examined_paths.append(examined_coverage_path(led, label, path))
        if is_placeholder(path):
            errors.append("examined path is a placeholder: %r" % path)
        if how not in EXAMINED_HOW_VALUES:
            errors.append("examined how %r is outside full|searched|unreachable" % how)
        if is_empty_html_comment(receipt):
            errors.append("examined receipt is a placeholder for %s" % path)
            continue
        needle = strip_ansi(receipt).strip()
        if not needle:
            errors.append(
                "examined receipt for %s has no visible text after stripping ANSI escape sequences"
                % path
            )
            continue
        snapshot_rel = norm_path(led.root, path)
        if os.path.isabs(snapshot_rel) or snapshot_rel == ".." or snapshot_rel.startswith("../"):
            errors.append(
                "examined %s resolves outside the recorded input tree" % path
            )
            continue
        mapped_rel = snapshot_input_original(led, label, snapshot_rel)
        timed_rel = mapped_rel if mapped_rel in snapshot_paths else snapshot_rel
        snapshot_stamp = snapshot_path_times.get(timed_rel, fallback_snapshot_time)
        snapshot_time = parse_utc(snapshot_stamp)
        if (
            snapshot_time is not None
            and dispatched_time is not None
            and timed_rel in snapshot_paths
            and snapshot_time > dispatched_time
        ):
            errors.append(
                "examined %s has a post-dispatch snapshot: snapshotted_at %s is later than dispatched_at %s"
                % (path, snapshot_stamp, row.get("dispatched_at"))
            )
            continue
        recorded = recorded_copy_path(led, label, snapshot_rel) or recorded_input_path(
            led, label, mapped_rel
        )
        if not recorded:
            if is_placeholder(receipt):
                errors.append("examined receipt is a placeholder for %s" % path)
            else:
                errors.append("examined %s has no recorded input version" % path)
            continue
        recorded_text = strip_ansi(read_text(recorded))
        needle = strip_ansi(receipt).strip() if isinstance(receipt, str) else ""
        found = bool(needle) and needle in recorded_text
        if not found and is_placeholder(receipt):
            errors.append("examined receipt is a placeholder for %s" % path)
            continue
        if not found:
            errors.append("receipt for %s is missing from the recorded input version" % path)

    obligations = led.run.get("obligations", {}).get(label, []) or []
    for required in obligations:
        if required not in examined_paths and norm_path(led.root, required) not in examined_paths:
            errors.append("examined list does not cover obligation %s" % required)

    checklist_fields = RETURN_LIST_KEY_FIELDS["checklist"]
    checklist = data.get("checklist") or []
    if not isinstance(checklist, list):
        errors.append("checklist is not a list")
        checklist = []
    for entry in checklist:
        if not isinstance(entry, dict):
            errors.append("checklist entry is not an object")
            continue
        verdict = entry.get(checklist_fields[0])
        if verdict not in CHECKLIST_VERDICT_VALUES:
            errors.append("checklist verdict %r is outside pass|fail" % verdict)
        span = entry.get(checklist_fields[1], "")
        if is_placeholder(span):
            errors.append("checklist line cites a placeholder span: %r" % span)
        elif verdict == "pass" and not str(span).strip():
            errors.append("a passing checklist line cites no span")

    finding_fields = RETURN_LIST_KEY_FIELDS["findings"]
    for finding in data.get("findings") or []:
        if not isinstance(finding, dict):
            errors.append("finding is not an object")
            continue
        for key in FINDING_REQUIRED_FIELDS:
            if is_placeholder(finding.get(key)):
                errors.append("finding %s is a placeholder or missing" % key)
        recorded_defaults = finding.setdefault("defaults", [])
        for key, default in FINDING_DEFAULT_FIELDS:
            if is_placeholder(finding.get(key)):
                finding[key] = default
                if key not in recorded_defaults:
                    recorded_defaults.append(key)
        if finding.get("verdict") not in VERDICT_VALUES:
            errors.append(
                "finding verdict %r is outside the C2 set" % finding.get("verdict")
            )
        if finding.get("confidence") not in CONFIDENCE_VALUES:
            errors.append(
                "finding confidence %r is outside the C2 set"
                % finding.get("confidence")
            )
        if finding.get("claim_type") not in CLAIM_TYPE_VALUES:
            errors.append(
                "finding claim_type %r is outside the C8 set"
                % finding.get("claim_type")
            )
        ladder = led.run.get("severity_ladder", [])
        if ladder and finding.get("severity") not in ladder:
            errors.append("finding severity %r is outside the ladder" % finding.get("severity"))

    withheld = led.run.get("withheld_sources", {}).get(label, [])
    if withheld:
        seen = data.get("withheld_seen") or []
        recorded = set(item.get("hash") for item in withheld)
        for value in seen:
            if value in recorded:
                errors.append("a blind row returned the withheld text it must not see")

    fork_fields = RETURN_LIST_KEY_FIELDS["forks"]
    for fork in data.get("forks") or []:
        if not isinstance(fork, dict):
            errors.append("fork is not an object")
            continue
        if is_placeholder(fork.get(fork_fields[0])):
            errors.append("fork issue is a placeholder")
        options = fork.get(fork_fields[1]) or []
        if not isinstance(options, list) or not (
            FORK_OPTION_MIN <= len(options) <= FORK_OPTION_MAX
        ):
            errors.append("fork needs two to four options")
            options = []
        seen_option_ids = set()
        for option in options:
            if not isinstance(option, dict):
                errors.append("fork option is not an object")
                continue
            option_id = option.get(FORK_OPTION_FIELDS[0])
            if is_placeholder(option_id):
                errors.append("fork option id is a placeholder or missing")
                continue
            if str(option_id) in seen_option_ids:
                errors.append("fork option id %r repeats" % option_id)
            seen_option_ids.add(str(option_id))
            for field in FORK_OPTION_FIELDS[1:]:
                if is_placeholder(option.get(field)):
                    errors.append("fork option %r has no %s" % (option_id, field))
        if is_placeholder(fork.get(fork_fields[2])):
            errors.append("fork preferred end state is a placeholder")
        passages = fork.get("passages")
        if not isinstance(passages, list) or not passages:
            errors.append(
                "fork carries no anchored passage: add one or more `passages` "
                "entries, each with its `text` and `anchor`"
            )
        else:
            for passage in passages:
                if not isinstance(passage, dict):
                    errors.append("fork passage is not an object")
                    continue
                if is_placeholder(passage.get("text")):
                    errors.append("fork passage text is a placeholder")
                if is_placeholder(passage.get("anchor")):
                    errors.append("fork passage anchor is a placeholder")

    objection_fields = RETURN_LIST_KEY_FIELDS["objections"]
    objections = data.get("objections") or []
    if not isinstance(objections, list):
        errors.append("objections is not a list")
        objections = []
    for entry in objections:
        if not isinstance(entry, dict):
            errors.append("objection is not an object")
            continue
        if is_placeholder(entry.get(objection_fields[0])):
            errors.append("objection text is a placeholder")
        _, fork = resolve_fork_entry(data, entry.get(objection_fields[1]))
        if fork is None:
            errors.append("objection names no fork: %r" % entry.get(objection_fields[1]))
            continue
        option_ids = set(
            str(option.get(FORK_OPTION_FIELDS[0]))
            for option in (fork.get(fork_fields[1]) or [])
            if isinstance(option, dict) and option.get(FORK_OPTION_FIELDS[0]) is not None
        )
        if str(entry.get(objection_fields[2])) not in option_ids:
            errors.append(
                "objection option %r names no option of fork %r"
                % (entry.get(objection_fields[2]), entry.get(objection_fields[1]))
            )

    return errors, data


def accept_probe(led, args):
    label = args.label
    row = led.row_or_none(label)
    if not row or row.get("phase") != "probe":
        die("%s is not a probe row" % label)
    text, source = read_accept_text(led, args)
    if not text.rstrip().endswith("END %s" % label):
        die("probe return %s does not end with END %s" % (label, label))
    try:
        versions = json.loads(row.get("input_versions") or "{}")
    except ValueError:
        versions = {}
    token = versions.get("token", "")
    blocks = fenced_blocks(text)
    data = None
    if blocks:
        try:
            data = json.loads(blocks[0][1])
        except ValueError:
            data = None
    if data is None:
        try:
            data = json.loads(text)
        except ValueError:
            die("probe return %s is not readable json" % label)
    if token and data.get("brief") != token:
        die("probe return %s does not echo the brief token" % label)
    raw_caps = data.get("capabilities")
    if "capabilities" in data and not isinstance(raw_caps, dict):
        die(
            "probe return %s carries a non-object capabilities value %r"
            % (label, raw_caps)
        )
    caps = {}
    if "capabilities" in data:
        # A return carrying a `capabilities` object reads capabilities from that
        # object alone and ignores the other top-level keys, so a helper can add
        # notes or evidence beside it. Reading from the object alone makes the
        # old nested/top-level conflict check unreachable, so it is dropped.
        source_caps = raw_caps or {}
    else:
        # A return without a `capabilities` object keeps the flat form: every
        # top-level key outside the reserved set is one capability.
        reserved = (
            set(RETURN_KEYS)
            | set(RECORD_LISTS)
            | set(PROBE_FIXED_VALUES)
            | {"capabilities"}
        )
        source_caps = {}
        for key, value in data.items():
            if key in reserved:
                continue
            if not isinstance(value, str):
                die("probe capability %s has non-string value %r" % (key, value))
            source_caps[key] = value
    for key, value in source_caps.items():
        if isinstance(value, str):
            caps[key] = value.strip().lower().replace(" ", "_")
        else:
            caps[key] = value
    declared = (row.get("read_only_declared") or "").strip()
    if declared == "readonly":
        caps["read_only"] = "established"
        caps["read_only_source"] = "role-metadata"
    else:
        caps["read_only"] = "unverified"
        caps["read_only_source"] = "none"
    if args.observed_model:
        caps["model"] = "observed"
    else:
        caps["model"] = "unobserved"
    if args.observed_effort:
        caps["depth"] = "observed"
    else:
        caps["depth"] = "unobserved"
    for key, value in list(caps.items()):
        allowed = PROBE_FIXED_VALUES.get(key, PROBE_CAPABILITY_VALUES)
        if value not in allowed:
            die(
                "probe capability %s has value %r outside %s"
                % (key, value, " | ".join(allowed))
            )
    missing = []
    if not any(
        "delegat" in key.lower() or "spawn" in key.lower() for key in caps
    ):
        missing.append("delegation_surface")
    for required in ("depth_control", "concurrency"):
        if required not in caps:
            missing.append(required)
    if missing:
        die(
            "probe return %s is missing required capabilities: %s"
            % (label, ", ".join(missing))
        )
    import_records(led, row, data)
    probe_path = led.path("probe.json")
    store = {}
    if os.path.exists(probe_path):
        try:
            store = json.loads(read_text(probe_path))
        except ValueError:
            store = {}
    store[label] = caps
    atomic_write(probe_path, json.dumps(store, indent=2, sort_keys=True) + "\n")
    row["state"] = "accepted"
    row["source"] = source
    row["returned_at"] = now_utc()
    row["model_obs"] = "observed" if args.observed_model else "unobserved"
    row["effort_obs"] = "observed" if args.observed_effort else "unobserved"
    led.save_rows()
    print("probe accepted: %s" % label)
    for key in sorted(caps):
        print("%s: %s" % (key, caps[key]))
    return 0


def extract_log_message(text):
    """Return the last host-log ``result`` payload, or an empty string."""
    message = ""
    for line in text.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            data = json.loads(line)
        except ValueError:
            continue
        if isinstance(data, dict) and isinstance(data.get("result"), str):
            message = data["result"]
    return message


def read_accept_text(led, args):
    label = args.label
    dest = led.path("returns", "%s.md" % label)
    if args.stdin is not None:
        raw = sys.stdin.read()
        source = args.source or "relayed"
        text = raw
        if source == "log":
            extracted = extract_log_message(raw)
            if extracted:
                text = extracted
        atomic_write(dest, text)
        return text, source
    if args.log:
        raw = read_text(resolve_input_path(led, args.log))
        text = extract_log_message(raw) or raw
        atomic_write(dest, text)
        return text, "log"
    return read_text(dest), "file"


def import_records(led, row, data):
    label = row.get("label", "")
    producer = led.run.get("producers", {}).get(label, "") or led.run.get(
        "pasted_from", {}
    ).get(label, "")
    for listname in RECORD_LISTS:
        values = data.get(listname) or []
        if not isinstance(values, list):
            continue
        singular = listname[:-1] if listname.endswith("s") else listname
        for idx, item in enumerate(values):
            if not isinstance(item, dict):
                item = {"text": str(item)}
            rec = dict(item)
            rec["id"] = "%s:%s:%d" % (label, listname, idx)
            rec["row"] = label
            rec["label"] = label
            rec["list"] = listname
            if listname == "findings":
                rec["type"] = "finding"
            elif listname == "forks":
                rec["type"] = "fork"
            elif listname == "objections":
                rec["type"] = "objection"
                fork_index, _ = resolve_fork_entry(data, rec.get("fork"))
                if fork_index is not None:
                    rec["fork_ref"] = rec.get("fork")
                    rec["fork"] = "%s:forks:%d" % (label, fork_index)
            elif listname == "confirmations":
                rec["type"] = "confirmation"
                rec["provenance"] = "recall-confirmed" if producer else "independently surfaced"
                if not producer:
                    rec["provenance"] = "independently surfaced"
            else:
                rec["type"] = singular
            led.append(rec)


def small_return_warning(led, label, text):
    sizes = []
    returns_dir = led.path("returns")
    if os.path.isdir(returns_dir):
        for name in os.listdir(returns_dir):
            if not name.endswith(".md") or name[:-3] == label:
                continue
            full = os.path.join(returns_dir, name)
            if os.path.isfile(full):
                sizes.append(os.path.getsize(full))
    if not sizes:
        return ""
    sizes.sort()
    median = sizes[len(sizes) // 2]
    size = len(text.encode("utf-8"))
    if median and size * 4 < median:
        return (
            "warning: return for %s is far smaller than its siblings "
            "(%d bytes against a median of %d)\n" % (label, size, median)
        )
    return ""


def load_log_format(path):
    """Read the caller's log-format description and refuse a broken one."""
    text = read_text(path)
    if not text.strip():
        die("log-format description %s is empty or unreadable" % path)
    try:
        data = json.loads(text)
    except ValueError as exc:
        die("log-format description %s is not valid json: %s" % (path, exc))
    if not isinstance(data, dict):
        die("log-format description %s is not a json object" % path)
    if not data.get("calls"):
        die("log-format description %s names no calls key path" % path)
    kinds = data.get("kinds")
    if not isinstance(kinds, dict) or not kinds:
        die("log-format description %s names no kinds map" % path)
    return data


def next_audit_incident_index(led, label):
    """Return the first audit-incident index this label has not recorded yet.

    Two audits of one row each append incidents, so the index has to continue
    from the incidents already on the ledger rather than restart at zero.
    """
    prefix = "%s:audit-incidents:" % label
    nxt = 0
    for rec in led.records():
        if rec.get("type") != "incident" or rec.get("label") != label:
            continue
        ident = str(rec.get("id", ""))
        if not ident.startswith(prefix):
            continue
        try:
            nxt = max(nxt, int(ident[len(prefix):]) + 1)
        except ValueError:
            continue
    return nxt


def audit_helper_log(led, row, args):
    """Read a helper's own log through the caller's description."""
    label = row.get("label", "")
    if not args.log:
        die("--log-format needs --log PATH naming the helper's log")
    log_path = resolve_input_path(led, args.log)
    fmt = load_log_format(resolve_input_path(led, args.log_format))
    if not os.path.isfile(log_path):
        die("log %s is unreadable" % args.log)
    raw = read_text(log_path)
    records = []
    for line in raw.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            records.append(json.loads(line))
        except ValueError:
            continue
    if not records:
        die("log %s carries no json records" % args.log)

    kinds = {}
    for kind, names in fmt.get("kinds", {}).items():
        for name in names or []:
            kinds[str(name)] = kind
    lower, upper = led.row_window(row)
    admitted = led.admitted_inputs(row)
    full_reads = []
    partial_reads = []
    outside_reads = []
    ledger_calls = []
    spawn_calls = []
    matched = 0
    calls_seen = 0

    for record in records:
        if not isinstance(record, dict):
            continue
        if args.own_session:
            stamp = first_value(record, fmt.get("time") or "")
            when = parse_utc(str(stamp)) if stamp is not None else None
            if when is None:
                continue
            if lower is not None and when < lower:
                continue
            if upper is not None and when > upper:
                continue
        else:
            keep = True
            for key, value in (fmt.get("match") or {}).items():
                if value not in path_values(record, key):
                    keep = False
                    break
            if not keep:
                continue
        matched += 1
        for call in path_values(record, fmt.get("calls")):
            if not isinstance(call, dict):
                continue
            name = first_value(call, fmt.get("name") or "name")
            if name is None:
                continue
            kind = kinds.get(str(name))
            if kind is None:
                continue
            calls_seen += 1
            arguments = first_value(call, fmt.get("args") or "args")
            if not isinstance(arguments, dict):
                arguments = {}
            if kind == "read":
                path = ""
                for key in fmt.get("path_args") or []:
                    value = first_value(arguments, key)
                    if isinstance(value, str) and value:
                        path = value
                        break
                if not path:
                    continue
                rel = norm_path(led.root, path)
                partial = any(
                    first_value(arguments, key) is not None
                    for key in (fmt.get("partial_args") or [])
                )
                if partial:
                    partial_reads.append(rel)
                else:
                    full_reads.append(rel)
                if rel not in admitted:
                    outside_reads.append(rel)
            elif kind == "shell":
                command = ""
                for key in fmt.get("command_args") or []:
                    value = first_value(arguments, key)
                    if isinstance(value, str) and value:
                        command = value
                        break
                if "run_ledger.py" in command:
                    ledger_calls.append(command)
            elif kind == "spawn":
                spawn_calls.append(str(name))

    if matched == 0 or calls_seen == 0:
        die("log-format description matched no tool call in %s" % args.log)

    if args.own_session:
        # The orchestrator's own log carries its own ledger calls and reads.
        # At the inline floor neither is a containment incident.
        outside_reads = []
        ledger_calls = []
        spawn_calls = []

    led.append(
        {
            "type": "audit",
            "label": label,
            "full_reads": sorted(set(full_reads)),
            "partial_reads": sorted(set(partial_reads)),
            "outside_reads": sorted(set(outside_reads)),
            "ledger_calls": ledger_calls,
            "spawn_calls": spawn_calls,
            "own_session": bool(args.own_session),
            "records": matched,
            "calls": calls_seen,
        }
    )
    base = next_audit_incident_index(led, label)
    for index, command in enumerate(ledger_calls):
        led.append(
            {
                "type": "incident",
                "id": "%s:audit-incidents:%d" % (label, base + index),
                "label": label,
                "text": "helper ran the ledger: %s" % collapse_ws(command),
                "source": "audit",
            }
        )
    for offset, name in enumerate(spawn_calls):
        led.append(
            {
                "type": "incident",
                "id": "%s:audit-incidents:%d"
                % (label, base + len(ledger_calls) + offset),
                "label": label,
                "text": "helper spawned a helper through %s" % name,
                "source": "audit",
            }
        )
    # The blind label counts only a row whose helper ran in its own context.
    # A row audited at the inline floor keeps blind_label()'s "blind by prompt"
    # default, because the orchestrator's own reads and ledger calls are not
    # the helper's evidence.
    if label in (led.run.get("withheld_sources") or {}) and not args.own_session:
        clean = not outside_reads and not ledger_calls and not spawn_calls
        led.append(
            {
                "type": "blind_label",
                "label": label,
                "blind": "blind by log" if clean else "blind by prompt",
            }
        )
    led.save()
    print("audited: %s" % label)
    print("full reads: %d" % len(set(full_reads)))
    print("partial reads: %d" % len(set(partial_reads)))
    print("outside reads: %d" % len(set(outside_reads)))
    print("ledger calls: %d" % len(ledger_calls))
    print("spawn calls: %d" % len(spawn_calls))
    return 0


def cmd_accept(args):
    led = Ledger(cwd=args.root, require_run=False)
    if args.probe:
        return accept_probe(led, args)
    probe_row = led.row_or_none(args.label)
    if probe_row is not None and probe_row.get("phase") == "probe":
        die(
            "row %s is a probe row; accept it with accept --probe %s --stdin"
            % (args.label, args.label)
        )
    if not led.run:
        die("no open run; run init first")
    row = led.find_row(args.label)
    if args.own_session and not args.log_format:
        die("--own-session needs --log-format FILE")
    if args.log_format:
        return audit_helper_log(led, row, args)
    if args.wait:
        bound = int(led.run.get("bound", 900))
        if row_is_unattached(row) and not os.path.exists(
            led.path("returns", "%s.md" % args.label)
        ):
            die(
                "row %s is unattached: a dispatched notice-delivery row with no "
                "helper id; retry the spawn and attach the host helper id with "
                "dispatch %s --helper-id ID, or settle it with close --stopped"
                % (args.label, args.label)
            )

        def past_bound(row):
            deadline_dt = parse_utc(row.get("dispatched_at"))
            if deadline_dt is None:
                return False
            age = (datetime.datetime.now(datetime.timezone.utc) - deadline_dt).total_seconds()
            return age > bound

        deadline = time.time() + 90
        while time.time() < deadline:
            pending = [
                r
                for r in led.rows
                if r.get("state") == "dispatched"
                and not row_is_unattached(r)
                and not os.path.exists(
                    led.path("returns", "%s.md" % r.get("label"))
                )
            ]
            if not pending:
                break
            # The wait is bounded by the run's own bound too: once every row
            # still out is past it, the row is unreturned and waiting longer
            # buys nothing.
            if all(past_bound(r) for r in pending):
                break
            time.sleep(0.5)
        for r in led.rows:
            if r.get("state") != "dispatched":
                continue
            if row_is_unattached(r):
                continue
            if os.path.exists(led.path("returns", "%s.md" % r.get("label"))):
                continue
            if past_bound(r):
                r["state"] = "unreturned"
        led.save_rows()

    text, source = read_accept_text(led, args)
    if not text.strip() and not args.classify:
        die("return for %s is empty" % args.label)

    errors, data = validate_return(led, row, text, source)
    if errors and source == "relayed" and args.stdin is not None:
        # The same stdin channel carries a verbatim final message or a piped
        # host log. A log's last ``result`` payload is the final message, so
        # retry the validation against it before rejecting.
        extracted = extract_log_message(text)
        if extracted and extracted != text:
            retry_errors, retry_data = validate_return(led, row, extracted, "log")
            if not retry_errors:
                text, data, errors, source = extracted, retry_data, [], "log"
                atomic_write(led.path("returns", "%s.md" % args.label), text)
    if errors and args.classify:
        row["state"] = "accepted"
        row["source"] = source
        row["returned_at"] = now_utc()
        if isinstance(data, dict):
            import_records(led, row, {"incidents": data.get("incidents")})
        led.append({"type": "classification", "label": args.label, "text": args.classify})
        led.save()
        print("accepted free text: %s (%s)" % (args.label, args.classify))
        return 0
    if errors:
        prior = [
            rec
            for rec in led.records()
            if rec.get("type") == "accept_reject" and rec.get("label") == args.label
        ]
        if prior:
            row["state"] = "failed"
            # A failed row carries the channel its last return came through,
            # so condition 8 can clear the way `accepted` and `inability` do.
            row["source"] = source
        else:
            row["state"] = "violation"
        led.append(
            {
                "type": "accept_reject",
                "label": args.label,
                "errors": errors,
                "source": source,
            }
        )
        led.save()
        sys.stderr.write("return rejected for %s:\n" % args.label)
        for err in errors:
            sys.stderr.write("  - %s\n" % err)
        return 1

    row["state"] = "inability" if data.get("status") == "inability" else "accepted"
    row["source"] = source
    return_path = led.path("returns", "%s.md" % args.label)
    if os.path.exists(return_path):
        row["returned_at"] = datetime.datetime.fromtimestamp(
            os.path.getmtime(return_path), datetime.timezone.utc
        ).replace(microsecond=0).isoformat()
    else:
        row["returned_at"] = now_utc()
    row["model_obs"] = args.observed_model or "unobserved"
    row["effort_obs"] = args.observed_effort or "unobserved"
    # The verdict `accept` validated rides on the row, and every row whose
    # persisted verdict is `fail` fills the repair list `rows
    # --from-repair-list` and `status` read.
    row["verdict"] = data.get("verdict", "")
    led.run["repair_list"] = [
        {"id": other.get("label"), "path": other.get("path", "")}
        for other in led.rows
        if other.get("verdict") == "fail"
    ]
    marker = led.path("returns", "%s.start" % args.label)
    if os.path.exists(marker):
        row["start_marker_time"] = datetime.datetime.fromtimestamp(
            os.path.getmtime(marker), datetime.timezone.utc
        ).replace(microsecond=0).isoformat()
    import_records(led, row, data)
    led.append(
        {
            "type": "examined",
            "label": args.label,
            "entries": [
                {
                    "path": examined_coverage_path(
                        led, args.label, entry.get("path", "")
                    ),
                    "how": entry.get("how", ""),
                }
                for entry in (data.get("examined") or [])
                if isinstance(entry, dict)
            ],
        }
    )
    warning = small_return_warning(led, args.label, text)
    led.append(
        {
            "type": "accept",
            "label": args.label,
            "state": row["state"],
            "source": source,
        }
    )
    led.save()
    if warning:
        sys.stderr.write(warning)
    print("accepted: %s (%s)" % (args.label, row["state"]))
    return 0


# ---------------------------------------------------------------------------
# rows
# ---------------------------------------------------------------------------


def new_row_from_record(led, rec, phase, role):
    item = slugify(str(rec.get("id") or rec.get("row") or "item"))
    label = "%s:%s" % (role, item)
    if led.row_or_none(label):
        die("row %s already exists" % label)
    led.add_row(
        {
            "label": label,
            "phase": phase,
            "role": role,
            "item": item,
            "path": rec.get("path", "") or rec.get("target", ""),
            "kind": "check" if role in ("check", "checker") else "reader",
            "state": "pending",
            "attempts": "0",
            "stamp_owner": rec.get("id", ""),
        }
    )
    led.append(
        {
            "type": "row_source",
            "label": label,
            "source_phase": phase,
            "record": rec.get("id", ""),
        }
    )
    return label


def cmd_rows(args):
    led = Ledger(cwd=args.root)
    phase = args.phase
    role = args.role or "check"
    created = []
    if args.add:
        for flag, active in (
            ("--from-records", args.from_records),
            ("--from-repair-list", args.from_repair_list),
            ("--from-gaps", args.from_gaps),
        ):
            if active:
                die("--add is mutually exclusive with %s" % flag)
        units = parse_unit_specs(args.add)
        unit_paths = parse_key_value(args.unit_path, "unit-path")
        existing_labels = set(
            row.get("label") for row in led.rows if row.get("label")
        )
        existing_slugs = {}
        for row in led.rows:
            existing_item = row.get("item") or ""
            if existing_item:
                existing_slugs.setdefault(
                    slugify(existing_item).casefold(), existing_item
                )
        planned = []
        seen_labels = {}
        seen_slugs = {}
        for unit_role, item, slug, label in units:
            if label in existing_labels or label in seen_labels:
                die("label %r is already on the roster" % label)
            key = slug.casefold()
            if key in existing_slugs:
                die(
                    "slug %r collides with %r (case-folded)"
                    % (item, existing_slugs[key])
                )
            if key in seen_slugs:
                die(
                    "slug %r collides with %r (case-folded)"
                    % (item, seen_slugs[key])
                )
            seen_labels[label] = True
            seen_slugs[key] = item
            planned.append(
                (unit_role, item, slug, label, unit_paths.get(label, ""))
            )
        for unit_role, item, slug, label, path in planned:
            led.add_row(
                unit_row(phase, unit_role, item, slug, label, path)
            )
            led.append(
                {
                    "type": "row_added",
                    "label": label,
                    "phase": phase,
                    "role": unit_role,
                    "item": slug,
                    "path": path,
                }
            )
            created.append(label)
    elif args.from_records:
        for rec in led.records():
            if rec.get("type") in ("finding", "incident", "own_authority", "confirmation") and fnmatch.fnmatch(
                str(rec.get("id", "")), args.from_records
            ):
                created.append(new_row_from_record(led, rec, phase, role))
    elif args.from_repair_list:
        for entry in led.run.get("repair_list", []):
            rec = {"id": entry.get("id") or entry.get("path"), "path": entry.get("path")}
            created.append(new_row_from_record(led, rec, phase, role))
    elif args.from_gaps:
        source = led.find_row(args.from_gaps)
        for rec in led.records():
            if rec.get("type") == "gap" and rec.get("row") == source.get("label"):
                created.append(new_row_from_record(led, rec, phase, role))
    else:
        die("rows needs --from-records, --from-repair-list, --from-gaps, or --add")
    if phase not in led.run.get("phase_order", []):
        led.run.setdefault("phase_order", []).append(phase)
    led.save()
    for label in created:
        print("row: %s" % label)
    return 0


# ---------------------------------------------------------------------------
# dispose
# ---------------------------------------------------------------------------


def cmd_dispose(args):
    led = Ledger(cwd=args.root)
    changed = False
    dropped_rows = []
    open_fork_options = []
    if args.outside_source is not None:
        if not args.path:
            die("--outside-source needs --path PATH")
        if not args.outside_source.strip():
            die("--outside-source needs a non-empty reason")
        if args.routed:
            die("--outside-source and --routed are mutually exclusive")
        if args.open_fork:
            die("--outside-source and --open-fork are mutually exclusive")
    if args.open_fork:
        if not args.issue:
            die("--open-fork needs --issue TEXT")
        if not args.question:
            die("--open-fork needs --question TEXT")
        for rec in led.records():
            if rec.get("id") == args.open_fork:
                die("the ledger already holds %s" % args.open_fork)
        for entry in args.option or []:
            if "=" not in entry:
                die("--option %r is not ID=TEXT" % entry)
            option_id, option_text = entry.split("=", 1)
            option_id = option_id.strip()
            option_text = option_text.strip()
            if not option_id or not option_text:
                die("--option %r is not ID=TEXT" % entry)
            open_fork_options.append(
                {"id": option_id, "text": option_text, "cost": ""}
            )
        option_costs = {}
        for entry in args.cost or []:
            if "=" not in entry:
                die("--cost %r is not ID=COST" % entry)
            option_id, cost_text = entry.split("=", 1)
            option_id = option_id.strip()
            cost_text = cost_text.strip()
            if not option_id or not cost_text:
                die("--cost %r is not ID=COST" % entry)
            option_costs[option_id] = cost_text
        for option in open_fork_options:
            if option["id"] in option_costs:
                option["cost"] = option_costs[option["id"]]
        for option_id in option_costs:
            if option_id not in [option["id"] for option in open_fork_options]:
                die("--cost names %s, which is not an --option id" % option_id)
    if args.rows:
        if not args.narrowing:
            die("--rows needs --narrowing")
        labels = []
        for label in args.rows.split(","):
            label = label.strip()
            if label and label not in labels:
                labels.append(label)
        if not labels:
            die("--rows names no label")
        # Validate every label before writing anything, so a refusal leaves
        # the roster and the ledger as they were.
        for label in labels:
            row = led.row_or_none(label)
            if row is None:
                die("no roster row labelled %s" % label)
            if row.get("state") != "pending":
                die("row %s is %s, not pending" % (label, row.get("state")))
        dropped_rows = labels
    narrowing_drops_labels = []
    narrowing_removes_check = False
    narrowing_gate_id = ""
    narrowing_gate_question = ""
    if args.narrowing:
        for label in (args.drops or "").split(","):
            label = label.strip()
            if not label or label in narrowing_drops_labels:
                continue
            if led.row_or_none(label) is None:
                die("--drops names %s, which is no roster row" % label)
            narrowing_drops_labels.append(label)
        named_labels = list(dropped_rows)
        for label in narrowing_drops_labels:
            if label not in named_labels:
                named_labels.append(label)
        for label in named_labels:
            row = led.row_or_none(label)
            if row is not None and row_is_checker(row):
                narrowing_removes_check = True
                break
        if narrowing_removes_check:
            narrowing_gate_id = next_narrowing_gate_id(led)
            narrowing_gate_question = (
                "narrowing: %s; dropped labels (%d): %s"
                % (args.narrowing, len(named_labels), ", ".join(named_labels))
            )
    if args.id:
        targets = [
            rec
            for rec in led.records()
            if rec.get("type") in DISPOSITION_TYPES
            and fnmatch.fnmatch(str(rec.get("id", "")), args.id)
        ]
        if not targets:
            die("no record matches %s" % args.id)
        for rec in targets:
            if args.disposition not in ("applied", "refuted", "surfaced", "deferred"):
                die("disposition %r is outside applied|refuted|surfaced|deferred" % args.disposition)
            record = {
                "type": "disposition",
                "target": rec.get("id"),
                "disposition": args.disposition,
                "tag": args.tag or "",
                "span": args.span or "",
                "packet": args.packet or "",
                "pointer": args.pointer or "",
                "recommend": args.recommend or "",
                "reason": args.why or "",
            }
            led.append(record)
            changed = True
    if args.routed or (args.path and not args.open_fork and args.outside_source is None):
        if not args.path:
            die("--routed needs --path PATH")
        if not args.routed:
            die("--path needs --routed GATE")
        rel = norm_path(led.root, args.path)
        owner = None
        for target in led.run.get("owned_targets", []):
            if norm_path(led.root, target.get("path", "")) == rel:
                owner = target
                break
        if owner is None:
            die("path %s is not recorded as an owned target" % rel)
        if args.routed != owner.get("gate"):
            die(
                "path %s is owned by gate %s, not %s"
                % (rel, owner.get("gate"), args.routed)
            )
        led.append(
            {
                "type": "disposition",
                "target": rel,
                "path": rel,
                "disposition": "routed",
                "gate": args.routed,
                "family": owner.get("family", ""),
            }
        )
        changed = True
    if args.outside_source is not None:
        rel = norm_path(led.root, args.path)
        led.append(
            {
                "type": "disposition",
                "target": rel,
                "path": rel,
                "disposition": "outside_source",
                "reason": args.outside_source.strip(),
            }
        )
        changed = True
    if args.narrowing:
        if narrowing_removes_check:
            led.append(
                {
                    "type": "user_gate",
                    "id": narrowing_gate_id,
                    "question": narrowing_gate_question,
                    "state": "open",
                }
            )
        narrowing_record = {
            "type": "narrowing",
            "text": args.narrowing,
            "drops": narrowing_drops_labels,
        }
        if narrowing_removes_check:
            narrowing_record["gate"] = narrowing_gate_id
        led.append(narrowing_record)
        for label in dropped_rows:
            row = led.find_row(label)
            row["state"] = "dropped"
            led.append({"type": "dropped", "label": label, "reason": args.narrowing})
        if dropped_rows:
            led.save_rows()
        changed = True
    if args.open_gate:
        led.append(
            {
                "type": "user_gate",
                "id": args.open_gate,
                "question": args.question or "",
                "state": "open",
            }
        )
        changed = True
    if args.gate:
        if not args.answered:
            die("--gate needs --answered")
        # A packet id answers the fork it was surfaced from, and the fork's
        # answer also answers the user gate `dispose --open-fork` opened under
        # that fork's id, so the documented packet route closes the run.
        gate_ids = [args.gate]
        open_gate_ids = set(gate.get("id") for gate in led.open_gates())
        for rec in led.records():
            if (
                rec.get("type") == "disposition"
                and rec.get("disposition") == "surfaced"
                and rec.get("packet") == args.gate
                and rec.get("target") in open_gate_ids
                and rec.get("target") not in gate_ids
            ):
                gate_ids.append(rec.get("target"))
        for gate_id in gate_ids:
            led.append(
                {
                    "type": "gate_answered",
                    "gate_id": gate_id,
                    "answer": args.answered,
                    "answered_at": now_utc(),
                }
            )
        changed = True
    if args.open_fork:
        passages = [
            {"text": text.strip(), "anchor": "the request"}
            for text in (args.passage or [])
            if text.strip()
        ]
        if not passages:
            passages = [{"text": args.issue, "anchor": "the request"}]
        led.append(
            {
                "type": "fork",
                "id": args.open_fork,
                "issue": args.issue,
                "path": args.path or "",
                "options": open_fork_options,
                "passages": passages,
                "preferred": "",
            }
        )
        led.append(
            {
                "type": "user_gate",
                "id": args.open_fork,
                "question": args.question,
                "state": "open",
            }
        )
        changed = True
    if args.fork:
        if not args.own_decision:
            die("--fork needs --own-decision")
        led.append(
            {
                "type": "own_authority",
                "id": args.fork,
                "fork": args.fork,
                "text": args.own_decision,
                "own_decision": args.own_decision,
            }
        )
        changed = True
    if args.flag:
        if not args.reason:
            die("--flag needs --reason")
        led.append({"type": "flag", "label": args.flag, "reason": args.reason})
        changed = True
    if not changed:
        die("dispose needs a disposition, routing, narrowing, gate, open fork, fork, or flag")
    print("recorded")
    return 0


# ---------------------------------------------------------------------------
# diff
# ---------------------------------------------------------------------------


def baseline_copy(led, rel):
    path = led.path("baseline", "copies", rel)
    if os.path.isfile(path):
        return read_text(path)
    proc = git(["show", "%s:%s" % (led.run.get("baseline_commit", "HEAD"), rel)], led.root)
    if proc.returncode == 0:
        return proc.stdout.decode("utf-8", "replace")
    return ""


def current_text(led, rel):
    path = os.path.join(led.root, rel)
    if os.path.isfile(path):
        return read_text(path)
    return ""


def date_only(before, after):
    def strip_dates(text):
        return re.sub(r"\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?", "DATE", text)

    return before != after and strip_dates(before) == strip_dates(after)


def mostly_deleted(before, after):
    before_lines = before.splitlines()
    after_lines = after.splitlines()
    if not before_lines:
        return False
    removed = len(set(before_lines) - set(after_lines))
    return removed > 0 and removed * 2 > len(before_lines)


def append_only_violation(before, after):
    if not before:
        return False
    return not after.startswith(before)


def writing_owner_for(led, rel):
    """Return the writing row label that owns ``rel``, or an empty string."""
    # Attribution credits only writing rows, including repair rows; reader and
    # check rows share a writer's path but never take its write.
    writing = [
        row
        for row in led.rows
        if row.get("kind") in ("writer", "write", "produce", "repair")
        or row.get("role") in ("produce", "write", "writer", "repair")
    ]
    for row in writing:
        if row.get("path") and norm_path(led.root, row.get("path")) == rel:
            return row.get("label")
    records = led.records()
    for row in writing:
        if row.get("state") != "accepted":
            continue
        label = row.get("label")
        for rec in records:
            if rec.get("label") != label and rec.get("row") != label:
                continue
            if rec.get("type") == "examined":
                for entry in rec.get("entries") or []:
                    path = entry.get("path") or ""
                    if path and norm_path(led.root, path) == rel:
                        return label
            elif rec.get("type") == "own_authority":
                page = rec.get("page") or ""
                if page and norm_path(led.root, page) == rel:
                    return label
    return ""


def attribution_for(led, rel):
    owner = writing_owner_for(led, rel)
    if owner:
        return owner
    if led.outside_source_disposition(rel) is not None:
        return "outside source"
    return "orchestrator"


def make_change(led, rel, before, after):
    flags = []
    if date_only(before, after):
        flags.append("date-only")
    if mostly_deleted(before, after):
        flags.append("mostly-deleted")
    if append_only_violation(before, after):
        flags.append("append-only-violation")
    diff_text = "".join(
        difflib.unified_diff(
            before.splitlines(True),
            after.splitlines(True),
            fromfile="a/" + rel,
            tofile="b/" + rel,
        )
    )
    dest = led.path("diffs", slugify(rel) + ".diff")
    atomic_write(dest, diff_text)
    return {
        "path": rel,
        "attribution": attribution_for(led, rel),
        "flags": flags,
        "checks": [],
        "gate": "",
        "diff": os.path.relpath(dest, led.root),
    }


def collect_changes(led):
    changes = []
    if led.run.get("hashed_walk"):
        baseline = {}
        walk_text = read_text(led.path("baseline", "walk.json"))
        if walk_text.strip():
            baseline = json.loads(walk_text)
        current = hashed_walk(led.root)
        for rel in sorted(set(baseline) | set(current)):
            if baseline.get(rel) == current.get(rel):
                continue
            copy_path = led.path("baseline", "walk-copies", rel)
            before = read_text(copy_path) if os.path.isfile(copy_path) else ""
            changes.append(make_change(led, rel, before, current_text(led, rel)))
    else:
        baseline_status = set()
        for line in read_text(led.path("baseline", "status")).splitlines():
            # Keep the leading status space: a modified tracked file reads
            # " M path", so stripping first would eat the first path character.
            if line.strip() and len(line) > 3:
                baseline_status.add(line[3:])
        current = git_status(led.root)
        current_paths = [path for code, path in current if not under_run_dir(led.root, path)]
        changed = sorted(set(current_paths) | baseline_status)
        for rel in changed:
            changes.append(
                make_change(led, rel, baseline_copy(led, rel), current_text(led, rel))
            )

        head = git_head(led.root)
        if head != led.run.get("baseline_commit", ""):
            changes.append({"path": "<HEAD>", "attribution": "orchestrator", "flags": ["head-move"], "checks": [], "gate": ""})
        stash = git_stash_list(led.root)
        if stash != read_text(led.path("baseline", "stash-list")).strip():
            changes.append({"path": "<stash>", "attribution": "orchestrator", "flags": ["stash-change"], "checks": [], "gate": ""})
        baseline_ignored = set(
            p for p in read_text(led.path("baseline", "ignored")).splitlines() if p
        )
        current_ignored = set(p for p in git_ignored(led.root) if not under_run_dir(led.root, p))
        new_ignored = sorted(current_ignored - baseline_ignored)
        if new_ignored:
            cap = 50
            total = len(new_ignored)
            listed = new_ignored[:cap]
            trimmed = total - len(listed)
            diff_text = (
                "Payload cap: %d paths. Ignored paths total: %d; trimmed: %d.\n"
                % (cap, total, trimmed)
            ) + "".join(path + "\n" for path in listed)
            dest = led.path("diffs", "ignored-residue.diff")
            atomic_write(dest, diff_text)
            changes.append(
                {
                    "path": "<ignored-residue>",
                    "attribution": "orchestrator",
                    "flags": ["new-ignored-residue"],
                    "checks": [],
                    "gate": "",
                    "ignored_total": total,
                    "diff": os.path.relpath(dest, led.root),
                }
            )

    return changes


def parse_group_specs(led, specs, changes):
    """Validate every --group definition before cmd_diff writes anything."""
    changed_paths = [
        change["path"] for change in changes if not change["path"].startswith("<")
    ]
    changed_set = set(changed_paths)
    changed_slugs = set(slugify(rel) for rel in changed_paths)
    seen_paths = {}
    seen_slugs = {}
    groups = []
    for spec in specs:
        if "=" not in spec:
            die("group needs NAME=PATH[,PATH...], got %r" % spec)
        name, paths_text = spec.split("=", 1)
        name = name.strip()
        if not name:
            die("group name is empty in %r" % spec)
        slug = slugify(name)
        label = "check:%s" % slug
        if slug in seen_slugs:
            die(
                "group %r slugifies to %r, colliding with group %r"
                % (name, slug, seen_slugs[slug])
            )
        seen_slugs[slug] = name
        if slug in changed_slugs:
            die(
                "group %r slugifies to %r, colliding with a changed path's check row"
                % (name, slug)
            )
        row = led.row_or_none(label)
        if row is not None and grouped_check_record(led, label) is None:
            die(
                "group %r collides with existing roster row %s that is not a grouped check"
                % (name, label)
            )
        paths = []
        for raw in paths_text.split(","):
            raw = raw.strip()
            if not raw:
                die("group %r names an empty path" % name)
            rel = norm_path(led.root, raw)
            if rel not in changed_set:
                die(
                    "group %r names %s, which is not a changed path in this diff"
                    % (name, rel)
                )
            if rel in seen_paths:
                die(
                    "path %s appears in more than one group (%s and %s)"
                    % (rel, seen_paths[rel], name)
                )
            seen_paths[rel] = name
            per_path = "check:%s" % slugify(rel)
            if led.row_or_none(per_path) is not None:
                die(
                    "path %s already carries its per-path check row %s"
                    % (rel, per_path)
                )
            existing_label = grouped_label_for_path(led, rel)
            if existing_label and existing_label != label:
                die(
                    "path %s is already covered by grouped check row %s"
                    % (rel, existing_label)
                )
            paths.append(rel)
        if not paths:
            die("group %r names no path" % name)
        existing = grouped_check_record(led, label)
        if existing is not None and sorted(existing.get("paths") or []) != sorted(paths):
            die(
                "group %r changes the covered paths of existing grouped check row %s"
                % (name, label)
            )
        groups.append((name, slug, label, paths))
    return groups


def validate_check_label_collisions(led, changes, groups):
    """Refuse a changed path whose check label matches another grouped row."""
    planned = {}
    for _name, _slug, label, paths in groups:
        for rel in paths:
            planned[rel] = label
    for change in changes:
        rel = change["path"]
        if rel.startswith("<"):
            continue
        if rel in planned or grouped_label_for_path(led, rel):
            continue
        label = "check:%s" % slugify(rel)
        if grouped_check_record(led, label) is not None:
            die(
                "changed path %s would take check label %s, which is an existing grouped check row"
                % (rel, label)
            )


def cmd_diff(args):
    if args.group and not args.add_checks:
        die("--group is valid only with --add-checks")
    led = Ledger(cwd=args.root)
    changes = collect_changes(led)
    led.run["changes"] = changes

    groups = []
    if args.add_checks and args.group:
        groups = parse_group_specs(led, args.group, changes)
    if args.add_checks:
        validate_check_label_collisions(led, changes, groups)

    if args.add_checks:
        grouped_labels = {}
        for name, slug, label, paths in groups:
            for rel in paths:
                grouped_labels[rel] = label
            if led.row_or_none(label) is None:
                led.add_row(
                    {
                        "label": label,
                        "phase": led.run.get("phase_order", ["work"])[0],
                        "role": "check",
                        "item": slug,
                        "path": "",
                        "kind": "check",
                        "state": "pending",
                        "attempts": "0",
                    }
                )
            if grouped_check_record(led, label) is None:
                led.append(
                    {
                        "type": "check",
                        "label": label,
                        "paths": list(paths),
                        "state": "open",
                    }
                )
        for change in changes:
            rel = change["path"]
            if rel.startswith("<"):
                continue
            if (
                led.outside_source_disposition(rel) is not None
                and not writing_owner_for(led, rel)
            ):
                continue
            if rel in grouped_labels:
                label = grouped_labels[rel]
                if label not in change["checks"]:
                    change["checks"].append(label)
                continue
            grouped_label = grouped_label_for_path(led, rel)
            if grouped_label:
                if grouped_label not in change["checks"]:
                    change["checks"].append(grouped_label)
                continue
            item = slugify(rel)
            label = "check:%s" % item
            if led.row_or_none(label):
                change["checks"].append(label)
                continue
            led.add_row(
                {
                    "label": label,
                    "phase": led.run.get("phase_order", ["work"])[0],
                    "role": "check",
                    "item": item,
                    "path": rel,
                    "kind": "check",
                    "state": "pending",
                    "attempts": "0",
                }
            )
            change["checks"].append(label)
            led.append({"type": "check", "label": label, "path": rel, "state": "open"})

    if args.approved_edits:
        approved = json.loads(
            read_text(resolve_input_path(led, args.approved_edits))
        )
        if isinstance(approved, dict):
            approved = approved.get("edits", [])
        for change in changes:
            rel = change["path"]
            if rel.startswith("<"):
                continue
            before = baseline_copy(led, rel).splitlines()
            after = current_text(led, rel).splitlines()
            matcher = difflib.SequenceMatcher(None, before, after)
            for tag, i1, i2, j1, j2 in matcher.get_opcodes():
                if tag == "equal":
                    continue
                block = "\n".join(after[j1:j2])
                mapped = None
                for edit in approved:
                    if edit.get("path") == rel and edit.get("text", "") in block:
                        mapped = edit.get("id")
                        break
                if mapped:
                    print("mapped %s %s" % (mapped, rel))
                else:
                    print("unmapped %s:%d-%d" % (rel, j1 + 1, j2))

    if args.count:
        counters = dict(led.run.get("counters", {}))
        for item in args.counter or []:
            if "=" not in item:
                die("counter needs NAME=PATTERN, got %r" % item)
            name, pattern = item.split("=", 1)
            counters[name] = {"pattern": pattern, "control": False}
        for name, entry in counters.items():
            pattern = entry.get("pattern", "") if isinstance(entry, dict) else entry
            if not re.search(pattern, CONTROL_MARKER):
                die("counter %s misses its own known positive; failing closed" % name)
            counters[name] = {"pattern": pattern, "control": True}
            print("counter %s: %d" % (name, len(re.findall(pattern, CONTROL_MARKER))))
        led.run["counters"] = counters

    led.append({"type": "diff", "changes": [c["path"] for c in changes]})
    led.save()
    print("changed: %d" % len(changes))
    for change in changes:
        flags = (" flags=" + ",".join(change["flags"])) if change["flags"] else ""
        print("  %s -> %s%s" % (change["path"], change["attribution"], flags))
    return 0


# ---------------------------------------------------------------------------
# gate
# ---------------------------------------------------------------------------


def cmd_gate(args):
    led = Ledger(cwd=args.root)
    gate = led.run.get("gates", {}).get(args.name, {})
    command = [arg for arg in (args.command or []) if arg != "--"]
    controls_dir = ""
    if gate.get("controls"):
        controls_dir = os.path.join(led.root, gate["controls"])
    if not command:
        if not gate:
            die("gate %s is not registered" % args.name)
        command = list(gate.get("argv", []))
    command = [arg.replace("{controls}", controls_dir) for arg in command]
    if not command:
        die("gate needs a command after --")
    resolved = shutil.which(command[0])
    if not resolved:
        led.append(
            {
                "type": "narrowing",
                "text": "gate %s unavailable: executable %s does not resolve" % (args.name, command[0]),
            }
        )
        led.save()
        die("gate %s unavailable: executable %s does not resolve" % (args.name, command[0]))
    proc = subprocess.run(
        [resolved] + command[1:],
        cwd=led.root,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    output = proc.stdout.decode("utf-8", "replace")
    gate = led.run.get("gates", {}).get(args.name, {})
    filtered = output
    if gate.get("reports_plant") and gate.get("plant"):
        kept = []
        dropped = 0
        for line in output.splitlines():
            if RUN_NAME in line or gate.get("plant", "") in line:
                dropped += 1
                continue
            kept.append(line)
        if dropped:
            filtered = "\n".join(kept)
            print("dropped %d run-directory finding(s) for gate %s" % (dropped, args.name))
    expect = args.expect
    ok = proc.returncode == 0
    silent = not output.strip()
    if expect == "nonempty":
        ok = ok and not silent
    elif expect == "count":
        counters = led.run.get("counters", {})
        if not counters:
            die("gate %s needs a counter whose positive control passed" % args.name)
        passing = [
            name
            for name, entry in counters.items()
            if isinstance(entry, dict) and entry.get("control") is True
        ]
        ok = ok and not silent and bool(passing)
    elif expect == "exit0":
        ok = ok
    record = {
        "type": "gate_result",
        "name": args.name,
        "exit": proc.returncode,
        "silent": silent,
        "executable": resolved,
        "output": filtered,
        "expect": expect or "",
        "ok": ok,
        "baseline": bool(args.on_baseline),
    }
    led.append(record)
    if args.on_baseline:
        led.run.setdefault("gate_baseline", {})[args.name] = {"exit": proc.returncode, "output": filtered}
    else:
        baseline = led.run.get("gate_baseline", {}).get(args.name)
        if baseline is not None:
            print("baseline difference: %s" % ("same" if baseline.get("output") == filtered else "differs"))
    led.save()
    print("gate %s: exit=%d silent=%s executable=%s" % (args.name, proc.returncode, silent, resolved))
    if not ok:
        return 1
    return 0


# ---------------------------------------------------------------------------
# snapshot
# ---------------------------------------------------------------------------


def cmd_snapshot(args):
    led = Ledger(cwd=args.root)
    rels = []
    reserved_keys = {
        rel.casefold() for rel in reserved_snapshot_input_paths(led)
    }
    for raw in args.paths:
        rel = norm_path(led.root, raw)
        dest_rel = norm_path(
            led.root, led.path("snapshots", "inputs", args.label, rel)
        )
        if dest_rel.casefold() in reserved_keys:
            die(
                "snapshot path %s resolves to reserved snapshot input %s; refusing"
                % (rel, dest_rel)
            )
        if os.path.isabs(rel) or rel == ".." or rel.startswith("../"):
            die(
                "snapshot path %s resolves outside the project; refusing" % raw
            )
        rels.append(rel)
    copied = 0
    for rel in rels:
        # Recorded inputs live at snapshots/inputs/<label>/<path>, the location
        # recorded_input_path reads and `brief --target` writes, so one row can
        # carry a receipt for every mandated input it reads.
        dest = led.path("snapshots", "inputs", args.label, rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        if args.base:
            proc = git(["show", "%s:%s" % (led.run.get("baseline_commit", "HEAD"), rel)], led.root)
            if proc.returncode != 0:
                die("git show could not read %s at the base commit" % rel)
            atomic_write(dest, proc.stdout)
        else:
            src = os.path.join(led.root, rel)
            if not os.path.isfile(src):
                die("snapshot source %s does not exist" % rel)
            shutil.copyfile(src, dest)
        record_copy_owner(led, dest, args.label)
        copied += 1
    stamp = now_utc_precise()
    existing = (led.run.get("snapshots") or {}).get(args.label)
    if not isinstance(existing, dict):
        existing = {}
    merged_paths = list(existing.get("paths") or [])
    for rel in rels:
        if rel not in merged_paths:
            merged_paths.append(rel)
    path_times = dict(existing.get("paths_at") or {})
    for rel in rels:
        path_times[rel] = stamp
    led.run.setdefault("snapshots", {})[args.label] = {
        "base": bool(args.base) or bool(existing.get("base")),
        "paths": merged_paths,
        "snapshotted_at": stamp,
        "paths_at": path_times,
    }
    led.append(
        {
            "type": "snapshot",
            "label": args.label,
            "base": bool(args.base),
            "paths": list(rels),
            "snapshotted_at": stamp,
            "at": stamp,
        }
    )
    led.save()
    print("snapshotted: %d file(s) for %s" % (copied, args.label))
    return 0


# ---------------------------------------------------------------------------
# status, show, search, stop
# ---------------------------------------------------------------------------


def print_tally(led):
    counts = led.state_counts()
    labels = classified_labels(led)
    classified = len([row for row in led.rows if row.get("label") in labels])
    print("tally: rows=%d accepted=%d classified=%d inability=%d failed=%d unreturned=%d dropped=%d"
          % (
              len(led.rows),
              counts.get("accepted", 0) - classified,
              classified,
              counts.get("inability", 0),
              counts.get("failed", 0),
              counts.get("unreturned", 0),
              counts.get("dropped", 0),
          ))


def cmd_status(args):
    led = Ledger(cwd=args.root, require_run=False)
    if not led.run:
        print("no open run under %s" % led.run_dir)
        return 0
    print("run: %s" % led.run.get("run_id", "?"))
    print("state: %s" % ("closed" if led.run.get("closed") else "open"))
    print_tally(led)
    dispatched = 0
    unattached = 0
    for row in led.rows:
        if row.get("state") != "dispatched":
            continue
        if row_is_unattached(row):
            unattached += 1
        else:
            dispatched += 1
    if not led.run.get("closed"):
        led.append(
            {"type": "status", "dispatched": dispatched, "unattached": unattached}
        )
    print("dispatched rows: %d" % dispatched)
    print("unattached dispatched rows: %d" % unattached)
    print("status records:")
    status_records = [rec for rec in led.records() if rec.get("type") == "status"]
    for rec in status_records:
        print(
            "  %s dispatched=%s unattached=%s"
            % (rec.get("at"), rec.get("dispatched"), rec.get("unattached", 0))
        )
    if not status_records:
        print("  none")
    bound = int(led.run.get("bound", 900))
    print("open rows:")
    any_open = False
    for row in led.rows:
        if row.get("state") in TERMINAL:
            continue
        any_open = True
        deadline = ""
        dispatched_at = parse_utc(row.get("dispatched_at"))
        if dispatched_at is not None:
            deadline = (dispatched_at + datetime.timedelta(seconds=bound)).isoformat()
        if row_is_unattached(row):
            print(
                "  %s state=%s deadline=%s unattached"
                % (row.get("label"), row.get("state"), deadline or "-")
            )
        else:
            print("  %s state=%s deadline=%s" % (row.get("label"), row.get("state"), deadline or "-"))
    if not any_open:
        print("  none")
    print("open gates:")
    gates = led.open_gates()
    for gate in gates:
        print("  %s %s" % (gate.get("id"), gate.get("question", "")))
    if not gates:
        print("  none")
    print("repair list:")
    for entry in led.run.get("repair_list", []):
        print("  %s" % (entry.get("path") or entry.get("id", "")))
    if not led.run.get("repair_list"):
        print("  none")
    print("stamped paths awaiting an answered fork:")
    stamped = led.stamped_changed_paths()
    for rel, target in stamped:
        print("  %s family=%s gate=%s" % (rel, target.get("family", ""), target.get("gate", "")))
    if not stamped:
        print("  none")
    print("open packets:")
    packets = led.open_packets()
    for packet in packets:
        print("  %s" % packet)
    if not packets:
        print("  none")
    print("surfaced forks with no answer record:")
    unanswered_forks = led.surfaced_unanswered_forks()
    for fork in unanswered_forks:
        print("  %s %s" % (fork.get("id"), fork.get("issue", "")))
    if not unanswered_forks:
        print("  none")
    print("blind rows:")
    blind = [
        (row.get("label"), led.blind_label(row.get("label")))
        for row in led.rows
    ]
    blind = [(label, state) for label, state in blind if state]
    for label, state in blind:
        print("  %s %s" % (label, state))
    if not blind:
        print("  none")
    print("stray paths:")
    strays = sorted(set(path for code, path in stray_entries(led) if code == "??"))
    for path in strays:
        print("  %s" % path)
    if strays:
        print("  orchestrator scratch belongs in .agent_spinner/scratch/")
    else:
        print("  none")
    print("resume:")
    for row in led.rows:
        if row.get("brief_hash"):
            print("  %s %s" % (row.get("brief_hash"), row.get("label")))
    intervals = []
    for row in led.rows:
        start = parse_utc(row.get("start_marker_time"))
        end = parse_utc(row.get("returned_at"))
        if start is not None and end is not None:
            intervals.append((row.get("label"), start, end))
    print("intervals:")
    for index, (label, start, end) in enumerate(intervals):
        others = []
        for other_index, (other, other_start, other_end) in enumerate(intervals):
            if index == other_index:
                continue
            if start < other_end and other_start < end:
                others.append(other)
        state = "overlap" if others else "serial"
        print("  %s start=%s return=%s %s" % (label, start.isoformat(), end.isoformat(), state))
        for other in others:
            if label < other:
                print("overlap: %s %s" % (label, other))
    return 0


def render_packet(led, packet_id):
    records = led.records()
    dispositions = [
        rec
        for rec in records
        if rec.get("type") == "disposition"
        and rec.get("disposition") == "surfaced"
        and rec.get("packet") == packet_id
    ]
    if not dispositions:
        die("no fork is surfaced under packet %s" % packet_id)
    forks = {}
    for rec in records:
        if rec.get("type") == "fork":
            forks[rec.get("id")] = rec
    fork_dispositions = [
        rec for rec in dispositions if rec.get("target") in forks
    ]
    if not fork_dispositions:
        die("no fork is surfaced under packet %s" % packet_id)
    disposition = fork_dispositions[-1]
    fork_id = disposition.get("target", "")
    fork = forks[fork_id]
    passages = fork.get("passages")
    if not isinstance(passages, list) or not passages:
        die(
            "fork %s carries no anchored passage; the packet cannot name the "
            "passages it touches without a `passages` entry holding `text` and "
            "`anchor`" % fork_id
        )
    objections = [
        rec
        for rec in records
        if rec.get("type") == "objection" and rec.get("fork") == fork_id
    ]
    surfaced_targets = set(rec.get("target") for rec in dispositions)
    surfaced_findings = [
        rec
        for rec in records
        if rec.get("type") == "finding" and rec.get("id") in surfaced_targets
    ]
    options = fork.get("options") or []

    lines = [
        "Decision packet: %s" % packet_id,
        "",
        "Issue: %s" % collapse_ws(fork.get("issue", "")),
        "",
        "Passages touched:",
    ]
    for passage in passages:
        if isinstance(passage, dict):
            lines.append('- "%s"' % passage.get("text", ""))
            lines.append("  anchor: %s" % passage.get("anchor", ""))
        else:
            lines.append('- "%s"' % passage)
    lines.append("")
    lines.append("Options:")
    for index, option in enumerate(options, 1):
        if not isinstance(option, dict):
            continue
        cost = collapse_ws(option.get("cost", ""))
        line = "%d. %s (id: %s)." % (
            index,
            collapse_ws(option.get("text", "")),
            option.get("id", ""),
        )
        if cost:
            line += " Cost: %s" % cost
        lines.append(line)
    lines.append("")
    lines.append("Objections recorded:")
    any_objection = False
    for option in options:
        if not isinstance(option, dict):
            continue
        for rec in objections:
            if str(rec.get("option")) == str(option.get("id")):
                lines.append(
                    "- Option %s: %s"
                    % (option.get("id", ""), collapse_ws(rec.get("text", "")))
                )
                any_objection = True
    for rec in surfaced_findings:
        claim = collapse_ws(rec.get("claim", ""))
        if claim:
            lines.append("- %s" % claim)
            any_objection = True
    if not any_objection:
        lines.append("  none")
    lines.append("")
    lines.append("Recommendation: %s" % collapse_ws(disposition.get("recommend", "")))
    if disposition.get("reason"):
        lines.append("Reason: %s" % collapse_ws(disposition.get("reason", "")))
    # Only a fork a helper labelled carries a preferred end state, so an
    # orchestrator-raised fork renders no such line, as `report-shapes.md`
    # shapes its worked widening packet.
    preferred = collapse_ws(fork.get("preferred", ""))
    if preferred:
        lines.append("")
        lines.append("Helper's preferred end state (%s):" % fork_id)
        lines.append('"%s"' % preferred)
    return "\n".join(lines)


def cmd_show(args):
    led = Ledger(cwd=args.root)
    if args.packet:
        print(render_packet(led, args.packet))
        return 0
    if not args.label:
        die("show needs a label or --packet ID")
    row = led.find_row(args.label)
    for name in COLUMNS:
        print("%s: %s" % (name, row.get(name, "")))
    print("records:")
    for rec in led.records_of(args.label):
        print("  " + json.dumps(rec, sort_keys=True))
    return 0


def cmd_search(args):
    led = Ledger(cwd=args.root)
    control_path = led.path("controls", "search-control.txt")
    atomic_write(control_path, "LEDGER_SEARCH_CONTROL\n")
    control_hit = False
    for dirpath, dirnames, filenames in os.walk(led.run_dir):
        for name in filenames:
            full = os.path.join(dirpath, name)
            if "LEDGER_SEARCH_CONTROL" in read_text(full):
                control_hit = True
    if not control_hit:
        die("search positive control failed")
    pattern = re.compile(args.pattern)
    hits = 0
    for dirpath, dirnames, filenames in os.walk(led.run_dir):
        for name in sorted(filenames):
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, led.run_dir)
            for number, line in enumerate(read_text(full).splitlines(), 1):
                if pattern.search(line):
                    hits += 1
                    print("%s:%d:%s" % (rel, number, line))
    print("positive control: passed")
    print("hits: %d" % hits)
    return 0


def cmd_stop(args):
    led = Ledger(cwd=args.root, require_run=False)
    os.makedirs(led.run_dir, exist_ok=True)
    atomic_write(os.path.join(led.run_dir, ".gitignore"), "*\n")
    atomic_write(led.path("STOP"), now_utc() + "\n")
    print("STOP created")
    return 0


# ---------------------------------------------------------------------------
# close
# ---------------------------------------------------------------------------


def tally_block(led):
    counts = led.state_counts()
    records = led.records()
    confirmations = [rec for rec in records if rec.get("type") == "confirmation"]
    recall = len([rec for rec in confirmations if rec.get("provenance") == "recall-confirmed"])
    independent = len(
        [rec for rec in confirmations if rec.get("provenance") == "independently surfaced"]
    )
    classified_labels_now = classified_labels(led)
    checks = [
        rec
        for rec in records
        if rec.get("type") == "check"
        and rec.get("label") not in classified_labels_now
        and (led.row_or_none(rec.get("label")) or {}).get("state") == "accepted"
    ]
    gates = [rec for rec in records if rec.get("type") == "gate_result"]
    incidents = [rec for rec in records if rec.get("type") == "incident"]
    coverage = led.coverage_counts()
    classified = len(
        [row for row in led.rows if row.get("label") in classified_labels_now]
    )
    lines = [
        "TALLY-BEGIN",
        "rows %d" % len(led.rows),
        "accepted %d" % (counts.get("accepted", 0) - classified),
        "classified %d" % classified,
        "inability %d" % counts.get("inability", 0),
        "failed %d" % counts.get("failed", 0),
        "unreturned %d" % counts.get("unreturned", 0),
        "dropped %d" % counts.get("dropped", 0),
        "checks %d" % len(checks),
        "gates %d" % len(gates),
        "incidents %d" % len(incidents),
        "confirmations %d" % len(confirmations),
        "recall-confirmed %d" % recall,
        "independently-surfaced %d" % independent,
        "coverage-full-by-tool %d" % coverage["full-by-tool"],
        "coverage-receipt-only %d" % coverage["receipt-only"],
        "coverage-searched %d" % coverage["searched"],
        "coverage-unexamined %d" % coverage["unexamined"],
        "TALLY-END",
    ]
    return "\n".join(lines)


def change_covered(led, change, dispositions):
    classified = classified_labels(led)
    narrowed = narrowing_drops(led)
    for label in change.get("checks", []):
        row = led.row_or_none(label)
        if row and row.get("state") == "accepted":
            # A row closed by --classify records a sampled-out check, not a
            # check made: it covers its path only when a narrowing names it.
            if label in classified and label not in narrowed:
                continue
            return True
    if change.get("gate"):
        return True
    path = change.get("path", "")
    for rec in led.records():
        if (
            rec.get("type") == "stopped"
            and rec.get("path") == path
            and not rec.get("label")
        ):
            # A stopped run's path-disposition record settles the
            # row-attributed write it names, so the path needs no accepted
            # check to close. A row-level stopped record names its row, not
            # the path's disposition, so it does not cover the change.
            return True
    if (
        led.outside_source_disposition(path) is not None
        and not writing_owner_for(led, path)
    ):
        return True
    for rec in led.records():
        if rec.get("type") == "finding" and rec.get("path") == path:
            for disp in dispositions.get(rec.get("id"), []):
                if disp.get("disposition") == "applied" and disp.get("tag") == "taken on a helper's word":
                    return True
    return False


def stray_entries(led, known=None):
    """Return working-root status entries the run recorded no disposition for.

    A path counts as stray unless the run recorded it in ``changes`` or the
    baseline status already carried it. Both the ``status`` block and close
    condition 5 subtract those two sets, so a recorded deliverable is never
    reported as stray.
    """
    if known is None:
        known = set(c.get("path") for c in led.run.get("changes", []))
    baseline_paths = set()
    for line in read_text(led.path("baseline", "status")).splitlines():
        if line.strip() and len(line) > 3:
            baseline_paths.add(line[3:])
    disposed = set()
    for rec in led.records():
        if rec.get("type") != "disposition" or rec.get("disposition") != "outside_source":
            continue
        path = rec.get("path") or rec.get("target") or ""
        if path:
            disposed.add(norm_path(led.root, path))
    return [
        (code, path)
        for code, path in git_status(led.root)
        if not under_run_dir(led.root, path)
        and path not in known
        and path not in baseline_paths
        and path not in disposed
    ]


def strip_inline_code(line):
    """Return `line` with each matched backtick code span removed.

    A span opens at a run of one or more backticks and closes at the next run
    of the same length, so single- and double-backtick spans both drop. An
    unmatched backtick run stays as literal text, as CommonMark reads it.
    """
    out = []
    index = 0
    length = len(line)
    while index < length:
        if line[index] != "`":
            out.append(line[index])
            index += 1
            continue
        end = index
        while end < length and line[end] == "`":
            end += 1
        run = line[index:end]
        close = line.find(run, end)
        if close == -1:
            out.append(run)
            index = end
            continue
        index = close + len(run)
    return "".join(out)


TAG_SPLIT_RE = re.compile(r"(%s)" % PROVENANCE_TAG_RE.pattern)
PATH_TRAILING_PUNCTUATION = ".,;:!?)]}\"'"


def strip_path_tokens_plain(text):
    """Drop each slash-bearing token, keeping its trailing punctuation.

    The punctuation keeps the sentence boundary the path token ended, so a
    tagged sentence before a path token does not merge with the sentence after
    it.
    """
    out = []
    for token in text.split():
        if "/" not in token:
            out.append(token)
            continue
        trailing = ""
        while token and token[-1] in PATH_TRAILING_PUNCTUATION:
            trailing = token[-1] + trailing
            token = token[:-1]
        if trailing:
            out.append(trailing)
    return " ".join(out)


def strip_path_tokens(line):
    """Return `line` with each whitespace-delimited slash-bearing token dropped.

    A provenance tag keeps its content, so a tag whose cited evidence names a
    path still clears its sentence.
    """
    parts = TAG_SPLIT_RE.split(line)
    return "".join(
        part if index % 2 else strip_path_tokens_plain(part)
        for index, part in enumerate(parts)
    )


def prose_for_lint(line):
    """Return the prose part of one report line the report lint should judge."""
    return strip_path_tokens(strip_inline_code(line))


CONTAINER_MARKER_RE = re.compile(r"^(?:>\s*|[-*+]\s+|\d+\.\s+)")


def strip_container_markers(line):
    """Return `line` with its leading blockquote and list markers removed.

    A fence nested in a blockquote or a list item carries that container's
    marker before the fence run, so the fence scan needs the content line with
    the marker gone. Repeated markers strip in turn, so a fence inside a list
    item inside a blockquote still reaches its fence run.
    """
    while True:
        match = CONTAINER_MARKER_RE.match(line)
        if not match:
            return line
        line = line[match.end():]


def fence_open_run(content):
    """Return the fence run length when `content` opens a fence, else 0.

    A valid opener is a run of three or more backticks or tildes followed only
    by an info string. A backtick info string may not contain a backtick, so a
    list item whose text starts with an inline triple-backtick span opens no
    fence.
    """
    if not content or content[0] not in "`~":
        return 0
    char = content[0]
    run = len(content) - len(content.lstrip(char))
    if run < 3:
        return 0
    info = content[run:]
    if char == "`" and "`" in info:
        return 0
    return run


def report_lint_findings(text):
    """Return (word, sentence) pairs that assert with no provenance tag.

    The tally block `close` prints carries `recall-confirmed` verbatim, so every
    line from `TALLY-BEGIN` through `TALLY-END` is exempt. Outside it, an
    assertion word from `ASSERTION_WORDS` must share its sentence with a tag
    from `## Provenance tags` in `references/report-shapes.md`. A wrapped line
    is one sentence: a newline becomes whitespace unless the previous line ends
    a sentence, and a trailing hyphen joins the next line without a space so a
    wrapped hyphenated compound stays one word. A line that opens a markdown
    block (list item, table row, heading) starts a new paragraph, so a tag in
    one item never clears an assertion in its sibling. Consecutive blockquote
    lines form one paragraph with the `>` marker stripped. Code is not prose:
    a fenced block's body, for either the triple-backtick or the tilde fence,
    is skipped until the same marker closes it, with a fence nested in a
    blockquote or a list item read through its container marker, and an inline
    code span or a whitespace-delimited token containing `/` is removed before
    the sentence scan.
    """
    findings = []
    in_tally = False
    in_blockquote = False
    in_fence = False
    fence_char = ""
    fence_len = 0
    fence_prefix = ""
    paragraph = []

    def flush_paragraph():
        if not paragraph:
            return
        joined = paragraph[0]
        for part in paragraph[1:]:
            if joined.endswith("-"):
                joined += part
            else:
                joined += " " + part
        paragraph.clear()
        for sentence in SENTENCE_SPLIT_RE.split(joined):
            sentence = sentence.strip()
            if not sentence:
                continue
            words = [match.group(0) for match in ASSERTION_RE.finditer(sentence)]
            if words and not PROVENANCE_TAG_RE.search(sentence):
                findings.append((words[0], sentence))

    for line in text.splitlines():
        stripped = line.strip()
        content = strip_container_markers(stripped)
        if stripped == "TALLY-BEGIN":
            flush_paragraph()
            in_blockquote = False
            in_tally = True
            continue
        if stripped == "TALLY-END":
            flush_paragraph()
            in_blockquote = False
            in_tally = False
            continue
        if in_tally:
            continue
        if in_fence:
            # A fence closes on a bare run of its own marker, or on that run
            # behind the same blockquote prefix the opener carried. A list
            # item's closer is an indented bare run, so the bare test covers
            # it, while a body line that merely starts with a list marker
            # stays part of the body.
            bare_close = (
                stripped
                and stripped[0] == fence_char
                and set(stripped) == {fence_char}
                and len(stripped) >= fence_len
            )
            prefixed_close = False
            if fence_prefix.startswith(">") and stripped.startswith(">"):
                rest = strip_container_markers(stripped).strip()
                prefixed_close = (
                    bool(rest)
                    and rest[0] == fence_char
                    and set(rest) == {fence_char}
                    and len(rest) >= fence_len
                )
            if bare_close or prefixed_close:
                in_fence = False
            continue
        run = fence_open_run(content)
        if run:
            flush_paragraph()
            in_blockquote = False
            fence_char = content[0]
            fence_len = run
            fence_prefix = stripped[: len(stripped) - len(content)]
            in_fence = True
            continue
        if stripped.startswith(">"):
            # Consecutive blockquote lines form one paragraph, with the marker
            # stripped. Flush only at the first line of the quote.
            if not in_blockquote:
                flush_paragraph()
            quote = stripped[1:].lstrip()
            if quote:
                cleaned = prose_for_lint(quote)
                if cleaned:
                    paragraph.append(cleaned)
            else:
                flush_paragraph()
            in_blockquote = True
            continue
        if in_blockquote:
            flush_paragraph()
            in_blockquote = False
        if not stripped:
            flush_paragraph()
            continue
        cleaned = prose_for_lint(stripped)
        if not cleaned:
            # A line that is only code or a path carries no prose to judge, so
            # leave the paragraph open, as the blockquote branch does: an
            # intervening path-only line must not split a wrapped sentence.
            continue
        if BLOCK_OPEN_RE.match(stripped):
            flush_paragraph()
        paragraph.append(cleaned)
    flush_paragraph()
    return findings


def close_open_items(led):
    open_items = []
    counts = led.state_counts()
    for row in led.rows:
        if row.get("state") not in TERMINAL:
            open_items.append("condition 1: row %s is %s" % (row.get("label"), row.get("state")))

    dispositions = led.dispositions()
    for rec in led.records():
        if rec.get("type") in (
            "finding",
            "incident",
            "alternative",
            "objection",
            "beyond_brief",
            "own_authority",
            "dropped_suspicion",
        ):
            # An own-authority record written by `dispose --fork
            # --own-decision` carries its decision and no `list` key, so it
            # is its own disposition; one imported from a return carries a
            # `list` key and takes `dispose --id`.
            if (
                rec.get("type") == "own_authority"
                and rec.get("own_decision")
                and "list" not in rec
            ):
                continue
            if not dispositions.get(rec.get("id")):
                open_items.append("condition 2: record %s has no disposition" % rec.get("id"))

    for change in led.run.get("changes", []):
        if change.get("path", "").startswith("<"):
            continue
        if not change_covered(led, change, dispositions):
            open_items.append("condition 3: changed path %s has no accepted check, gate, or taken-on-word disposition" % change.get("path"))

    for change in led.run.get("changes", []):
        if not change.get("attribution"):
            open_items.append("condition 4: change %s is unattributed" % change.get("path"))

    for rel, target, reason in led.stamped_path_findings():
        if reason == "routed disposition postdates the writer dispatch":
            open_items.append(
                "condition 10: changed stamped path %s was routed to gate %s "
                "after its writer dispatch" % (rel, target.get("gate"))
            )
        else:
            open_items.append(
                "condition 10: changed stamped path %s has no answered fork "
                "naming the path for gate %s" % (rel, target.get("gate"))
            )

    known = set(c.get("path") for c in led.run.get("changes", []))
    for code, path in sorted(stray_entries(led, known), key=lambda entry: entry[1]):
        if code == "??":
            open_items.append(
                "condition 5: tree guard sees %s with no disposition; "
                "orchestrator scratch belongs in .agent_spinner/scratch/" % path
            )
        else:
            open_items.append(
                "condition 5: tree guard sees %s with no disposition" % path
            )
    if git_head(led.root) != led.run.get("baseline_commit", "") and "<HEAD>" not in known:
        open_items.append("condition 5: HEAD moved with no disposition")
    if git_stash_list(led.root) != read_text(led.path("baseline", "stash-list")).strip() and "<stash>" not in known:
        open_items.append("condition 5: stash list changed with no disposition")

    own_authority_forks = set(
        rec.get("fork") for rec in led.records() if rec.get("type") == "own_authority"
    )
    unanswered_forks = set(rec.get("id") for rec in led.surfaced_unanswered_forks())
    for rec in led.records():
        if rec.get("type") != "fork":
            continue
        fork_id = rec.get("id")
        fork_dispositions = dispositions.get(fork_id, [])
        surfaced = any(
            disp.get("disposition") == "surfaced" for disp in fork_dispositions
        )
        if surfaced:
            if fork_id in unanswered_forks:
                open_items.append(
                    "condition 6: fork %s is surfaced and has no answer record"
                    % fork_id
                )
        elif fork_id not in own_authority_forks:
            open_items.append(
                "condition 6: fork %s is not surfaced and carries no "
                "own-authority decision" % fork_id
            )
    for gate in led.open_gates():
        open_items.append("condition 6: user gate %s has no answered record" % gate.get("id"))

    report = read_text(led.path("report.md"))
    if tally_block(led) not in report:
        open_items.append("condition 7: report.md does not carry the current tally block")
    for word, sentence in report_lint_findings(report):
        open_items.append(
            "condition 11: report sentence asserts %r with no provenance tag: %s"
            % (word, sentence)
        )

    for row in led.rows:
        if row.get("state") in ("accepted", "inability", "failed"):
            if row.get("source") not in ("file", "relayed", "log"):
                open_items.append("condition 8: row %s has no recorded source" % row.get("label"))

    producers = led.run.get("producers", {})
    depths = led.run.get("depths", {})
    flagged = set(rec.get("label") for rec in led.records() if rec.get("type") == "flag")
    for row in led.rows:
        label = row.get("label")
        producer = producers.get(label)
        if not producer:
            continue
        checker_depth = depths.get(label)
        producer_depth = depths.get(producer)
        if checker_depth is None or producer_depth is None:
            continue
        if int(checker_depth) < int(producer_depth) and label not in flagged:
            open_items.append(
                "condition 9: checker %s sits below producer %s and no flags record names it"
                % (label, producer)
            )
    return open_items


def settle_stopped(led):
    """Settle a stopped run's non-terminal rows and refresh its change list."""
    if led.run.get("stopped_settled"):
        return
    outcomes = {
        "pending": ("dropped", "never dispatched"),
        "dispatched": ("unreturned", "in-flight at stop"),
        "unknown": ("unreturned", "in-flight at stop"),
    }
    dispositions = led.dispositions()
    for row in led.rows:
        state = row.get("state")
        if state in TERMINAL or state == "violation":
            continue
        if state not in outcomes:
            continue
        outcome, reason = outcomes[state]
        row_path = norm_path(led.root, row.get("path")) if row.get("path") else ""
        dropped_check = check_labels_for_path(led, row_path) if row_path else []
        led.append(
            {
                "type": "stopped",
                "label": row.get("label"),
                "from": state,
                "reason": reason,
                "path": row_path,
                "outcome": outcome,
                "dropped_check": dropped_check,
            }
        )
        row["state"] = outcome

    prior = {change.get("path"): change for change in led.run.get("changes", [])}
    row_paths = set(
        norm_path(led.root, row.get("path")) for row in led.rows if row.get("path")
    )
    kept = []
    for change in collect_changes(led):
        path = change.get("path", "")
        if path.startswith("<"):
            kept.append(change)
            continue
        if path not in row_paths and path not in prior:
            continue
        previous = prior.get(path)
        if previous:
            change["checks"] = previous.get("checks", [])
            if previous.get("gate"):
                change["gate"] = previous.get("gate")
        kept.append(change)
    led.run["changes"] = kept

    for change in kept:
        path = change.get("path", "")
        if path.startswith("<"):
            continue
        if change_covered(led, change, dispositions):
            continue
        if led.outside_source_disposition(path) is not None:
            continue
        dropped_check = check_labels_for_path(led, path)
        led.append({"type": "stopped", "path": path, "dropped_check": dropped_check})

    led.run["stopped_settled"] = True
    led.save()


def rewrite_report_tally(led):
    block = tally_block(led)
    target = led.path("report.md")
    text = read_text(target)
    if not text.strip():
        atomic_write(target, block + "\n")
        return
    lines = text.splitlines()
    out = []
    inside = False
    replaced = False
    buffered = []
    for line in lines:
        stripped = line.strip()
        if stripped == "TALLY-BEGIN":
            inside = True
            replaced = True
            out.append(block)
            buffered = []
            continue
        if inside:
            if stripped == "TALLY-END":
                inside = False
                buffered = []
                continue
            buffered.append(line)
            continue
        out.append(line)
    if inside:
        # The region never closed, so the lines after its begin marker are
        # the only ones it can claim: restore them after the inserted block
        # instead of dropping the rest of the report.
        out.extend(buffered)
    if not replaced:
        out.append("")
        out.append(block)
    atomic_write(target, "\n".join(out).rstrip("\n") + "\n")


def incident_text(rec):
    for key in ("incident", "summary", "text"):
        value = rec.get(key)
        if value:
            return collapse_ws(value if isinstance(value, str) else str(value))
    bookkeeping = ("type", "id", "row", "label", "list", "at")
    rest = {key: value for key, value in rec.items() if key not in bookkeeping}
    return collapse_ws(json.dumps(rest, sort_keys=True))


def cmd_close(args):
    led = Ledger(cwd=args.root)
    if args.stopped:
        settle_stopped(led)
    rewrite_report_tally(led)
    block = tally_block(led)
    print(block)
    for rec in led.records():
        if rec.get("type") == "narrowing":
            print("narrowing: %s" % rec.get("text"))
    dispositions = led.dispositions()
    for rec in led.records():
        if rec.get("type") != "incident":
            continue
        found = dispositions.get(rec.get("id"), [])
        disposition = found[-1].get("disposition") if found else "undisposed"
        print(
            "incident: %s [%s] %s"
            % (rec.get("id"), disposition, incident_text(rec))
        )
    if args.stopped:
        changed = [c.get("path") for c in led.run.get("changes", []) if not c.get("path", "").startswith("<")]
        print("modified:")
        for path in changed:
            print("  %s" % path)
        print("untouched:")
        row_paths = set(norm_path(led.root, r.get("path")) for r in led.rows if r.get("path"))
        for path in sorted(row_paths - set(changed)):
            print("  %s" % path)
        # The settled rows print their pre-settlement state from their
        # `stopped` record; a violation row is never settled and prints live.
        groups = {"unknown": [], "not dispatched": [], "violation": []}
        for rec in led.records():
            if rec.get("type") != "stopped" or not rec.get("label"):
                continue
            if rec.get("from") in ("dispatched", "unknown"):
                groups["unknown"].append((rec.get("label"), rec.get("from")))
            elif rec.get("from") == "pending":
                groups["not dispatched"].append((rec.get("label"), rec.get("from")))
        for row in led.rows:
            if row.get("state") == "violation":
                groups["violation"].append((row.get("label"), "violation"))
        for heading in ("unknown", "not dispatched", "violation"):
            print("%s:" % heading)
            for label, state in groups[heading]:
                print("  %s state=%s" % (label, state))
    for rec in led.records():
        if rec.get("type") == "confirmation" and rec.get("provenance") == "recall-confirmed":
            print("advisory: %s claims independent support but is recall-confirmed" % rec.get("id"))
    producers = led.run.get("producers", {})
    depths = led.run.get("depths", {})
    for row in led.rows:
        producer = producers.get(row.get("label"))
        if not producer:
            continue
        checker_depth = depths.get(row.get("label"))
        producer_depth = depths.get(producer)
        if checker_depth is not None and producer_depth is not None and int(checker_depth) < int(producer_depth):
            print("advisory: checker %s sits below producer %s" % (row.get("label"), producer))
    open_items = close_open_items(led)
    if open_items:
        sys.stderr.write("close refused; open items:\n")
        for item in open_items:
            sys.stderr.write("  - %s\n" % item)
        return 3

    for row in led.rows:
        try:
            versions = json.loads(row.get("input_versions") or "{}")
        except ValueError:
            versions = {}
        if versions.get("target"):
            versions["snapshot_hash"] = versions.get("target")
            row["input_versions"] = json.dumps(versions, sort_keys=True)
            led.run.setdefault("snapshot_hashes", {})[row.get("label")] = versions.get("target")
    for sub in ("inputs",):
        target = led.path("snapshots", sub)
        if os.path.isdir(target):
            shutil.rmtree(target)
    for name in os.listdir(led.path("snapshots")):
        target = led.path("snapshots", name)
        if os.path.isdir(target):
            shutil.rmtree(target)
        else:
            os.unlink(target)
    led.run["closed"] = True
    led.run["closed_at"] = now_utc()
    led.save()
    print("closed: %s" % led.run.get("run_id"))
    return 0


# ---------------------------------------------------------------------------
# argument parsing
# ---------------------------------------------------------------------------


def build_parser():
    parser = argparse.ArgumentParser(
        prog="run_ledger.py",
        description="Keep one helper run's records on disk under .agent_spinner/.",
    )
    sub = parser.add_subparsers(dest="verb", metavar="verb")

    p = sub.add_parser("init", help="open a run over an enumerated list")
    p.add_argument("--unit", action="append", default=[], help="role:item unit")
    p.add_argument("--unit-path", action="append", default=[], help="LABEL=PATH target")
    p.add_argument("--exclude", action="append", default=[], help="LABEL:REASON")
    p.add_argument("--gate", action="append", default=[], help="NAME=COMMAND with a {controls} placeholder")
    p.add_argument("--auto-fix-gate", action="append", default=[], help="NAME of an auto-fixing gate")
    p.add_argument("--owned-target", action="append", default=[], help="PATH:FAMILY:GATE")
    p.add_argument("--counter", action="append", default=[], help="NAME=PATTERN")
    p.add_argument("--bound", type=int, default=900)
    p.add_argument("--wave", type=int, default=2)
    p.add_argument("--phase", default="work")
    p.add_argument("--request")
    p.add_argument("--intent")
    p.add_argument("--severity", action="append", default=[])
    p.add_argument("--role", action="append", default=[], help="registered role for init --probe")
    p.add_argument(
        "--readonly-route",
        action="append",
        default=[],
        help="route the host's spawn surface declares read-only",
    )
    p.add_argument("--cheapest", help="cheapest route for init --probe")
    p.add_argument("--probe", action="store_true", help="prepare probe briefs without opening a run")
    p.set_defaults(func=cmd_init)

    p = sub.add_parser("attach", help="re-enter an open run")
    p.set_defaults(func=cmd_attach)

    p = sub.add_parser("brief", help="write one helper's instructions")
    p.add_argument("label")
    p.add_argument("--phase")
    p.add_argument("--body")
    p.add_argument("--body-file")
    p.add_argument("--shared-file")
    p.add_argument("--relay", action="append", default=[])
    p.add_argument(
        "--pasted-from",
        action="append",
        default=[],
        help="an accepted producer whose finding this brief pastes",
    )
    p.add_argument(
        "--withheld",
        action="store_true",
        help="read a withheld text from standard input; record only its hash",
    )
    p.add_argument("--obligation", action="append", default=[])
    p.add_argument("--permit-path", action="append", default=[])
    p.add_argument("--forbid-path", action="append", default=[])
    p.add_argument("--permit-command", action="append", default=[])
    p.add_argument("--forbid-command", action="append", default=[])
    p.add_argument("--checker", action="store_true")
    p.add_argument("--kind")
    p.add_argument("--depth", type=int)
    p.add_argument("--target")
    p.add_argument("--stamp-owner")
    p.add_argument(
        "--acceptance",
        help="acceptance source PATH[#Heading] the checklist must cover",
    )
    p.set_defaults(func=cmd_brief)

    p = sub.add_parser("dispatch", help="record that a helper was sent")
    p.add_argument("label")
    p.add_argument("--helper-id")
    p.add_argument("--model")
    p.add_argument("--effort")
    p.add_argument("--route")
    p.add_argument(
        "--delivery",
        choices=list(DELIVERY_VALUES),
        help="the dispatch delivery: notice (the default), inline, or batch",
    )
    p.set_defaults(func=cmd_dispatch)

    p = sub.add_parser("accept", help="take in a helper's return")
    p.add_argument("label", nargs="?")
    p.add_argument(
        "--stdin",
        nargs="?",
        const=True,
        default=None,
        help="read the verbatim final message or a piped host log",
    )
    p.add_argument("--source", choices=["relayed", "log"])
    p.add_argument("--log", help="read a host log file instead of stdin")
    p.add_argument(
        "--log-format",
        help="audit the helper's own log through this description file",
    )
    p.add_argument(
        "--own-session",
        action="store_true",
        help="audit the orchestrator's own session log at the inline floor",
    )
    p.add_argument("--observed-model")
    p.add_argument("--observed-effort")
    p.add_argument("--wait", action="store_true")
    p.add_argument("--classify")
    p.add_argument("--probe", action="store_true")
    p.set_defaults(func=cmd_accept)

    p = sub.add_parser("rows", help="add rows for a later phase")
    p.add_argument("--phase", required=True)
    p.add_argument("--from-records")
    p.add_argument("--from-repair-list", action="store_true")
    p.add_argument("--from-gaps")
    p.add_argument("--role")
    p.add_argument(
        "--add",
        action="append",
        default=[],
        metavar="ROLE:ITEM",
        help="append a new-phase role:item row (repeatable)",
    )
    p.add_argument(
        "--unit-path",
        action="append",
        default=[],
        metavar="LABEL=PATH",
        help="the added row's target path, given as LABEL=PATH",
    )
    p.set_defaults(func=cmd_rows)

    p = sub.add_parser("dispose", help="record what became of each record")
    p.add_argument("--id")
    p.add_argument("--disposition")
    p.add_argument("--tag")
    p.add_argument("--span")
    p.add_argument("--packet")
    p.add_argument("--pointer")
    p.add_argument(
        "--path",
        help="the changed path a routed disposition names, or the changed path "
        "an --open-fork fork is about",
    )
    p.add_argument("--routed", help="the owning gate the changed path is routed to")
    p.add_argument(
        "--outside-source",
        metavar="REASON",
        help="record a path the run did not write as outside source",
    )
    p.add_argument("--recommend", help="the recommendation a surfaced packet carries")
    p.add_argument("--why", help="the reason behind a surfaced packet's recommendation")
    p.add_argument("--narrowing")
    p.add_argument("--drops")
    p.add_argument(
        "--rows",
        help="comma-separated pending labels the narrowing retires as dropped",
    )
    p.add_argument("--open-gate")
    p.add_argument("--question")
    p.add_argument(
        "--open-fork",
        help="record a fork the orchestrator raises itself, with an open user gate",
    )
    p.add_argument("--issue", help="the fork's issue, for --open-fork")
    p.add_argument(
        "--option",
        action="append",
        default=[],
        help="an ID=TEXT option for --open-fork (repeatable)",
    )
    p.add_argument(
        "--cost",
        action="append",
        default=[],
        help="an ID=COST cost for one --option of --open-fork (repeatable)",
    )
    p.add_argument(
        "--passage",
        action="append",
        default=[],
        help="a passage the fork touches, for --open-fork (repeatable)",
    )
    p.add_argument("--gate")
    p.add_argument("--answered")
    p.add_argument("--fork")
    p.add_argument("--own-decision")
    p.add_argument("--flag")
    p.add_argument("--reason")
    p.set_defaults(func=cmd_dispose)

    p = sub.add_parser("diff", help="measure what changed")
    p.add_argument("--add-checks", action="store_true")
    p.add_argument(
        "--group",
        action="append",
        default=[],
        help="NAME=PATH[,PATH...] grouped check row, valid only with --add-checks",
    )
    p.add_argument("--approved-edits")
    p.add_argument("--count", action="store_true")
    p.add_argument("--counter", action="append", default=[])
    p.set_defaults(func=cmd_diff)

    p = sub.add_parser("gate", help="run a check command")
    p.add_argument("name")
    p.add_argument("--expect", choices=["exit0", "nonempty", "count"])
    p.add_argument("--on-baseline", action="store_true")
    p.set_defaults(func=cmd_gate)

    p = sub.add_parser("snapshot", help="make read copies")
    p.add_argument("label")
    p.add_argument("paths", nargs="+")
    p.add_argument("--base", action="store_true")
    p.set_defaults(func=cmd_snapshot)

    p = sub.add_parser(
        "status",
        help="show where the run stands",
        description=(
            "Show where the run stands: the tally, open rows, open gates, "
            "the repair list, stamped paths awaiting routing with their "
            "owning gates, the open packet ids, the surfaced forks carrying "
            "no answer record, the blind rows with their "
            "derived labels, the stray paths block of untracked paths, and "
            "the resume hashes."
        ),
    )
    p.set_defaults(func=cmd_status)

    p = sub.add_parser("show", help="print one row's records in full")
    p.add_argument("label", nargs="?")
    p.add_argument("--packet", help="render the decision packet surfaced under this id")
    p.set_defaults(func=cmd_show)

    p = sub.add_parser("search", help="run a pattern search over the run directory")
    p.add_argument("pattern")
    p.set_defaults(func=cmd_search)

    p = sub.add_parser("stop", help="create STOP so nothing new is dispatched")
    p.set_defaults(func=cmd_stop)

    p = sub.add_parser(
        "close",
        help="end the run",
        description=(
            "End the run. It prints the tally block and refuses while any "
            "close condition holds, including a changed path recorded as "
            "stamped or marked whose route does not precede its first "
            "writer dispatch."
        ),
    )
    p.add_argument("--stopped", action="store_true")
    p.set_defaults(func=cmd_close)
    for subparser in sub.choices.values():
        subparser.add_argument(
            "--root",
            metavar="DIR",
            default=None,
            help="working root whose .agent_spinner/ holds the run (default: current directory)",
        )
    return parser


def cmd_attach(args):
    led = Ledger(cwd=args.root)
    print("run: %s" % led.run.get("run_id", "?"))
    print("state: %s" % ("closed" if led.run.get("closed") else "open"))
    head = git_head(led.root)
    baseline = led.run.get("baseline_commit", "")
    print("HEAD: %s" % ("unchanged" if head == baseline else "moved since baseline (%s -> %s)" % (baseline, head)))
    print("tree guard: %s" % ("clean" if not git_status(led.root) else "dirty"))
    print("pending returns:")
    any_pending = False
    for row in led.rows:
        if row.get("state") == "dispatched":
            any_pending = True
            print("  %s" % row.get("label"))
    if not any_pending:
        print("  none")
    led.append({"type": "attach"})
    led.save()
    return 0


def main(argv=None):
    check_interpreter()
    raw = list(sys.argv[1:] if argv is None else argv)
    command = None
    if raw and raw[0] == "gate" and "--" in raw:
        split = raw.index("--")
        command = raw[split + 1:]
        raw = raw[:split]
    parser = build_parser()
    args = parser.parse_args(raw)
    if getattr(args, "verb", None) == "gate":
        if command is None:
            die("gate needs -- before its command")
        args.command = command
    if not getattr(args, "verb", None):
        parser.print_help()
        return 2
    if args.verb == "accept":
        if isinstance(args.stdin, str):
            args.label = args.stdin
            args.stdin = True
        elif args.stdin is None:
            args.stdin = None
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
