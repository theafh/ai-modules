/**
 * Wind-down checkpoint: the evidence an operator needs about an abandoned step's
 * partial work. The runtime records it and leaves the working tree untouched.
 */

import { execFileSync } from "node:child_process"
import { writeJsonAtomic } from "./atomic.js"
import { checkpointPath } from "./state.js"

export interface CheckpointRecord {
  readonly step: string
  readonly head: string | null
  readonly porcelain: string
  readonly changedPaths: string[]
  readonly at: string
}

function git(repo: string, args: string[]): string | null {
  try {
    // Capture stderr: a repo with no git history is an expected, silent miss.
    return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  } catch {
    return null
  }
}

/** Write `checkpoint/<step-id>.json` for an abandoned step. */
export function writeCheckpoint(
  runDir: string,
  stepId: string,
  repo: string,
  now: number,
): CheckpointRecord {
  const head = git(repo, ["rev-parse", "HEAD"])?.trim() ?? null
  const porcelain = git(repo, ["status", "--porcelain"]) ?? ""
  const changedPaths = porcelain
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.replace(/^\S+\s+/, ""))
  const record: CheckpointRecord = {
    step: stepId,
    head,
    porcelain,
    changedPaths,
    at: new Date(now).toISOString(),
  }
  writeJsonAtomic(checkpointPath(runDir, stepId), record)
  return record
}
