/**
 * The macro stores: one job-type store for the user, one per repository, and the
 * package's shipped defaults. A reference is either a path or a name, and a name
 * resolves repo, then user, then shipped, so the most specific store wins.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "./language/parser.js"

export interface MacroRoots {
  readonly user: string
  readonly repo: string
  readonly shipped: string
}

export type MacroOrigin = "repo" | "user" | "shipped"

export interface ResolvedMacro {
  readonly path: string
  readonly origin: MacroOrigin
}

export interface MacroEntry {
  readonly origin: MacroOrigin
  readonly name: string
  readonly path: string
}

export type MacroResult<T> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly error: string }

const NAME = /^[a-z0-9][a-z0-9-]*$/

const TIERS: readonly MacroOrigin[] = ["repo", "user", "shipped"]

/** The shipped `specs/` root, resolved from this module, never the process cwd. */
export function shippedMacroRoot(): string {
  return resolve(fileURLToPath(new URL("../specs/", import.meta.url)))
}

/** The default three roots for one repository. */
export function defaultMacroRoots(repo: string): MacroRoots {
  return {
    user: join(homedir(), ".config", "opencode", "macros"),
    repo: join(repo, ".opencode", "macros"),
    shipped: shippedMacroRoot(),
  }
}

export function isValidMacroName(name: string): boolean {
  return NAME.test(name)
}

function rootOf(origin: MacroOrigin, roots: MacroRoots): string {
  return roots[origin]
}

/** Whether a reference names a file path rather than a macro name. */
export function isPathReference(ref: string): boolean {
  return ref.includes("/") || ref.endsWith(".macro")
}

export function originOfPath(path: string, roots: MacroRoots): MacroOrigin | null {
  const absolute = resolve(path)
  for (const origin of TIERS) {
    const root = resolve(rootOf(origin, roots))
    if (absolute === root || absolute.startsWith(`${root}/`)) return origin
  }
  return null
}

/** Resolve a name or path reference to one macro file. */
export function resolveMacro(
  ref: string,
  roots: MacroRoots,
  baseDir: string,
): MacroResult<{ macro: ResolvedMacro }> {
  if (ref.length === 0) return { ok: false, error: "a macro name or path is required" }
  if (isPathReference(ref)) {
    const path = isAbsolute(ref) ? ref : resolve(baseDir, ref)
    if (!existsSync(path)) return { ok: false, error: `no macro file at ${path}` }
    const origin = originOfPath(path, roots)
    return { ok: true, macro: { path, origin: origin ?? "user" } }
  }
  if (!isValidMacroName(ref)) {
    return {
      ok: false,
      error: `'${ref}' is not a macro name; use a path or a name matching ^[a-z0-9][a-z0-9-]*$`,
    }
  }
  for (const origin of TIERS) {
    const path = join(rootOf(origin, roots), `${ref}.macro`)
    if (existsSync(path)) return { ok: true, macro: { path, origin } }
  }
  return {
    ok: false,
    error: `no macro named '${ref}' in the repo, user, or shipped store`,
  }
}

/** List every `*.macro` file in the three stores, ordered repo, user, shipped. */
export function listMacros(roots: MacroRoots): MacroEntry[] {
  const out: MacroEntry[] = []
  for (const origin of TIERS) {
    let files: string[]
    try {
      files = readdirSync(rootOf(origin, roots))
    } catch {
      continue
    }
    for (const file of files.sort()) {
      if (!file.endsWith(".macro")) continue
      out.push({
        origin,
        name: file.slice(0, -".macro".length),
        path: join(rootOf(origin, roots), file),
      })
    }
  }
  return out
}

/** Read one macro file's source. */
export function readMacro(path: string): string {
  return readFileSync(path, "utf8")
}

/** Rewrite the first `macro <name>` line so the declared name matches the file. */
export function setDeclaredMacroName(source: string, name: string): string {
  return source.replace(/^macro[ \t]+.*$/m, `macro ${name}`)
}

export interface CreateMacroInput {
  readonly name: string
  readonly from?: string
  readonly local: boolean
  readonly roots: MacroRoots
  readonly baseDir: string
  /** Whether the server directory lies inside a git repository. */
  readonly repoIsGit: boolean
}

/** Create one macro file from the shipped template or another macro's source. */
export function createMacro(input: CreateMacroInput): MacroResult<{ path: string }> {
  const { name, roots } = input
  if (!isValidMacroName(name)) {
    return {
      ok: false,
      error: `'${name}' is not a macro name; use ^[a-z0-9][a-z0-9-]*$`,
    }
  }
  if (input.local && !input.repoIsGit) {
    return { ok: false, error: "`--local` needs a repository; run it inside a git checkout" }
  }
  const targetDir = input.local ? roots.repo : roots.user
  const path = join(targetDir, `${name}.macro`)
  if (existsSync(path)) {
    return { ok: false, error: `macro '${name}' already exists at ${path}` }
  }

  let source: string
  if (input.from !== undefined) {
    const found = resolveMacro(input.from, roots, input.baseDir)
    if (!found.ok) return { ok: false, error: found.error }
    source = readMacro(found.macro.path)
  } else {
    const template = join(roots.shipped, "single-task-implement-audit.macro")
    if (!existsSync(template)) {
      return { ok: false, error: `shipped template is missing at ${template}` }
    }
    source = readMacro(template)
  }

  try {
    parse(source)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }

  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, setDeclaredMacroName(source, name))
  return { ok: true, path }
}
