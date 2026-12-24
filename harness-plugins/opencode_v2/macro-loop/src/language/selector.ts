/**
 * Selector parsing and resolution.
 *
 * A selector is stored in the AST as `{kind, args}` and is never expanded to a
 * frozen list. At run time the resolver maps it to an ordered work set against
 * the repository: `tasks(...)` and `files(...)` sort by ascending
 * repo-relative path, and `git(ahead_of=)` follows `git rev-list` order.
 */

import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { basename, dirname, join, relative, resolve, sep } from "node:path"
import type { Selector } from "./ast.js"

/** One unit of work a selector yields. */
export interface WorkItem {
  /** The identifier `$<var>` resolves to. */
  readonly id: string
  /** The repo-relative path, when the item names a file. */
  readonly path?: string
  /** The task frontmatter, for a `tasks(...)` item. */
  readonly meta?: Readonly<Record<string, string>>
}

/** One selector kind and the argument keys it accepts. */
export interface SelectorSpec {
  readonly kind: Selector["kind"]
  readonly keys: readonly string[]
}

/**
 * Every selector kind with its argument keys, in the order help renders them.
 * This one table is the help renderer's source, and it supplies the kind list
 * and the `tasks` key list `parseSelector` accepts; `files`, `git`, and
 * `picked` validate their own keys in `parseSelector` itself.
 */
export const SELECTORS: readonly SelectorSpec[] = [
  { kind: "tasks", keys: ["status", "scope", "scope_exact", "scope_glob", "name", "path", "match"] },
  { kind: "scopes", keys: ["status"] },
  { kind: "files", keys: ["glob"] },
  { kind: "git", keys: ["ahead_of"] },
  { kind: "picked", keys: ["status"] },
]

/** The selector kinds `parseSelector` accepts, derived from `SELECTORS`. */
export const SELECTOR_KINDS: readonly Selector["kind"][] = SELECTORS.map((entry) => entry.kind)

/** The argument keys a `tasks(...)` selector accepts, derived from `SELECTORS`. */
export const TASK_ARG_KEYS: readonly string[] =
  SELECTORS.find((entry) => entry.kind === "tasks")?.keys ?? []

/**
 * Parse one selector token such as `tasks(status=open)` into `{kind, args}`.
 * Returns null for a token that is not a well-formed selector.
 */
export function parseSelector(raw: string): Selector | null {
  const match = /^([a-z]+)\((.*)\)$/.exec(raw)
  if (!match) return null
  const kind = match[1]
  if (!SELECTOR_KINDS.includes(kind as (typeof SELECTOR_KINDS)[number])) return null
  const args: Record<string, string> = {}
  const inner = match[2].trim()
  if (inner.length === 0) {
    // `picked()` names the task a `pick` step chose for the next `do`
    // iteration, and `scopes()` names every distinct live scope; every other
    // selector needs at least one argument.
    if (kind === "picked") return { kind: "picked", args }
    if (kind === "scopes") return { kind: "scopes", args }
    return null
  }
  for (const part of inner.split(/\s+/)) {
    const eq = part.indexOf("=")
    if (eq <= 0) return null
    args[part.slice(0, eq)] = part.slice(eq + 1)
  }
  if (kind === "tasks") {
    const keys = Object.keys(args)
    if (keys.length !== 1 || !TASK_ARG_KEYS.includes(keys[0] as (typeof TASK_ARG_KEYS)[number])) {
      return null
    }
  }
  if (kind === "scopes") {
    const keys = Object.keys(args)
    if (keys.length !== 1 || keys[0] !== "status") return null
  }
  if (kind === "files" && Object.keys(args).length !== 1) return null
  if (kind === "files" && !("glob" in args)) return null
  if (kind === "git" && !("ahead_of" in args)) return null
  if (kind === "picked") {
    const keys = Object.keys(args)
    if (keys.length > 0 && (keys.length !== 1 || keys[0] !== "status")) return null
  }
  return { kind: kind as Selector["kind"], args }
}

/** Compile a glob (`*`, `**`, `?`) into a matcher over repo-relative paths. */
export function globToRegExp(glob: string): RegExp {
  let out = "^"
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        out += ".*"
        i++
      } else {
        out += "[^/]*"
      }
    } else if (ch === "?") {
      out += "[^/]"
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  return new RegExp(`${out}$`)
}

/** Read a task file's frontmatter into a flat string map. */
export function readFrontmatter(source: string): Record<string, string> {
  const result: Record<string, string> = {}
  const lines = source.split(/\r?\n/)
  if (lines[0]?.trim() !== "---") return result
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (line.trim() === "---") break
    const eq = line.indexOf(":")
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    result[key] = value
  }
  return result
}

/**
 * Resolve one repo-relative task path a `pick` step returned into a work item.
 * Only a live `tasks/*.md` file is accepted, so a pick cannot point the loop at
 * an arbitrary file or at a task outside the backlog.
 */
export function taskItemAt(root: string, rel: string): WorkItem | null {
  const normalized = toPosix(rel)
  if (!normalized.startsWith("tasks/") || !normalized.endsWith(".md")) return null
  // The pick names one live backlog file: the part after `tasks/` carries no
  // `/` and no `.`/`..` segment, so `tasks/archive/<task>.md` and
  // `tasks/../README.md` are refused before the path is joined onto the root.
  const name = normalized.slice("tasks/".length)
  if (name.length === 0 || name.includes("/") || name === "." || name === "..") return null
  const abs = resolve(root, normalized)
  if (dirname(abs) !== resolve(root, "tasks")) return null
  if (!existsSync(abs)) return null
  let source: string
  try {
    source = readFileSync(abs, "utf8")
  } catch {
    return null
  }
  return {
    id: basename(normalized).replace(/\.md$/, ""),
    path: normalized,
    meta: readFrontmatter(source),
  }
}

/** Walk the repository, skipping VCS and dependency directories. */
function walk(root: string, visit: (abs: string) => void): void {
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop() as string
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry === ".git" || entry === "node_modules" || entry === ".macro-loop") continue
      const abs = join(dir, entry)
      let info
      try {
        info = statSync(abs)
      } catch {
        continue
      }
      if (info.isDirectory()) stack.push(abs)
      else if (info.isFile()) visit(abs)
    }
  }
}

function toPosix(path: string): string {
  return sep === "/" ? path : path.split(sep).join("/")
}

/** Split a `status` value on commas and drop the empty entries. */
function splitStatusList(value: string): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

function taskItems(root: string, args: Readonly<Record<string, string>>): WorkItem[] {
  const dir = join(root, "tasks")
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  const glob = args.path ? globToRegExp(args.path) : null
  const text = args.match?.toLowerCase()
  // `status` accepts a comma-separated list, so one `foreach` covers several
  // statuses. Every other `tasks` key stays a single value, and the comma list
  // stays a raw string in the AST so `renderSelector` renders it losslessly.
  const statuses = args.status === undefined ? null : splitStatusList(args.status)
  const items: WorkItem[] = []
  for (const entry of entries) {
    if (!entry.endsWith(".md")) continue
    const abs = join(dir, entry)
    let source: string
    try {
      source = readFileSync(abs, "utf8")
    } catch {
      continue
    }
    const meta = readFrontmatter(source)
    const rel = toPosix(relative(root, abs))
    const stem = entry.replace(/\.md$/, "")
    if (statuses !== null && !statuses.includes(meta.status ?? "")) continue
    if (args.scope !== undefined && !(meta.scope ?? "").startsWith(args.scope)) continue
    if (args.scope_exact !== undefined && (meta.scope ?? "") !== args.scope_exact) continue
    if (args.scope_glob !== undefined && !globToRegExp(args.scope_glob).test(meta.scope ?? "")) continue
    if (args.name !== undefined && stem !== args.name) continue
    if (glob !== null && !glob.test(rel)) continue
    if (text !== undefined) {
      const haystack = `${(meta.description ?? "").toLowerCase()} ${stem.toLowerCase()}`
      if (!haystack.includes(text)) continue
    }
    items.push({ id: stem, path: rel, meta })
  }
  items.sort((a, b) => (a.path as string).localeCompare(b.path as string))
  return items
}

/**
 * Collect one work item per distinct non-empty exact frontmatter `scope` value
 * among live `tasks/*.md`, optionally filtered by a comma-separated status list.
 */
function scopeItems(root: string, args: Readonly<Record<string, string>>): WorkItem[] {
  const dir = join(root, "tasks")
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  const statuses = args.status === undefined ? null : splitStatusList(args.status)
  const scopes = new Set<string>()
  for (const entry of entries) {
    if (!entry.endsWith(".md")) continue
    let source: string
    try {
      source = readFileSync(join(dir, entry), "utf8")
    } catch {
      continue
    }
    const meta = readFrontmatter(source)
    if (statuses !== null && !statuses.includes(meta.status ?? "")) continue
    const scope = meta.scope ?? ""
    if (scope.length > 0) scopes.add(scope)
  }
  return [...scopes].sort((a, b) => a.localeCompare(b)).map((scope) => ({ id: scope }))
}

/**
 * List the files git considers part of the project at `root`, or null when
 * `root` is not inside a git work tree. `--cached --others --exclude-standard`
 * includes tracked files and unignored untracked files while excluding
 * anything git ignores, so ignored output trees are never walked.
 */
function gitFilePaths(root: string): string[] | null {
  let out: string
  try {
    out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    })
  } catch {
    return null
  }
  return out
    .split("\0")
    .filter((path) => path.length > 0 && existsSync(join(root, path)))
}

function fileItems(root: string, glob: string): WorkItem[] {
  const matcher = globToRegExp(glob)
  const items: WorkItem[] = []
  const gitPaths = gitFilePaths(root)
  if (gitPaths !== null) {
    for (const rel of gitPaths) {
      if (matcher.test(rel)) items.push({ id: rel, path: rel })
    }
  } else {
    walk(root, (abs) => {
      const rel = toPosix(relative(root, abs))
      if (matcher.test(rel)) items.push({ id: rel, path: rel })
    })
  }
  items.sort((a, b) => (a.path as string).localeCompare(b.path as string))
  return items
}

function gitItems(root: string, ref: string): WorkItem[] {
  let out: string
  try {
    out = execFileSync("git", ["rev-list", `${ref}..HEAD`], { cwd: root, encoding: "utf8" })
  } catch {
    return []
  }
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((sha) => ({ id: sha }))
}

/** Resolve one selector to its ordered work set against `root`. */
export function resolveSelector(selector: Selector, root: string): WorkItem[] {
  switch (selector.kind) {
    case "tasks":
      return taskItems(root, selector.args)
    case "scopes":
      return scopeItems(root, selector.args)
    case "files":
      return fileItems(root, selector.args.glob)
    case "git":
      return gitItems(root, selector.args.ahead_of)
    case "picked":
      // The runtime supplies the picked item from run state; the resolver has
      // no state to read, so an unqualified picked selector yields nothing.
      return []
  }
}
