/**
 * The macro parser: a pure function from source text to `{ast, sourceHash}`.
 *
 * The grammar is line-oriented: one statement per line, `#` starts a comment,
 * `foreach` opens a block closed by `end`, and `repeat` opens a block closed by
 * `until <predicate>`. Parsing collects line-numbered errors; `parse` throws
 * them as a `MacroParseError`, and `validate` returns them without throwing.
 */

import { createHash } from "node:crypto"
import {
  COMMAND_SHELLS,
  DEFAULT_BOUND,
  DEFAULT_BUDGET,
  VERBS,
  VERB_SKILL,
  isLoopPolicy,
  isPolicy,
  isPredicate,
  isReturnPredicate,
  isTopPredicate,
  parseDuration,
  type Budget,
  type CommandNode,
  type MacroAst,
  type MacroError,
  type MacroNode,
  type MacroParam,
  type ParsedSpec,
  type Selector,
  type StepNode,
  type Verb,
} from "./ast.js"
import { findPlaceholders } from "./placeholders.js"
import { parseSelector } from "./selector.js"

/** A parse failure carrying every line-numbered error the source produced. */
export class MacroParseError extends Error {
  readonly errors: readonly MacroError[]

  constructor(errors: readonly MacroError[]) {
    super(errors.map((error) => `line ${error.line}: ${error.message}`).join("\n"))
    this.name = "MacroParseError"
    this.errors = errors
  }
}

/** Strip a `#` comment that is not inside a quoted string. */
function stripComment(line: string): string {
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted && ch === "\\") {
      i++
      continue
    }
    if (ch === '"') quoted = !quoted
    else if (ch === "#" && !quoted) return line.slice(0, i)
  }
  return line
}

/** One token plus whether the token opened with a double quote. */
interface Token {
  readonly text: string
  readonly quoted: boolean
}

/** Split a statement into tokens, honouring double quotes and `\"` escapes. */
function tokenize(line: string): Token[] {
  const tokens: Token[] = []
  let current = ""
  let quoted = false
  let started = false
  let tokenQuoted = false
  const push = () => {
    if (!started) return
    tokens.push({ text: current, quoted: tokenQuoted })
    current = ""
    started = false
    tokenQuoted = false
  }
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === "\\" && line[i + 1] === '"') {
        current += '"'
        i++
      } else if (ch === '"') {
        quoted = false
      } else {
        current += ch
      }
      started = true
      continue
    }
    if (ch === '"') {
      if (!started) tokenQuoted = true
      quoted = true
      started = true
    } else if (/\s/.test(ch)) {
      push()
    } else {
      current += ch
      started = true
    }
  }
  push()
  return tokens
}

/** One raw command-statement token, keeping whether it was a quoted span. */
interface CommandToken {
  readonly text: string
  readonly quoted: boolean
  readonly closed: boolean
}

/**
 * Scan a `command` statement keeping each token's quoted span. Unlike
 * `tokenize`, the command parser must know which token was the double-quoted
 * command string, because a quoted option-shaped text such as `"bound=5m"` is
 * the command and never an option.
 */
function scanCommandTokens(line: string): CommandToken[] {
  const tokens: CommandToken[] = []
  let i = 0
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i])) i++
    if (i >= line.length) break
    if (line[i] === '"') {
      i++
      let text = ""
      let closed = false
      while (i < line.length) {
        const ch = line[i]
        if (ch === "\\" && line[i + 1] === '"') {
          text += '"'
          i += 2
          continue
        }
        if (ch === "\\" && line[i + 1] === "\\") {
          text += "\\"
          i += 2
          continue
        }
        if (ch === '"') {
          closed = true
          i++
          break
        }
        text += ch
        i++
      }
      tokens.push({ text, quoted: true, closed })
      continue
    }
    let text = ""
    while (i < line.length && !/\s/.test(line[i])) {
      text += line[i]
      i++
    }
    tokens.push({ text, quoted: false, closed: true })
  }
  return tokens
}

/** Validate a command's `cwd` option value; return an error message or null. */
function validateCommandCwd(value: string): string | null {
  if (value.length === 0) return "command cwd must not be empty"
  if (value.includes("\0")) return "command cwd must not contain a NUL byte"
  if (value.startsWith("/")) return `command cwd '${value}' must be relative`
  let depth = 0
  for (const segment of value.split("/")) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") {
      depth -= 1
      if (depth < 0) return `command cwd '${value}' escapes the execution root`
      continue
    }
    depth += 1
  }
  return null
}

interface ForeachFrame {
  readonly kind: "foreach"
  readonly line: number
  readonly node: {
    kind: "foreach"
    id: string
    selector: Selector
    var: string
    parallel?: number
    body: MacroNode[]
  }
}

interface RepeatFrame {
  readonly kind: "repeat"
  readonly line: number
  readonly node: {
    kind: "repeat"
    id: string
    until: string
    max_rounds: number
    on_unmet: string
    body: MacroNode[]
  }
}

interface DoFrame {
  readonly kind: "do"
  readonly line: number
  readonly node: {
    kind: "do"
    id: string
    selector: Selector
    var: string
    max_rounds?: number
    on_unmet: string
    until: string
    body: MacroNode[]
  }
}

interface WorktreeFrame {
  readonly kind: "worktree"
  readonly line: number
  readonly node: {
    kind: "worktree"
    id: string
    name: string
    retain?: boolean
    body: MacroNode[]
  }
}

type Frame = ForeachFrame | RepeatFrame | DoFrame | WorktreeFrame

interface ParseState {
  readonly errors: MacroError[]
  nextId: number
  name: string | null
  params: MacroParam[]
  budgetSeen: boolean
  budget: Budget
  body: MacroNode[]
  readonly stack: Frame[]
  readonly vars: string[]
  /** Worktree names already declared in this spec, so duplicates are rejected. */
  readonly worktreeNames: string[]
}

/** The legal worktree name shape: lowercase alphanumerics and interior hyphens. */
const WORKTREE_NAME = /^[a-z0-9][a-z0-9-]*$/

function error(state: ParseState, line: number, message: string): void {
  state.errors.push({ line, message })
}

function nextId(state: ParseState): string {
  const id = `s${state.nextId}`
  state.nextId++
  return id
}

function currentBody(state: ParseState): MacroNode[] {
  const frame = state.stack[state.stack.length - 1]
  return frame ? frame.node.body : state.body
}

function parseBudget(state: ParseState, line: number, tokens: string[]): void {
  state.budgetSeen = true
  for (const token of tokens.slice(1)) {
    const eq = token.indexOf("=")
    if (eq <= 0) {
      error(state, line, `budget entry '${token}' is not key=value`)
      continue
    }
    const key = token.slice(0, eq)
    const value = token.slice(eq + 1)
    switch (key) {
      case "iterations":
      case "consecutive_errors":
      case "reminder_minutes": {
        const n = Number(value)
        if (!Number.isInteger(n) || n <= 0) {
          error(state, line, `budget ${key} must be a positive integer`)
        } else {
          state.budget = { ...state.budget, [key]: n }
        }
        break
      }
      case "wallclock": {
        const ms = parseDuration(value)
        if (ms === null || ms <= 0) {
          error(state, line, "budget wallclock must be a positive duration")
        } else {
          state.budget = { ...state.budget, wallclock: ms }
        }
        break
      }
      case "tokens": {
        if (value === "unbounded") {
          state.budget = { ...state.budget, tokens: null }
        } else {
          const n = Number(value)
          if (!Number.isInteger(n) || n <= 0) {
            error(state, line, "budget tokens must be a positive integer or unbounded")
          } else {
            state.budget = { ...state.budget, tokens: n }
          }
        }
        break
      }
      default:
        error(state, line, `unknown budget field '${key}'`)
    }
  }
}

/** Whether a name is declared as a macro parameter or an enclosing foreach var. */
function isDeclared(state: ParseState, name: string): boolean {
  if (state.params.some((param) => param.name === name)) return true
  return state.vars.includes(name)
}

/** Report every undeclared `$name` a string carries at one line. */
function checkPlaceholders(state: ParseState, line: number, text: string): void {
  for (const placeholder of findPlaceholders(text)) {
    if (!isDeclared(state, placeholder.name)) {
      error(
        state,
        line,
        `'$${placeholder.name}' is not a declared parameter or foreach variable`,
      )
    }
  }
}

/** Check every selector argument value for undeclared placeholders. */
function checkSelector(state: ParseState, line: number, selector: Selector): void {
  for (const value of Object.values(selector.args)) checkPlaceholders(state, line, value)
}

const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Parse one `param <name> [default="…"]` line. A parameter must precede the
 * `budget` line and the first body node, and its name must be unique.
 */
function parseParam(state: ParseState, line: number, tokens: string[]): void {
  if (state.budgetSeen || state.body.length > 0 || state.stack.length > 0) {
    error(state, line, "param must precede budget and the first body node")
    return
  }
  const name = tokens[1]
  if (name === undefined) {
    error(state, line, "param names no name")
    return
  }
  if (!PARAM_NAME.test(name)) {
    error(state, line, `param name '${name}' is not a valid identifier`)
    return
  }
  if (state.params.some((param) => param.name === name)) {
    error(state, line, `duplicate param '${name}'`)
    return
  }
  let defaultValue: string | undefined
  for (const token of tokens.slice(2)) {
    if (token.startsWith("default=")) {
      defaultValue = token.slice("default=".length)
    } else {
      error(state, line, `unknown param option '${token}'`)
    }
  }
  state.params.push(
    defaultValue === undefined ? { name } : { name, default: defaultValue },
  )
}

/**
 * Parse the trailing options of a `foreach` header. The only option is
 * `parallel N`, a positive integer width; a width of 1 is the default and is
 * left unset so `render` can omit it and `parse(render(ast))` stays equal.
 */
function parseForeachOptions(
  state: ParseState,
  line: number,
  tokens: string[],
  start: number,
): number | undefined {
  let parallel: number | undefined
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === "parallel") {
      const raw = tokens[i + 1]
      if (raw === undefined) {
        error(state, line, "parallel names no width")
        break
      }
      const width = Number(raw)
      if (!Number.isInteger(width) || width <= 0) {
        error(state, line, `parallel width '${raw}' must be a positive integer`)
      } else if (width !== 1) {
        parallel = width
      }
      i++
      continue
    }
    error(state, line, `unknown foreach option '${token}'`)
  }
  return parallel
}

function parseStep(state: ParseState, line: number, detailed: readonly Token[]): void {
  const tokens = detailed.map((token) => token.text)
  const verb = tokens[1]
  if (verb === undefined || !VERBS.includes(verb as Verb)) {
    error(state, line, `unknown verb '${verb ?? ""}'`)
    return
  }
  const rest = tokens.slice(2)
  const restDetailed = detailed.slice(2)
  const args: string[] = []
  let on_error = "stop"
  let bound = DEFAULT_BOUND
  let skill: string | null = null
  if (verb === "custom" || verb === "prompt") skill = null
  else skill = VERB_SKILL[verb as Exclude<Verb, "custom" | "prompt">]
  let customNamed = verb !== "custom"
  let promptInstructionSeen = false

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]
    const quoted = restDetailed[i]?.quoted ?? false
    const optionLike = verb !== "prompt" || !quoted
    if (optionLike && token === "parallel") {
      error(state, line, "parallel is only legal on a foreach")
      continue
    }
    if (optionLike && token === "on_error") {
      const policy = rest[i + 1]
      if (policy === undefined || !isPolicy(policy)) {
        error(state, line, `unknown on_error policy '${policy ?? ""}'`)
      } else if (/^retry\(\d+\)$/.test(policy)) {
        // A retry cap may name the policy that applies once the cap is spent.
        const fallback = rest[i + 2]
        if (fallback !== undefined && isPolicy(fallback) && !fallback.startsWith("retry(")) {
          on_error = `${policy} ${fallback}`
          i++
        } else {
          on_error = policy
        }
      } else {
        on_error = policy
      }
      i++
      continue
    }
    if (optionLike && token.startsWith("bound=")) {
      const value = token.slice("bound=".length)
      if (parseDuration(value) === null) {
        error(state, line, `invalid bound '${value}'`)
      } else {
        bound = value
      }
      continue
    }
    if (verb === "prompt") {
      if (promptInstructionSeen) {
        error(state, line, "prompt takes one instruction; quote a multi-word instruction in one string")
      } else {
        args.push(token)
        promptInstructionSeen = true
      }
      continue
    }
    if (!customNamed) {
      skill = token
      customNamed = true
      continue
    }
    args.push(token)
  }

  if (verb === "custom" && skill === null) {
    error(state, line, "custom step names no skill")
  }
  if (verb === "prompt" && (!promptInstructionSeen || (args[0] ?? "").trim().length === 0)) {
    error(state, line, 'prompt carries no instruction; write `step prompt "<instruction>"`')
  }

  for (const arg of args) {
    checkPlaceholders(state, line, arg)
  }

  const node: StepNode = {
    kind: "step",
    id: nextId(state),
    verb: verb as Verb,
    skill,
    args,
    on_error,
    bound,
  }
  currentBody(state).push(node)
}

/**
 * Parse one `command [shell=…] [cwd=…] [on_error P] [bound=D] "<command>"` line.
 * The options are the tokens before the single double-quoted command string;
 * the command string must be the last token.
 */
function parseCommand(state: ParseState, line: number, rawLine: string): void {
  const tokens = scanCommandTokens(rawLine)
  const rest = tokens.slice(1)
  if (rest.length === 0) {
    error(state, line, 'command carries no command string; write `command "<command>"`')
    return
  }
  let commandIndex = -1
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].quoted) {
      commandIndex = i
      break
    }
  }
  if (commandIndex >= 0 && commandIndex !== rest.length - 1) {
    error(state, line, "trailing token after command string")
    return
  }
  if (commandIndex < 0) {
    error(state, line, 'command carries no command string; write `command "<command>"`')
    return
  }
  const commandToken = rest[commandIndex]
  if (!commandToken.closed) {
    error(state, line, "unterminated quoted command string")
    return
  }
  const options = rest.slice(0, commandIndex).map((token) => token.text)
  let shell = "sh"
  let cwd: string | undefined
  let on_error = "stop"
  let bound = DEFAULT_BOUND
  for (let i = 0; i < options.length; i++) {
    const token = options[i]
    if (token.startsWith("shell=")) {
      const value = token.slice("shell=".length)
      if (!COMMAND_SHELLS.includes(value as (typeof COMMAND_SHELLS)[number])) {
        error(state, line, `invalid command shell '${value}'; use ${COMMAND_SHELLS.join(", ")}`)
      } else {
        shell = value
      }
      continue
    }
    if (token.startsWith("cwd=")) {
      const value = token.slice("cwd=".length)
      const message = validateCommandCwd(value)
      if (message !== null) error(state, line, message)
      else cwd = value
      continue
    }
    if (token === "on_error") {
      const policy = options[i + 1]
      if (policy === undefined || !isPolicy(policy)) {
        error(state, line, `unknown on_error policy '${policy ?? ""}'`)
      } else if (/^retry\(\d+\)$/.test(policy)) {
        const fallback = options[i + 2]
        if (fallback !== undefined && isPolicy(fallback) && !fallback.startsWith("retry(")) {
          on_error = `${policy} ${fallback}`
          i++
        } else {
          on_error = policy
        }
      } else {
        on_error = policy
      }
      i++
      continue
    }
    if (token.startsWith("bound=")) {
      const value = token.slice("bound=".length)
      if (parseDuration(value) === null) {
        error(state, line, `invalid bound '${value}'`)
      } else {
        bound = value
      }
      continue
    }
    error(state, line, `unknown command option '${token}'`)
  }
  const command = commandToken.text
  if (command.includes("\0")) {
    error(state, line, "command must not contain a NUL byte")
  }
  if (command.trim().length === 0) {
    error(state, line, "command string must not be empty")
  }
  if (cwd !== undefined) checkPlaceholders(state, line, cwd)
  checkPlaceholders(state, line, command)
  const node: CommandNode = {
    kind: "command",
    id: nextId(state),
    shell,
    ...(cwd !== undefined ? { cwd } : {}),
    command,
    on_error,
    bound,
  }
  currentBody(state).push(node)
}

/**
 * Parse the shared `max_rounds=N on_unmet <policy>` options of a loop header.
 * `start` is the first option token; `defaultMaxRounds` is `undefined` for a
 * `do`, whose omitted cap leaves `budget.iterations` as the only ceiling.
 */
function parseLoopOptions(
  state: ParseState,
  line: number,
  tokens: string[],
  start: number,
  defaultMaxRounds: number | undefined,
  label: "repeat" | "do",
): { max_rounds: number | undefined; on_unmet: string } {
  let max_rounds = defaultMaxRounds
  let on_unmet = "stop"
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.startsWith("max_rounds=")) {
      const n = Number(token.slice("max_rounds=".length))
      if (!Number.isInteger(n) || n <= 0) error(state, line, "max_rounds must be a positive integer")
      else max_rounds = n
      continue
    }
    if (token === "on_unmet") {
      const policy = tokens[i + 1]
      if (policy === undefined || !isLoopPolicy(policy)) {
        if (policy !== undefined && isPolicy(policy)) {
          error(state, line, `on_unmet does not support '${policy}'; use stop, skip, escalate, or abandon`)
        } else {
          error(state, line, `unknown on_unmet policy '${policy ?? ""}'`)
        }
      } else if (policy === "abandon" && label === "do") {
        error(state, line, "on_unmet abandon is only legal on a repeat")
      } else {
        on_unmet = policy
      }
      i++
      continue
    }
    error(state, line, `unknown ${label} option '${token}'`)
  }
  return { max_rounds, on_unmet }
}

function hasStep(nodes: readonly MacroNode[]): boolean {
  for (const node of nodes) {
    if (node.kind === "step" || node.kind === "command") return true
    if (
      node.kind === "foreach" ||
      node.kind === "repeat" ||
      node.kind === "do" ||
      node.kind === "worktree"
    ) {
      if (hasStep(node.body)) return true
    }
  }
  return false
}

interface RawParse {
  readonly ast: MacroAst
  readonly errors: readonly MacroError[]
}

function parseSource(source: string): RawParse {
  const state: ParseState = {
    errors: [],
    nextId: 1,
    name: null,
    params: [],
    budgetSeen: false,
    budget: DEFAULT_BUDGET,
    body: [],
    stack: [],
    vars: [],
    worktreeNames: [],
  }

  const lines = source.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const lineNo = index + 1
    const stripped = stripComment(lines[index])
    const detailed = tokenize(stripped)
    if (detailed.length === 0) continue
    const tokens = detailed.map((token) => token.text)
    const keyword = tokens[0]

    switch (keyword) {
      case "macro": {
        if (state.name !== null) {
          error(state, lineNo, "duplicate macro line")
        } else if (tokens[1] === undefined) {
          error(state, lineNo, "macro names no name")
        } else {
          state.name = tokens[1]
        }
        break
      }
      case "budget":
        parseBudget(state, lineNo, tokens)
        break
      case "param":
        parseParam(state, lineNo, tokens)
        break
      case "foreach": {
        const raw = tokens[1]
        const selector = raw === undefined ? null : parseSelector(raw)
        if (selector === null) {
          error(state, lineNo, "foreach carries no valid selector")
          break
        }
        checkSelector(state, lineNo, selector)
        if (selector.kind === "picked") {
          error(state, lineNo, "picked is only legal on a do loop")
        }
        const asIndex = tokens.indexOf("as", 2)
        if (asIndex < 0) {
          error(state, lineNo, "foreach names no variable; write `foreach … as <var>`")
          break
        }
        const varName = tokens[asIndex + 1]
        if (varName === undefined) {
          error(state, lineNo, "foreach names no variable after 'as'")
          break
        }
        if (state.params.some((param) => param.name === varName)) {
          error(state, lineNo, `foreach variable '${varName}' is also a declared param`)
        }
        const parallel = parseForeachOptions(state, lineNo, tokens, asIndex + 2)
        const node: ForeachFrame["node"] = {
          kind: "foreach",
          id: nextId(state),
          selector,
          var: varName,
          ...(parallel !== undefined ? { parallel } : {}),
          body: [],
        }
        currentBody(state).push(node)
        state.stack.push({ kind: "foreach", line: lineNo, node })
        state.vars.push(varName)
        break
      }
      case "repeat": {
        const options = parseLoopOptions(state, lineNo, tokens, 1, 3, "repeat")
        const node: RepeatFrame["node"] = {
          kind: "repeat",
          id: nextId(state),
          until: "",
          max_rounds: options.max_rounds ?? 3,
          on_unmet: options.on_unmet,
          body: [],
        }
        currentBody(state).push(node)
        state.stack.push({ kind: "repeat", line: lineNo, node })
        break
      }
      case "do": {
        const raw = tokens[1]
        const selector = raw === undefined ? null : parseSelector(raw)
        if (selector === null) {
          error(state, lineNo, "do carries no valid selector")
          break
        }
        checkSelector(state, lineNo, selector)
        const asIndex = tokens.indexOf("as", 2)
        const varName =
          asIndex > 0 && tokens[asIndex + 1] !== undefined ? tokens[asIndex + 1] : "task"
        if (state.params.some((param) => param.name === varName)) {
          error(state, lineNo, `do variable '${varName}' is also a declared param`)
        }
        const optionStart = asIndex > 0 ? asIndex + 2 : 2
        const options = parseLoopOptions(state, lineNo, tokens, optionStart, undefined, "do")
        const node: DoFrame["node"] = {
          kind: "do",
          id: nextId(state),
          selector,
          var: varName,
          ...(options.max_rounds !== undefined ? { max_rounds: options.max_rounds } : {}),
          on_unmet: options.on_unmet,
          until: "",
          body: [],
        }
        currentBody(state).push(node)
        state.stack.push({ kind: "do", line: lineNo, node })
        state.vars.push(varName)
        break
      }
      case "worktree": {
        if (state.stack.length > 0) {
          error(state, lineNo, "worktree is only legal at top level")
          break
        }
        const name = tokens[1]
        if (name === undefined) {
          error(state, lineNo, "worktree names no name")
          break
        }
        if (!WORKTREE_NAME.test(name)) {
          error(
            state,
            lineNo,
            `worktree name '${name}' must match ^[a-z0-9][a-z0-9-]*$`,
          )
          break
        }
        if (state.worktreeNames.includes(name)) {
          error(state, lineNo, `duplicate worktree '${name}'`)
          break
        }
        let retain = false
        for (const token of tokens.slice(2)) {
          if (token === "retain") {
            retain = true
          } else {
            error(state, lineNo, `unknown worktree option '${token}'`)
          }
        }
        const node: WorktreeFrame["node"] = {
          kind: "worktree",
          id: nextId(state),
          name,
          ...(retain ? { retain: true } : {}),
          body: [],
        }
        state.worktreeNames.push(name)
        currentBody(state).push(node)
        state.stack.push({ kind: "worktree", line: lineNo, node })
        break
      }
      case "until": {
        const frame = state.stack[state.stack.length - 1]
        if (!frame || (frame.kind !== "repeat" && frame.kind !== "do")) {
          error(state, lineNo, "until with no open repeat or do")
          break
        }
        const predicate = tokens[1]
        if (predicate === undefined || !isPredicate(predicate)) {
          error(state, lineNo, `unknown predicate '${predicate ?? ""}'`)
        } else if (frame.kind === "repeat" && !isReturnPredicate(predicate)) {
          error(
            state,
            lineNo,
            `repeat cannot test top-tested predicate '${predicate}'; use a return-tested predicate or a do loop`,
          )
        } else if (frame.kind === "do" && !isTopPredicate(predicate)) {
          error(
            state,
            lineNo,
            `do cannot test return-tested predicate '${predicate}'; use no_work_left`,
          )
        } else {
          frame.node.until = predicate
        }
        if (frame.kind === "do" && frame.node.body.length === 0) {
          error(state, lineNo, "do body carries no statement")
        }
        state.stack.pop()
        if (frame.kind === "do") state.vars.pop()
        break
      }
      case "end": {
        const frame = state.stack[state.stack.length - 1]
        if (!frame || (frame.kind !== "foreach" && frame.kind !== "worktree")) {
          error(state, lineNo, "end with no open foreach or worktree")
          break
        }
        state.stack.pop()
        if (frame.kind === "foreach") state.vars.pop()
        break
      }
      case "step":
        parseStep(state, lineNo, detailed)
        break
      case "command":
        parseCommand(state, lineNo, stripped)
        break
      case "ask": {
        const text = tokens.slice(1).join(" ")
        if (text.length === 0) {
          error(state, lineNo, "ask carries no question text")
        } else {
          checkPlaceholders(state, lineNo, text)
          currentBody(state).push({ kind: "ask", id: nextId(state), text })
        }
        break
      }
      case "checkpoint":
        currentBody(state).push({ kind: "checkpoint", id: nextId(state) })
        break
      default:
        error(state, lineNo, `unknown statement '${keyword}'`)
    }
  }

  for (const frame of state.stack) {
    error(
      state,
      frame.line,
      frame.kind === "repeat"
        ? "repeat is never closed by until"
        : frame.kind === "do"
          ? "do is never closed by until"
          : frame.kind === "worktree"
            ? "worktree is never closed by end"
            : "foreach is never closed by end",
    )
  }

  if (state.name === null) error(state, 1, "spec has no macro line")
  if (!hasStep(state.body)) error(state, 1, "spec has no step")

  return {
    ast: { name: state.name ?? "", params: state.params, budget: state.budget, body: state.body },
    errors: state.errors,
  }
}

/** Parse source text into the canonical AST and its source hash. */
export function parse(source: string): ParsedSpec {
  const { ast, errors } = parseSource(source)
  if (errors.length > 0) throw new MacroParseError(errors)
  return { ast, sourceHash: createHash("sha256").update(source).digest("hex") }
}

/** Return every line-numbered error the source carries, without throwing. */
export function validate(source: string): readonly MacroError[] {
  return parseSource(source).errors
}
