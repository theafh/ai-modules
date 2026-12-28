import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"

/**
 * Pure policy for the spin load-before-spawn guard.
 *
 * Kept free of the OpenCode plugin runtime and I/O seams so the rule tests as
 * a data transform: a `subagent` permission event from the `spin` agent is
 * denied unless an open `.agent_spinner/run.json` (`closed: false`) exists at
 * the repository root, or the pre-run probe carve-out finds a pending `probe:*`
 * row in `.agent_spinner/roster.tsv`. Every other event is left untouched.
 *
 * The repository root resolves the way `run_ledger.py`'s `repo_root` does: the
 * git toplevel of the session directory, falling back to that directory when it
 * is not inside a git work tree.
 */

export interface GuardEventLike {
  readonly action: string
  readonly agent?: string
  readonly resources?: ReadonlyArray<string>
}

export interface GuardDecision {
  readonly denied: boolean
  readonly message?: string
}

export interface GuardOptions {
  /** Replaces the repository-root resolver; tests use it or a real git tree. */
  readonly resolveRoot?: (cwd: string) => string
}

/** The only agent this guard watches; other agents and an absent agent pass. */
const GUARDED_AGENT = "spin"

/** The V2 permission action for spawning a subagent. */
const GUARDED_ACTION = "subagent"

/** The agent_spinner run directory at the repository root. */
const RUN_DIR = ".agent_spinner"

/** The run ledger file whose `closed: false` marks an open run. */
const RUN_FILE = "run.json"

/** The roster file `init --probe` writes pending `probe:*` rows into. */
const ROSTER_FILE = "roster.tsv"

/** The label prefix `init --probe` uses for its probe rows. */
const PROBE_LABEL_PREFIX = "probe:"

/** The roster state of a probe row whose spawn has not yet been accepted. */
const PENDING_STATE = "pending"

/** Column positions matching `run_ledger.py`'s `COLUMNS`. */
const LABEL_INDEX = 0
const STATE_INDEX = 6

/** Denial message naming the skill and the `init` command that opens a run. */
export const DENY_MESSAGE =
  "The spin agent must load the agent_spinner skill and open a run ledger before spawning a helper. Run the agent_spinner `init` command (or `init --probe` for the pre-run capability probe) first."

/**
 * Resolves the repository root from the session directory.
 *
 * Mirrors `run_ledger.py`'s `repo_root`: `git rev-parse --show-toplevel` when
 * the directory is inside a git work tree, otherwise the directory itself.
 */
export function resolveRepoRoot(cwd: string): string {
  try {
    const out = execFileSync(
      "git",
      ["--no-optional-locks", "-C", cwd, "rev-parse", "--show-toplevel"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim()
    if (out.length > 0) return realpathSafe(out)
  } catch {
    // Not inside a git work tree, or git is unavailable: fall back to cwd.
  }
  return realpathSafe(cwd)
}

function realpathSafe(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** Whether an open run ledger (`closed: false`) exists at the repository root. */
export function hasOpenRun(root: string): boolean {
  const path = join(root, RUN_DIR, RUN_FILE)
  if (!existsSync(path)) return false
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false
    return (parsed as { closed?: unknown }).closed === false
  } catch {
    return false
  }
}

/**
 * Whether the roster carries a pending `probe:*` row written by `init --probe`.
 *
 * The roster is plain TSV in `run_ledger.py`'s `COLUMNS` order: label at index
 * 0 and state at index 6.
 */
export function hasPendingProbeRow(root: string): boolean {
  const path = join(root, RUN_DIR, ROSTER_FILE)
  if (!existsSync(path)) return false
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.length === 0) continue
      const parts = line.split("\t")
      const label = parts[LABEL_INDEX] ?? ""
      const state = parts[STATE_INDEX] ?? ""
      if (label.startsWith(PROBE_LABEL_PREFIX) && state === PENDING_STATE) return true
    }
    return false
  } catch {
    return false
  }
}

/**
 * Decides whether a permission event is denied by the spin guard.
 *
 * A non-`subagent` action, an absent `agent`, and any agent other than `spin`
 * leave the event untouched. A `spin` `subagent` call is allowed when an open
 * run exists at the repository root, or when no open run exists but the roster
 * carries a pending `probe:*` row for the pre-run probe spawn; otherwise it is
 * denied with a message naming `agent_spinner` and `init`.
 */
export function evaluateSpinGuard(
  event: GuardEventLike,
  cwd: string,
  options: GuardOptions = {},
): GuardDecision {
  if (event.action !== GUARDED_ACTION) return { denied: false }
  if (event.agent !== GUARDED_AGENT) return { denied: false }

  const root = (options.resolveRoot ?? resolveRepoRoot)(cwd)
  if (hasOpenRun(root)) return { denied: false }
  if (hasPendingProbeRow(root)) return { denied: false }
  return { denied: true, message: DENY_MESSAGE }
}

/** Applies a deny decision to a mutable permission event, leaving an allow untouched. */
export function applyDecision(
  event: { effect: string; message?: string },
  decision: GuardDecision,
): void {
  if (!decision.denied) return
  event.effect = "deny"
  if (decision.message !== undefined) event.message = decision.message
}
