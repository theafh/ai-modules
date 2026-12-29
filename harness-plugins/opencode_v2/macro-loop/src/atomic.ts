/**
 * Small filesystem helpers shared by the runtime and the inbox: a JSON write
 * that never leaves a partially written file, and a tolerant read.
 */

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

/** Write JSON atomically: a temp file in the same directory, then a rename. */
export function writeJsonAtomic(path: string, value: unknown): void {
  writeJsonAtomicWith(path, `${JSON.stringify(value, null, 2)}\n`)
}

/** Write compact JSON atomically, with no indentation, for large documents. */
export function writeJsonAtomicCompact(path: string, value: unknown): void {
  writeJsonAtomicWith(path, `${JSON.stringify(value)}\n`)
}

function writeJsonAtomicWith(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    writeFileSync(temp, text)
    renameSync(temp, path)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch {
      // The temp file never existed; the original write error is the one to raise.
    }
    throw error
  }
}

/** Read a JSON file, or return null when it is missing or unreadable. */
export function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T
  } catch {
    return null
  }
}

/** Read a file as text, or return null when it is missing. */
export function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return null
  }
}

/** Create a directory and its parents. */
export function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true })
}
