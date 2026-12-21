/**
 * Direct `command` step helpers: bounded output capture, shell lookup, process
 * identity, and the default shell spawner. Kept apart from the tick wiring so
 * the capture and lookup rules test as plain data transforms.
 */

import { execFile, spawn, type ChildProcess } from "node:child_process"
import { accessSync, constants, statSync } from "node:fs"
import { delimiter, join } from "node:path"

/** The maximum bytes retained per output stream for one command attempt. */
export const COMMAND_OUTPUT_LIMIT_BYTES = 10 * 1024 * 1024

/**
 * A bounded tail buffer: it appends chunks in arrival order, discards the
 * oldest bytes once more than `limit` are retained, and keeps the retained
 * count at or below the limit regardless of total output. Memory stays bounded
 * by the limit plus one appended chunk.
 */
export class TailBuffer {
  private readonly chunks: Buffer[] = []
  private headOffset = 0
  private retained = 0
  private total = 0
  private didTruncate = false
  readonly limit: number

  constructor(limit: number = COMMAND_OUTPUT_LIMIT_BYTES) {
    this.limit = Math.max(0, limit)
  }

  append(chunk: Uint8Array | string): void {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk)
    if (buffer.length === 0) return
    this.total += buffer.length
    this.chunks.push(buffer)
    this.retained += buffer.length
    while (this.retained > this.limit && this.chunks.length > 0) {
      const excess = this.retained - this.limit
      const first = this.chunks[0]
      const firstAvailable = first.length - this.headOffset
      if (excess >= firstAvailable) {
        this.chunks.shift()
        this.headOffset = 0
        this.retained -= firstAvailable
      } else {
        this.headOffset += excess
        this.retained -= excess
      }
      this.didTruncate = true
    }
  }

  /** Bytes currently retained in memory, never above the limit. */
  get retainedBytes(): number {
    return this.retained
  }

  /** Total bytes appended over the stream's lifetime. */
  get totalBytes(): number {
    return this.total
  }

  /** Whether any bytes were discarded because the limit was exceeded. */
  get truncated(): boolean {
    return this.didTruncate || this.total > this.limit
  }

  /** Copy the retained tail as one buffer. */
  toBuffer(): Buffer {
    if (this.retained === 0) return Buffer.alloc(0)
    const parts: Buffer[] = []
    for (let index = 0; index < this.chunks.length; index++) {
      const chunk = this.chunks[index]
      parts.push(index === 0 && this.headOffset > 0 ? chunk.subarray(this.headOffset) : chunk)
    }
    return Buffer.concat(parts, this.retained)
  }
}

/** Resolve a shell name against PATH to its executable path, or null when absent. */
export function commandShellPath(shell: string): string | null {
  const pathEnv = process.env.PATH ?? ""
  for (const dir of pathEnv.split(delimiter)) {
    if (dir === "") continue
    const candidate = join(dir, shell)
    try {
      if (!statSync(candidate).isFile()) continue
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      // Keep looking; a missing or non-executable candidate is not a hit.
    }
  }
  return null
}

/**
 * Read a process's own start time in epoch milliseconds through `ps -o
 * lstart=`, returning null when the process is gone or its start time is
 * unreadable. The marker's child identity compares this value, so a reused pid
 * with a different start time is never mistaken for the recorded child.
 */
export function processStartTime(pid: number): Promise<number | null> {
  return new Promise((resolve) => {
    if (!Number.isInteger(pid) || pid <= 0) {
      resolve(null)
      return
    }
    execFile("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }, (error, stdout) => {
      if (error) {
        resolve(null)
        return
      }
      const text = String(stdout).trim()
      if (text.length === 0) {
        resolve(null)
        return
      }
      const parsed = Date.parse(text)
      resolve(Number.isNaN(parsed) ? null : parsed)
    })
  })
}

/** One exit observation of a spawned command child. */
export interface CommandExit {
  readonly code: number | null
  readonly signal: string | null
  /** A spawn error event, present when the child never started. */
  readonly error?: Error
}

/** The child-process handle a command attempt supervises. */
export interface CommandChild {
  readonly pid: number | undefined
  readonly stdout: NodeJS.ReadableStream | null
  readonly stderr: NodeJS.ReadableStream | null
  readonly exited: Promise<CommandExit>
  /** Kill the child's whole process group, falling back to the child itself. */
  killGroup(signal?: NodeJS.Signals): void
}

/**
 * Spawn `<shell> -c <command>` with the resolved cwd, ignored stdin, piped
 * output streams, and its own process group. The shell name, cwd, and command
 * are never concatenated into a shell string: the command text is passed once
 * as the `-c` argument.
 */
export function spawnShellCommand(input: {
  readonly shellPath: string
  readonly command: string
  readonly cwd: string
}): CommandChild {
  const child: ChildProcess = spawn(input.shellPath, ["-c", input.command], {
    cwd: input.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  })
  const exited = new Promise<CommandExit>((resolve) => {
    let settled = false
    const done = (value: CommandExit): void => {
      if (settled) return
      settled = true
      resolve(value)
    }
    child.once("error", (error) => done({ code: null, signal: null, error }))
    child.once("close", (code, signal) => done({ code, signal: signal ?? null }))
  })
  return {
    pid: child.pid,
    stdout: child.stdout,
    stderr: child.stderr,
    exited,
    killGroup(signal = "SIGKILL") {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, signal)
          return
        } catch {
          // Fall through to killing the child itself when the group is gone.
        }
      }
      try {
        child.kill(signal)
      } catch {
        // The child is already gone.
      }
    },
  }
}
