/**
 * Lane isolation: each parallel lane and each top-level worktree block runs in
 * its own git worktree and branch, so two work items never share an index or a
 * working tree. A lane is the set of instances under one `foreach` work item or
 * one `worktree` block, keyed hierarchically by the enclosing block node ids and
 * their item/iteration/worktree frames (`s3/t1`, `s3/t1/s7/w1`, `s2/wt-feature-a`).
 *
 * A lane instance is one whose enclosing frames include at least one `foreach`
 * or `worktree`; a `do` frame is a lane boundary only once a `foreach` or
 * `worktree` sits above it. The worktree path and branch name are derived from
 * the lane key, and the enclosing lane is the longest lane-key prefix.
 */

import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, unlinkSync } from "node:fs"
import { join, resolve } from "node:path"
import type { StepInstance } from "./state.js"

export interface LaneRef {
  /** The full lane key. */
  readonly key: string
  /** The worktree directory under the run directory. */
  readonly path: string
  /** The `macro-lane/<runId>/<sanitized key>` branch. */
  readonly branch: string
  /** The enclosing lane key, or null for a top-level lane. */
  readonly parent: string | null
}

/** Sanitize a lane key into a single path/branch segment. */
export function sanitizeLaneKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, "-")
}

/**
 * The worktree block's name when `key` is a worktree key, or null for an
 * ordinary lane key. A key is a worktree key when its last segment starts with
 * `wt-`; the name is the remainder.
 */
export function worktreeNameOf(key: string): string | null {
  const segments = key.split("/")
  const last = segments[segments.length - 1] ?? ""
  return last.startsWith("wt-") ? last.slice("wt-".length) : null
}

/** The worktree path for a lane or worktree key, under the run directory. */
export function laneWorktreePath(runDir: string, key: string): string {
  const name = worktreeNameOf(key)
  if (name !== null) return join(runDir, "worktrees", sanitizeLaneKey(name))
  return join(runDir, "lanes", sanitizeLaneKey(key))
}

/** The branch name for a lane or worktree key. */
export function laneBranch(runId: string, key: string): string {
  const name = worktreeNameOf(key)
  if (name !== null) return `macro-worktree/${runId}/${sanitizeLaneKey(name)}`
  return `macro-lane/${runId}/${sanitizeLaneKey(key)}`
}

/**
 * Every lane-boundary key the instance sits under, outermost first. A `foreach`
 * frame or a `worktree` frame opens a lane, and a `do` frame opens one once any
 * enclosing `foreach` or `worktree` frame has opened one, so a `do` inside a
 * `worktree` block opens a nested lane. The lane string already carries the
 * segments in frame order, so each frame consumes its node-id and frame segment
 * pair.
 */
export function laneKeysOf(instance: StepInstance): string[] {
  const frames = instance.foreachs ?? []
  if (frames.length === 0 || instance.lane === "") return []
  const segments = instance.lane.split("/")
  const keys: string[] = []
  let position = 0
  let inLane = false
  for (const frame of frames) {
    if (frame.kind === "foreach" || frame.kind === "worktree") inLane = true
    position += 2
    if (inLane) keys.push(segments.slice(0, position).join("/"))
  }
  return keys
}

/** The instance's own lane key, or null when it belongs to no lane. */
export function ownLaneKey(instance: StepInstance): string | null {
  const keys = laneKeysOf(instance)
  return keys.length > 0 ? keys[keys.length - 1] : null
}

/** The enclosing lane key for one of the instance's lane keys, or null. */
export function enclosingLaneKey(instance: StepInstance, key: string): string | null {
  const keys = laneKeysOf(instance)
  const index = keys.indexOf(key)
  return index > 0 ? keys[index - 1] : null
}

/** Whether any instance of the lane subtree sits under `key`. */
export function inLaneSubtree(instance: StepInstance, key: string): boolean {
  return laneKeysOf(instance).includes(key)
}

/** The stderr of a failed git invocation, or its message when no stderr exists. */
function gitErrorText(error: unknown): string {
  if (error instanceof Error && "stderr" in error) {
    const stderr = (error as { stderr?: Buffer | string }).stderr
    if (stderr !== undefined && String(stderr).trim().length > 0) return String(stderr).trim()
  }
  return error instanceof Error ? error.message : String(error)
}

/** A git invocation's outcome: whether it exited zero, and its captured streams. */
interface GitResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
}

/** Run git and capture its exit status, stdout, and stderr instead of discarding them. */
function gitResult(cwd: string, args: readonly string[]): GitResult {
  try {
    const stdout = execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim()
    return { ok: true, stdout, stderr: "" }
  } catch (error) {
    return { ok: false, stdout: "", stderr: gitErrorText(error) }
  }
}

/** A git invocation that returns trimmed stdout, or null on a non-zero exit. */
function git(cwd: string, args: readonly string[]): string | null {
  const result = gitResult(cwd, args)
  return result.ok ? result.stdout : null
}

/** Whether a directory is a git repository. */
export function isGitRepo(repo: string): boolean {
  return git(repo, ["rev-parse", "--git-dir"]) !== null
}

/** The branch a worktree has checked out, or null when detached or outside git. */
export function currentBranch(repo: string): string | null {
  const branch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])
  return branch !== null && branch !== "HEAD" ? branch : null
}

/** Whether a local branch exists. */
function branchExists(repo: string, branch: string): boolean {
  return git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]) !== null
}

/**
 * Create a lane's worktree and branch when neither exists, reusing both when
 * they do so a retried or resumed first instance never fails on `git worktree
 * add`. A nested lane branches from its enclosing lane's branch. A failed
 * `git worktree add` throws instead of returning a ref, so the caller fails the
 * step rather than dispatching into a path that is not a lane worktree.
 */
export function ensureLaneWorktree(input: {
  readonly repo: string
  readonly runId: string
  readonly runDir: string
  readonly key: string
  readonly parent: string | null
}): LaneRef {
  const path = laneWorktreePath(input.runDir, input.key)
  const branch = laneBranch(input.runId, input.key)
  const ref: LaneRef = { key: input.key, path, branch, parent: input.parent }
  if (existsSync(join(path, ".git"))) return ref
  mkdirSync(join(input.runDir, worktreeNameOf(input.key) !== null ? "worktrees" : "lanes"), {
    recursive: true,
  })
  if (branchExists(input.repo, branch)) {
    if (git(input.repo, ["worktree", "add", path, branch]) === null) {
      throw new Error(`git worktree add failed for lane ${input.key} at ${path}`)
    }
    return ref
  }
  const base = input.parent !== null ? laneBranch(input.runId, input.parent) : "HEAD"
  if (git(input.repo, ["worktree", "add", "-b", branch, path, base]) === null) {
    throw new Error(`git worktree add failed for lane ${input.key} at ${path}`)
  }
  return ref
}

/** A worktree's porcelain status, or null when it is gone. */
export function lanePorcelain(path: string): string | null {
  return git(path, ["status", "--porcelain"])
}

/** Whether a worktree has uncommitted changes. */
export function laneDirty(path: string): boolean {
  const status = lanePorcelain(path)
  return status === null ? true : status.length > 0
}

/**
 * The context a genuine cherry-pick conflict leaves behind in the fold target:
 * the selected commits, the unmerged paths, the target branch, and the HEAD the
 * target had before the pick started.
 */
export interface FoldConflict {
  readonly target: string
  readonly branch: string
  readonly commits: readonly string[]
  readonly paths: readonly string[]
  readonly preHead: string
  readonly error: string
}

/** The bounded error class a failed fold reports, never raw git stderr. */
export type FoldErrorClass = "conflict" | "dirty-target" | "git-error"

export interface FoldResult {
  readonly status: "clean" | "folded" | "failed"
  readonly commits: readonly string[]
  readonly error?: string
  /** A fixed token for a failed fold's cause, safe to publish in status. */
  readonly errorClass?: FoldErrorClass
  /**
   * Present only when a genuine conflict was left in place for a resolver: the
   * cherry-pick is still paused in `target` and must be completed or aborted.
   */
  readonly conflict?: FoldConflict
}

/** Paths with unmerged index entries in a worktree, sorted. */
function unmergedPaths(cwd: string): string[] {
  const output = git(cwd, ["diff", "--name-only", "--diff-filter=U"])
  if (output === null || output.length === 0) return []
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

/** The stderr text of a failed git invocation. */
function stderrOf(error: unknown): string {
  return error instanceof Error && "stderr" in error && (error as { stderr?: Buffer | string }).stderr
    ? String((error as { stderr?: Buffer | string }).stderr).trim()
    : error instanceof Error
      ? error.message
      : String(error)
}

/**
 * Fold a lane's branch into the target worktree: cherry-pick, in one invocation
 * and in their own oldest-first order, the lane-branch commits the target does
 * not already carry. An empty selection runs no `git cherry-pick`.
 *
 * A failed pick normally aborts the whole sequence, so the target returns to its
 * pre-fold state. With `keepConflict` set, a genuine conflict (unmerged index
 * entries) in a clean pre-fold target is left paused in place and returned as
 * `conflict` so a resolver child can repair it; a dirty pre-fold target is still
 * aborted untouched, so operator uncommitted work is never overwritten. A
 * non-conflict failure (dirty index, untracked collision, missing branch) never
 * yields a `conflict`.
 */
export function foldLane(input: {
  readonly target: string
  readonly runId: string
  readonly key: string
  readonly keepConflict?: boolean
  /** Commits a resolver already verified applied, excluded from the selection. */
  readonly excludeCommits?: readonly string[]
}): FoldResult {
  const branch = laneBranch(input.runId, input.key)
  const cherry = git(input.target, ["cherry", "HEAD", branch])
  if (cherry === null) {
    return {
      status: "failed",
      commits: [],
      error: `git cherry could not read ${branch}`,
      errorClass: "git-error",
    }
  }
  // `git cherry` only selects the commits; its output order is unspecified.
  const excluded = new Set(input.excludeCommits ?? [])
  const selected = new Set(
    cherry
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("+"))
      .map((line) => line.slice(1).trim())
      .filter((commit) => !excluded.has(commit)),
  )
  if (selected.size === 0) return { status: "clean", commits: [] }
  const graph = git(input.target, ["rev-list", "--reverse", "--topo-order", branch])
  if (graph === null) {
    return {
      status: "failed",
      commits: [],
      error: `git rev-list could not read ${branch}`,
      errorClass: "git-error",
    }
  }
  // Order the selected commits oldest-first from the branch's own history.
  const commits = graph
    .split("\n")
    .map((line) => line.trim())
    .filter((commit) => selected.has(commit))
  const preHead = git(input.target, ["rev-parse", "HEAD"]) ?? ""
  const preStatus = git(input.target, ["status", "--porcelain"]) ?? ""
  try {
    execFileSync("git", ["cherry-pick", ...commits], {
      cwd: input.target,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
    return { status: "folded", commits }
  } catch (error) {
    const message = stderrOf(error)
    const paths = unmergedPaths(input.target)
    const genuine = paths.length > 0
    const errorClass: FoldErrorClass = genuine
      ? "conflict"
      : preStatus.length > 0
        ? "dirty-target"
        : "git-error"
    if (genuine && input.keepConflict === true && preStatus.length === 0 && preHead.length > 0) {
      const targetBranch = currentBranch(input.target) ?? "HEAD"
      return {
        status: "failed",
        commits,
        error: message,
        errorClass,
        conflict: {
          target: input.target,
          branch: targetBranch,
          commits,
          paths,
          preHead,
          error: message,
        },
      }
    }
    try {
      execFileSync("git", ["cherry-pick", "--abort"], {
        cwd: input.target,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      })
    } catch {
      // No sequencer to abort (a dirty index refused the pick); tolerate it.
    }
    return { status: "failed", commits, error: message, errorClass }
  }
}

/**
 * Read-only check whether every commit on a lane branch is already present in
 * `target`'s HEAD, using the same `git cherry` read `foldLane` runs before any
 * cherry-pick. An empty `+` selection is fully integrated; an unreadable branch
 * is not integrated.
 */
export function laneIntegrated(target: string, runId: string, key: string): boolean {
  const branch = laneBranch(runId, key)
  const cherry = git(target, ["cherry", "HEAD", branch])
  if (cherry === null) return false
  return cherry
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .every((line) => !line.startsWith("+"))
}

/**
 * Whether the target still has a cherry-pick in progress: either a paused
 * commit waiting to be continued, or a sequencer todo left behind when a
 * resolver committed one conflicted commit by hand (which clears
 * CHERRY_PICK_HEAD while later selected commits are still queued).
 */
function cherryPickPending(target: string): boolean {
  if (git(target, ["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"]) !== null) {
    return true
  }
  const sequencer = git(target, ["rev-parse", "--git-path", "sequencer"])
  if (sequencer === null) return false
  return existsSync(join(resolve(target, sequencer), "todo"))
}

/** The files a commit changes, sorted. */
function commitPaths(cwd: string, commit: string): string[] {
  const output = git(cwd, ["show", "--name-only", "--format=", commit]) ?? ""
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .sort()
}

/** The subject line of a commit, or empty when it is unreadable. */
function commitSubject(cwd: string, commit: string): string {
  return git(cwd, ["log", "-1", "--format=%s", commit]) ?? ""
}

/** The stable patch id of a commit's diff, or null when it has none. */
function commitPatchId(cwd: string, commit: string): string | null {
  const diff = gitResult(cwd, ["show", "--format=", "--patch", commit])
  if (!diff.ok || diff.stdout.length === 0) return null
  try {
    const output = execFileSync("git", ["patch-id", "--stable"], {
      cwd,
      input: diff.stdout,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim()
    const id = output.split(/\s+/)[0]
    return id !== undefined && id.length > 0 ? id : null
  } catch {
    return null
  }
}

/**
 * The selected lane commits with no counterpart among the commits applied since
 * `preHead`. A cherry-pick copy matches by patch id or by its preserved subject,
 * and a resolver's hand commit that replaced a conflicted pick matches by a
 * changed path, so another lane's commits folded into the same target neither
 * mask a missing lane commit nor fail a correct resolution.
 */
function unmatchedLaneCommits(
  cwd: string,
  selected: readonly string[],
  applied: readonly string[],
): string[] {
  const candidates = applied.map((commit) => ({
    subject: commitSubject(cwd, commit),
    patchId: commitPatchId(cwd, commit),
    paths: commitPaths(cwd, commit),
    used: false,
  }))
  const unmatched: string[] = []
  for (const commit of selected) {
    const subject = commitSubject(cwd, commit)
    const patchId = commitPatchId(cwd, commit)
    const paths = commitPaths(cwd, commit)
    const match = candidates.find(
      (candidate) =>
        !candidate.used &&
        ((patchId !== null && candidate.patchId === patchId) ||
          (subject.length > 0 && candidate.subject === subject) ||
          paths.some((path) => candidate.paths.includes(path))),
    )
    if (match === undefined) {
      unmatched.push(commit)
      continue
    }
    match.used = true
  }
  return unmatched
}

/**
 * Complete a cherry-pick a resolver repaired: refuse when unmerged paths remain,
 * continue a still-paused pick (including a sequencer the resolver left behind
 * by committing one conflicted commit by hand), require the target HEAD to
 * advance past the pre-fold HEAD, and verify each of the lane's selected
 * commits was applied so an incomplete multi-commit pick never marks the fold
 * folded, while another lane's commits folded into the same target do not
 * disturb the check.
 */
export function completeResolvedFold(input: {
  readonly target: string
  readonly commits: readonly string[]
  readonly preHead: string
}): { readonly ok: boolean; readonly error?: string } {
  const remaining = unmergedPaths(input.target)
  if (remaining.length > 0) {
    return { ok: false, error: `unresolved conflicts remain in ${remaining.join(", ")}` }
  }
  if (cherryPickPending(input.target)) {
    const continued = gitResult(input.target, [
      "-c",
      "core.editor=true",
      "cherry-pick",
      "--continue",
    ])
    if (!continued.ok) {
      const afterConflict = unmergedPaths(input.target)
      if (afterConflict.length > 0) {
        return {
          ok: false,
          error: `unresolved conflicts remain in ${afterConflict.join(", ")}`,
        }
      }
      return { ok: false, error: continued.stderr || "git cherry-pick --continue failed" }
    }
  }
  const after = unmergedPaths(input.target)
  if (after.length > 0) {
    return { ok: false, error: `unresolved conflicts remain in ${after.join(", ")}` }
  }
  const head = git(input.target, ["rev-parse", "HEAD"])
  if (head === null) return { ok: false, error: "could not read target HEAD" }
  if (head === input.preHead) {
    return { ok: false, error: "resolver reported ok but the cherry-pick did not apply" }
  }
  const appliedText = git(input.target, ["rev-list", `${input.preHead}..HEAD`])
  if (appliedText === null) return { ok: false, error: "could not list applied lane commits" }
  const applied = appliedText
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const unmatched = unmatchedLaneCommits(input.target, input.commits, applied)
  if (unmatched.length > 0) {
    return {
      ok: false,
      error: `expected ${input.commits.length} applied lane commits but ${unmatched.length} were not applied: ${unmatched.join(", ")}`,
    }
  }
  const drift = lockstepVersionDrift(input.target)
  if (drift !== null) return { ok: false, error: drift }
  return { ok: true }
}

/** One lockstep manifest surface's per-plugin version map. */
interface LockstepSurface {
  readonly label: (plugin: string) => string
  readonly versions: ReadonlyMap<string, string | null>
}

/**
 * Read one plugin manifest's version from the target's committed HEAD tree, or
 * an error when unreadable. Reading HEAD rather than the worktree keeps an
 * unstaged working-tree edit from masking committed drift.
 */
function readPluginManifestVersion(target: string, relative: string): {
  readonly version: string | null
  readonly error?: string
} {
  const file = gitResult(target, ["show", `HEAD:${relative}`])
  if (!file.ok) {
    return {
      version: null,
      error: file.stderr || `${relative} is not present in HEAD`,
    }
  }
  try {
    const parsed = JSON.parse(file.stdout) as Record<string, unknown>
    return {
      version: typeof parsed.version === "string" && parsed.version.length > 0 ? parsed.version : null,
    }
  } catch (error) {
    return {
      version: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Read one marketplace manifest's plugin name-to-version map from the target's
 * committed HEAD tree.
 */
function readMarketplaceVersions(target: string, relative: string): {
  readonly versions: Map<string, string | null>
  readonly error?: string
} {
  const versions = new Map<string, string | null>()
  const file = gitResult(target, ["show", `HEAD:${relative}`])
  if (!file.ok) {
    return {
      versions,
      error: file.stderr || `${relative} is not present in HEAD`,
    }
  }
  try {
    const parsed = JSON.parse(file.stdout) as Record<string, unknown>
    const entries = Array.isArray(parsed.plugins) ? parsed.plugins : []
    for (const entry of entries) {
      if (typeof entry !== "object" || entry === null) continue
      const record = entry as Record<string, unknown>
      if (typeof record.name !== "string" || record.name.length === 0) continue
      const version =
        typeof record.version === "string" && record.version.length > 0 ? record.version : null
      versions.set(record.name, version)
    }
    return { versions }
  } catch (error) {
    return {
      versions,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Verify that every plugin's version agrees across its lockstep surfaces:
 * `plugins/<plugin>/.codex-plugin/plugin.json`,
 * `plugins/<plugin>/.claude-plugin/plugin.json`,
 * `.agents/plugins/marketplace.json`, and `.claude-plugin/marketplace.json`.
 * Returns a reason naming the plugin and disagreeing or missing surfaces when
 * they drift, or null when the manifests agree or none are present.
 */
export function lockstepVersionDrift(target: string): string | null {
  const codexVersions = new Map<string, string | null>()
  const claudeVersions = new Map<string, string | null>()
  const agentsVersions = new Map<string, string | null>()
  const claudeMarketplaceVersions = new Map<string, string | null>()
  const tree = git(target, ["ls-tree", "-r", "--name-only", "HEAD"])
  if (tree === null) return null
  const tracked = new Set(
    tree
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  )
  let anyManifest = false
  const pluginNames = new Set<string>()
  for (const relative of tracked) {
    const match = /^plugins\/([^/]+)\/(?:\.codex-plugin|\.claude-plugin)\/plugin\.json$/.exec(relative)
    if (match !== null) pluginNames.add(match[1])
  }
  for (const plugin of [...pluginNames].sort()) {
    const codexRelative = `plugins/${plugin}/.codex-plugin/plugin.json`
    const claudeRelative = `plugins/${plugin}/.claude-plugin/plugin.json`
    if (tracked.has(codexRelative)) {
      anyManifest = true
      const read = readPluginManifestVersion(target, codexRelative)
      if (read.error !== undefined) {
        return `lockstep manifest unreadable at ${codexRelative}: ${read.error}`
      }
      codexVersions.set(plugin, read.version)
    }
    if (tracked.has(claudeRelative)) {
      anyManifest = true
      const read = readPluginManifestVersion(target, claudeRelative)
      if (read.error !== undefined) {
        return `lockstep manifest unreadable at ${claudeRelative}: ${read.error}`
      }
      claudeVersions.set(plugin, read.version)
    }
  }
  for (const [relative, destination] of [
    [".agents/plugins/marketplace.json", agentsVersions],
    [".claude-plugin/marketplace.json", claudeMarketplaceVersions],
  ] as const) {
    if (!tracked.has(relative)) continue
    anyManifest = true
    const read = readMarketplaceVersions(target, relative)
    if (read.error !== undefined) {
      return `lockstep manifest unreadable at ${relative}: ${read.error}`
    }
    for (const [plugin, version] of read.versions) destination.set(plugin, version)
  }
  if (!anyManifest) return null
  const surfaces: LockstepSurface[] = [
    {
      label: (plugin) => `plugins/${plugin}/.codex-plugin/plugin.json`,
      versions: codexVersions,
    },
    {
      label: (plugin) => `plugins/${plugin}/.claude-plugin/plugin.json`,
      versions: claudeVersions,
    },
    { label: () => ".agents/plugins/marketplace.json", versions: agentsVersions },
    { label: () => ".claude-plugin/marketplace.json", versions: claudeMarketplaceVersions },
  ]
  const plugins = new Set<string>()
  for (const surface of surfaces) {
    for (const plugin of surface.versions.keys()) plugins.add(plugin)
  }
  for (const plugin of [...plugins].sort()) {
    const missing: string[] = []
    const found: { readonly surface: string; readonly version: string }[] = []
    for (const surface of surfaces) {
      const label = surface.label(plugin)
      const version = surface.versions.get(plugin)
      if (version === null || version === undefined) {
        missing.push(label)
        continue
      }
      found.push({ surface: label, version })
    }
    if (missing.length > 0) {
      return `lockstep version drift for plugin ${plugin}: missing from ${missing.join(", ")}`
    }
    const versions = new Set(found.map((entry) => entry.version))
    if (versions.size > 1) {
      return `lockstep version drift for plugin ${plugin}: ${found.map((entry) => `${entry.surface}=${entry.version}`).join(", ")} disagree`
    }
  }
  return null
}

/**
 * Abort a paused cherry-pick back to the clean pre-fold target. `git
 * cherry-pick --abort` restores the pre-pick tree; if it leaves unmerged paths
 * or a different HEAD behind, reset to the recorded pre-fold HEAD as a fallback.
 * Returns an error string when the target could not be restored.
 */
export function abortFold(input: { readonly target: string; readonly preHead: string }): string | null {
  gitResult(input.target, ["cherry-pick", "--abort"])
  const head = git(input.target, ["rev-parse", "HEAD"])
  if (head === input.preHead && unmergedPaths(input.target).length === 0) return null
  gitResult(input.target, ["cherry-pick", "--quit"])
  const reset = gitResult(input.target, ["reset", "--hard", input.preHead])
  const restored = git(input.target, ["rev-parse", "HEAD"])
  if (!reset.ok || restored !== input.preHead || unmergedPaths(input.target).length > 0) {
    return reset.stderr || "could not restore the target to its pre-fold HEAD"
  }
  return null
}

/** Push one branch to `origin` with an upstream. */
export function pushBranch(repo: string, branch: string): boolean {
  try {
    execFileSync("git", ["push", "-u", "origin", branch], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
    return true
  } catch {
    return false
  }
}

/** A lane removal's outcome, carrying the git error when the worktree survived. */
export interface LaneRemoval {
  readonly removed: boolean
  readonly branchDeleted: boolean
  readonly remoteDeleted: boolean
  /** The git stderr that explains a failed worktree removal. */
  readonly error?: string
}

/**
 * Remove a lane's worktree and delete its local and remote branch. Every
 * outcome is reported rather than discarded, so the caller can log why a
 * worktree survived; the branch deletions still run after a failed removal.
 */
export function removeLaneWorktree(input: {
  readonly repo: string
  readonly runId: string
  readonly runDir: string
  readonly key: string
}): LaneRemoval {
  const path = laneWorktreePath(input.runDir, input.key)
  const branch = laneBranch(input.runId, input.key)
  const removal = gitResult(input.repo, ["worktree", "remove", "--force", path])
  const branchDeletion = gitResult(input.repo, ["branch", "-D", branch])
  // A lane branch stays local until the folded run branch is pushed, so a
  // remote delete would fail on every completed lane. Probe the remote first
  // and treat an absent branch as already gone instead of logging a false
  // failure; an unreachable remote still falls through to the push attempt.
  const remoteRefs = gitResult(input.repo, ["ls-remote", "--heads", "origin", branch])
  const remoteDeletion =
    remoteRefs.ok && remoteRefs.stdout.trim().length === 0
      ? { ok: true, stdout: "", stderr: "" }
      : gitResult(input.repo, ["push", "origin", "--delete", branch])
  return {
    removed: removal.ok,
    branchDeleted: branchDeletion.ok,
    remoteDeleted: remoteDeletion.ok,
    ...(removal.ok ? {} : { error: removal.stderr || "git worktree remove failed" }),
  }
}

export interface SeedResult {
  readonly status: "seeded" | "clean" | "skipped" | "no_git"
  readonly sha?: string
}

/**
 * Commit the run repository's tracked and untracked changes onto its checked-out
 * branch as the run's seed commit, so every lane branches from a clean tree that
 * already contains them. A clean tree records no commit; a repository with no
 * configured identity skips the commit instead of failing the run, and a skipped
 * seed leaves the index exactly as it found it.
 */
export function seedRepo(repo: string): SeedResult {
  if (!isGitRepo(repo)) return { status: "no_git" }
  const dirty = git(repo, ["status", "--porcelain"])
  if (dirty === null || dirty.length === 0) return { status: "clean" }
  // Read the identity before staging, so a skipped seed never rewrites the index.
  const email = git(repo, ["config", "user.email"])
  const name = git(repo, ["config", "user.name"])
  if (email === null || email.length === 0 || name === null || name.length === 0) {
    return { status: "skipped" }
  }
  const indexPath = git(repo, ["rev-parse", "--git-path", "index"])
  const indexFile = indexPath !== null ? resolve(repo, indexPath) : null
  const backup = indexFile !== null ? `${indexFile}.macro-loop-seed` : null
  const hadIndex = indexFile !== null && existsSync(indexFile)
  if (hadIndex && backup !== null) copyFileSync(indexFile, backup)
  git(repo, ["add", "-A"])
  try {
    execFileSync("git", ["commit", "-q", "-m", "macro-loop: seed uncommitted work"], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch {
    restoreIndex(indexFile, backup, hadIndex)
    return { status: "skipped" }
  }
  if (backup !== null) {
    try {
      unlinkSync(backup)
    } catch {
      // A missing backup leaves nothing to clean up.
    }
  }
  const sha = git(repo, ["rev-parse", "HEAD"])
  return { status: "seeded", ...(sha !== null ? { sha } : {}) }
}

/** Restore the index a failed seed commit staged into, so the tree is unchanged. */
function restoreIndex(indexFile: string | null, backup: string | null, hadIndex: boolean): void {
  if (indexFile === null) return
  try {
    if (hadIndex && backup !== null) {
      copyFileSync(backup, indexFile)
      unlinkSync(backup)
    } else {
      // No index existed before the seed, so drop the one `git add` created.
      unlinkSync(indexFile)
    }
  } catch {
    // The skip is reported either way; nothing further can restore the index.
  }
}
