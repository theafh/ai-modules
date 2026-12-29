/**
 * Macro discovery and lifecycle: the describe report, substring search, the
 * guarded delete/rename, and the hot-swap preflight `validate` runs. Every
 * command and tool surface calls these handlers, so the `/macro` command, the
 * CLI, and the `macro_*` tools answer one text.
 */

import { existsSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { parse, validate } from "./language/parser.js"
import type { MacroAst, MacroNode, StepNode } from "./language/ast.js"
import { preflightHotSwap } from "./hot-swap.js"
import {
  isValidMacroName,
  listMacros,
  originOfPath,
  readMacro,
  resolveMacro,
  setDeclaredMacroName,
  type MacroEntry,
  type MacroOrigin,
  type MacroResult,
  type MacroRoots,
} from "./macros.js"
import { createRegistry, defaultRegistryDir, discoverRepoRuns } from "./registry.js"
import { isActiveRun, readState, runRootOf, type RunState } from "./state.js"

/** One macro's describe report, built from its source and the three stores. */
export interface MacroDescription {
  readonly name: string
  readonly origin: MacroOrigin
  readonly description: string
  readonly params: readonly { readonly name: string; readonly default?: string }[]
  readonly steps: readonly string[]
  readonly shadowing: readonly MacroOrigin[]
}

const STORE_ORDER: readonly MacroOrigin[] = ["repo", "user", "shipped"]

/** Every leading `#` line before the `macro` declaration, joined by single spaces. */
export function leadingDescription(source: string): string {
  const parts: string[] = []
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trimStart()
    if (/^macro(?:\s|$)/.test(trimmed)) break
    if (trimmed.startsWith("#")) {
      parts.push(trimmed.slice(1).trim())
    }
  }
  return parts
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
}

function collectStepNodes(nodes: readonly MacroNode[], out: StepNode[]): void {
  for (const node of nodes) {
    if (node.kind === "step") {
      out.push(node)
      continue
    }
    if ("body" in node) collectStepNodes(node.body, out)
  }
}

function stepLine(node: StepNode): string {
  const args = node.args.length > 0 ? ` ${node.args.join(" ")}` : ""
  return `${node.id} ${node.verb}${args}`
}

/** Describe one macro by name or path. */
export function describeMacro(
  ref: string,
  roots: MacroRoots,
  baseDir: string,
): MacroResult<{ description: MacroDescription }> {
  const found = resolveMacro(ref, roots, baseDir)
  if (!found.ok) return found
  const source = readMacro(found.macro.path)
  let ast: MacroAst
  try {
    ast = parse(source).ast
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  const name = basename(found.macro.path).replace(/\.macro$/, "")
  const origin = found.macro.origin
  const steps: StepNode[] = []
  collectStepNodes(ast.body, steps)
  const shadowing = STORE_ORDER.filter(
    (other) => other !== origin && existsSync(join(roots[other], `${name}.macro`)),
  )
  return {
    ok: true,
    description: {
      name,
      origin,
      description: leadingDescription(source),
      params: ast.params.map((param) => ({
        name: param.name,
        ...(param.default !== undefined ? { default: param.default } : {}),
      })),
      steps: steps.map(stepLine),
      shadowing,
    },
  }
}

/** Render a describe report as text. */
export function formatDescription(description: MacroDescription): string {
  const lines: string[] = [
    `name: ${description.name}`,
    `origin: ${description.origin}`,
    `description: ${description.description}`,
    "params:",
    ...(description.params.length === 0
      ? ["  (none)"]
      : description.params.map(
          (param) =>
            `  ${param.name}${param.default !== undefined ? ` default="${param.default}"` : " (required)"}`,
        )),
    "steps:",
    ...(description.steps.length === 0
      ? ["  (none)"]
      : description.steps.map((step) => `  ${step}`)),
    `shadowing: ${description.shadowing.length === 0 ? "none" : description.shadowing.join(", ")}`,
  ]
  return lines.join("\n")
}

/** Every macro whose name, leading description, or step verb contains `term`. */
export function searchMacros(term: string, roots: MacroRoots): MacroEntry[] {
  const needle = term.toLowerCase()
  const matches: MacroEntry[] = []
  for (const entry of listMacros(roots)) {
    let source: string
    try {
      source = readMacro(entry.path)
    } catch {
      continue
    }
    const verbs: string[] = []
    try {
      const steps: StepNode[] = []
      collectStepNodes(parse(source).ast.body, steps)
      for (const step of steps) verbs.push(step.verb)
    } catch {
      // A broken macro still matches by its name or description.
    }
    const haystack = [entry.name, leadingDescription(source), ...verbs].map((value) =>
      value.toLowerCase(),
    )
    if (haystack.some((value) => value.includes(needle))) matches.push(entry)
  }
  return matches
}

/** Render search results as `<origin> <name>` lines, or a no-match line. */
export function formatSearch(entries: readonly MacroEntry[]): string {
  if (entries.length === 0) return "no matches"
  return entries.map((entry) => `${entry.origin} ${entry.name}`).join("\n")
}

/** Every run state reachable through the registry plus the current run root. */
function reachableRunStates(repo: string): RunState[] {
  const seen = new Set<string>()
  const states: RunState[] = []
  const addDir = (runDir: string) => {
    const absolute = resolve(runDir)
    if (seen.has(absolute)) return
    seen.add(absolute)
    try {
      const state = readState(absolute)
      if (state !== null && Array.isArray(state.instances)) states.push(state)
    } catch {
      // An unreadable or malformed state file never blocks the guard.
    }
  }
  const scanRoot = (root: string) => {
    let names: string[]
    try {
      names = readdirSync(root)
    } catch {
      return
    }
    for (const name of names) {
      const runDir = join(root, name)
      try {
        if (!statSync(runDir).isDirectory()) continue
      } catch {
        continue
      }
      addDir(runDir)
    }
  }
  const scanRepo = (target: string) => {
    scanRoot(runRootOf(target))
    try {
      for (const discovered of discoverRepoRuns(target, 0)) addDir(discovered.runDir)
    } catch {
      // The direct run-root scan above already covered every readable run.
    }
  }
  for (const entry of createRegistry(defaultRegistryDir()).read()) {
    addDir(entry.runDir)
    scanRepo(entry.repo)
  }
  scanRepo(repo)
  return states
}

interface GuardedMacro {
  readonly ok: true
  readonly path: string
  readonly origin: MacroOrigin
}

/** Resolve one ref inside a store root and refuse shipped or active-run macros. */
function guardMacroRef(
  ref: string,
  roots: MacroRoots,
  baseDir: string,
  repo: string,
): MacroResult<GuardedMacro> {
  const found = resolveMacro(ref, roots, baseDir)
  if (!found.ok) return found
  const origin = originOfPath(found.macro.path, roots)
  if (origin === null) {
    return { ok: false, error: `macro file ${found.macro.path} is outside every macro store` }
  }
  if (origin === "shipped") {
    return { ok: false, error: `macro ${found.macro.path} is a shipped macro and is read-only` }
  }
  const target = resolve(found.macro.path)
  const active = reachableRunStates(repo).find(
    (state) =>
      isActiveRun(state) && resolve(state.run.repo, state.run.specPath) === target,
  )
  if (active !== undefined) {
    return {
      ok: false,
      error: `macro ${found.macro.path} is in use by active run ${active.run.id} (${active.run.status})`,
    }
  }
  return { ok: true, path: found.macro.path, origin }
}

/** Delete one non-shipped, inactive macro inside a store root. */
export function deleteMacro(
  ref: string,
  roots: MacroRoots,
  baseDir: string,
  repo: string,
): MacroResult<{ path: string }> {
  const guarded = guardMacroRef(ref, roots, baseDir, repo)
  if (!guarded.ok) return guarded
  try {
    unlinkSync(guarded.path)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  return { ok: true, path: guarded.path }
}

/** Rename one non-shipped, inactive macro inside its own store root. */
export function renameMacro(
  ref: string,
  newName: string,
  roots: MacroRoots,
  baseDir: string,
  repo: string,
): MacroResult<{ from: string; to: string }> {
  if (!isValidMacroName(newName)) {
    return {
      ok: false,
      error: `'${newName}' is not a macro name; use ^[a-z0-9][a-z0-9-]*$`,
    }
  }
  const guarded = guardMacroRef(ref, roots, baseDir, repo)
  if (!guarded.ok) return guarded
  const to = join(dirname(guarded.path), `${newName}.macro`)
  if (existsSync(to)) {
    return { ok: false, error: `macro '${newName}' already exists at ${to}` }
  }
  const source = readMacro(guarded.path)
  try {
    renameSync(guarded.path, to)
    writeFileSync(to, setDeclaredMacroName(source, newName))
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  return { ok: true, from: guarded.path, to }
}

export interface ValidateOutcome {
  readonly ok: boolean
  readonly text: string
}

/** One state's `resolve(repo, specPath)` target, compared to the macro path. */
function targetPathOf(state: RunState): string {
  return resolve(state.run.repo, state.run.specPath)
}

/** Preflight a candidate macro against every active run or one named run. */
export function preflightValidate(
  ref: string,
  options: {
    readonly roots: MacroRoots
    readonly baseDir: string
    readonly repo: string
    readonly run?: string
  },
): ValidateOutcome {
  const found = resolveMacro(ref, options.roots, options.baseDir)
  if (!found.ok) return { ok: false, text: `macro validate: ${found.error}` }
  const source = readMacro(found.macro.path)
  const errors = validate(source)
  if (errors.length > 0) {
    return {
      ok: false,
      text: errors.map((error) => `line ${error.line}: ${error.message}`).join("\n"),
    }
  }
  const states = reachableRunStates(options.repo)
  const targets: RunState[] = []
  if (options.run !== undefined) {
    const exact = states.filter((state) => state.run.id === options.run)
    const matches =
      exact.length > 0
        ? exact
        : states.filter((state) => state.run.id.startsWith(options.run ?? ""))
    const unique = [...new Map(matches.map((state) => [state.run.id, state])).values()]
    if (unique.length === 0) {
      return { ok: false, text: `macro validate: no run matches '${options.run}'` }
    }
    if (unique.length > 1) {
      return {
        ok: false,
        text: `macro validate: '${options.run}' is ambiguous: ${unique
          .map((state) => state.run.id)
          .join(", ")}`,
      }
    }
    targets.push(unique[0])
  } else {
    const target = resolve(found.macro.path)
    for (const state of states) {
      if (!isActiveRun(state)) continue
      if (targetPathOf(state) === target) targets.push(state)
    }
  }
  const lines = new Set<string>()
  for (const state of targets) {
    const result = preflightHotSwap(state, source)
    if (result.ok) continue
    if ("error" in result) {
      return { ok: false, text: `macro validate: ${result.error}` }
    }
    for (const violation of result.violations) {
      lines.add(`frozen step ${violation.id} ${violation.verb}`)
    }
  }
  if (lines.size > 0) return { ok: false, text: [...lines].join("\n") }
  return { ok: true, text: "valid" }
}
