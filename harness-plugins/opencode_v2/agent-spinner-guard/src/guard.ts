import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"

/**
 * Pure policy for the agent_spinner load-before-spawn guard.
 *
 * Kept free of the OpenCode plugin runtime and I/O seams so the rule tests as
 * a data transform: a `subagent` permission event from a session is denied
 * unless an open `.agent_spinner/run.json` (`closed: false`) exists at the
 * repository root, or the pre-run probe carve-out finds a pending `probe:*`
 * row in `.agent_spinner/roster.tsv`.
 *
 * Precedence: a `spin` agent session is guarded regardless of any recorded
 * skill load; otherwise a session that recorded loading `agent_spinner` is
 * guarded on the same condition; a session with no such record, including one
 * resumed from before the tracker existed, is left untouched.
 *
 * The repository root resolves the way `run_ledger.py`'s `repo_root` does: the
 * git toplevel of the session directory, falling back to that directory when it
 * is not inside a git work tree.
 */

export interface GuardEventLike {
  readonly action: string
  readonly agent?: string
  readonly sessionID?: string
  readonly resources?: ReadonlyArray<string>
}

export interface GuardDecision {
  readonly denied: boolean
  readonly message?: string
}

export interface GuardOptions {
  /** Replaces the repository-root resolver; tests use it or a real git tree. */
  readonly resolveRoot?: (cwd: string) => string
  /** Whether the event's session recorded loading the agent_spinner skill. */
  readonly sessionLoadedAgentSpinner?: boolean
}

/** The agent the guard watches regardless of a recorded skill load. */
const GUARDED_AGENT = "spin"

/** The skill whose load marks a session as guarded. */
export const GUARDED_SKILL = "agent_spinner"

/** The tool call that loads a skill. */
const SKILL_TOOL = "skill"

/** The storage key prefix for a session's agent_spinner load record. */
const SKILL_LOAD_KEY_PREFIX = "agent-spinner-guard:skill-load:"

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
  "A session that loaded the agent_spinner skill must open a run ledger before spawning a helper. Run the agent_spinner `init` command (or `init --probe` for the pre-run capability probe) first."

/** The minimal storage surface the skill-load tracker needs. */
export interface SkillLoadStore {
  readonly get: (key: string) => Promise<unknown>
  readonly set: (key: string, value: boolean) => Promise<void>
}

/** Storage key holding whether a session loaded the agent_spinner skill. */
export function skillLoadStorageKey(sessionID: string): string {
  return `${SKILL_LOAD_KEY_PREFIX}${sessionID}`
}

/**
 * Whether a tool call is a `skill` call whose input names `agent_spinner`.
 *
 * The observed OpenCode 2.2.5 `skill` tool input is `{"id": "<skill-name>"}`;
 * an input using `name` is accepted as well, and a bare string is matched for
 * tolerance.
 */
export function isAgentSpinnerSkillCall(tool: string, input: unknown): boolean {
  if (tool !== SKILL_TOOL) return false
  if (typeof input === "string") return input === GUARDED_SKILL
  if (input === null || typeof input !== "object") return false
  const record = input as { id?: unknown; name?: unknown }
  return record.id === GUARDED_SKILL || record.name === GUARDED_SKILL
}

/** Persists a session's agent_spinner skill-load record when the call is one. */
export async function recordAgentSpinnerSkillLoad(
  store: SkillLoadStore,
  tool: string,
  sessionID: string,
  input: unknown,
): Promise<boolean> {
  if (!isAgentSpinnerSkillCall(tool, input)) return false
  await store.set(skillLoadStorageKey(sessionID), true)
  return true
}

/** Reads whether a session has a persisted agent_spinner skill-load record. */
export async function hasAgentSpinnerSkillLoad(
  store: SkillLoadStore,
  sessionID: string,
): Promise<boolean> {
  return (await store.get(skillLoadStorageKey(sessionID))) === true
}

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
 * Decides whether a permission event is denied by the agent_spinner guard.
 *
 * A non-`subagent` action is left untouched. A `spin` agent session is guarded
 * regardless of its skill-load record; otherwise a session that recorded
 * loading `agent_spinner` is guarded on the same condition; any session with
 * neither is left untouched. A guarded `subagent` call is allowed when an open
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

  const isSpinSession = event.agent === GUARDED_AGENT
  const loadedSkill = options.sessionLoadedAgentSpinner === true
  if (!isSpinSession && !loadedSkill) return { denied: false }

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
