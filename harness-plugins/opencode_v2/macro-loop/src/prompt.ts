/**
 * Render a step's child brief: the verb, its skill and arguments, the work item,
 * the absolute mailbox return contract, and the verb-specific instructions the
 * runtime relies on. Every child is a fresh session, so the brief is complete on
 * its own.
 */

import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { ParamValues } from "./language/ast.js"
import { findPlaceholders, substitute } from "./language/placeholders.js"
import { laneBranch, ownLaneKey } from "./lanes.js"
import { pickedStatusFilter, sessionMailboxPath, type PriorAttempt, type RunState, type StepInstance } from "./state.js"

/**
 * Resolve one `$name` against the innermost enclosing foreach frame that binds
 * it, then the macro's parameter values. Returns null for a name neither holds.
 */
function resolveName(
  instance: StepInstance,
  paramValues: ParamValues,
  name: string,
): string | null {
  const frames = instance.foreachs ?? []
  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i]
    // A worktree frame carries no binding; a legacy frame with no `kind` is a
    // pre-`kind` foreach frame, so it still resolves its variable.
    if (frame.kind === "worktree") continue
    if (frame.varName === name && frame.item !== undefined) return frame.item.id
  }
  return paramValues[name] ?? null
}

/**
 * Resolve `$<var>` and `$<param>` in a step's arguments, unescaping `\$` to a
 * literal `$`. An undeclared name is an error rather than a silent fallback.
 */
export function resolveArgs(instance: StepInstance, paramValues: ParamValues = {}): string[] {
  return instance.args.map((arg) => {
    for (const placeholder of findPlaceholders(arg)) {
      if (resolveName(instance, paramValues, placeholder.name) === null) {
        throw new Error(
          `step '${instance.id}' argument '${arg}' names undeclared '$${placeholder.name}'`,
        )
      }
    }
    return substitute(arg, (name) => resolveName(instance, paramValues, name))
  })
}

/** The hash the step record carries, over the verb, skill, and resolved args. */
export function promptHash(instance: StepInstance, paramValues: ParamValues = {}): string {
  const basis = JSON.stringify({
    verb: instance.verb,
    skill: instance.skill,
    args: resolveArgs(instance, paramValues),
    workItem: instance.workItem?.id ?? null,
  })
  return createHash("sha256").update(basis).digest("hex").slice(0, 16)
}

/** The generic rule that a step's own no-questions instruction outranks the question invitation. */
const QUESTION_PRECEDENCE =
  "A step's own instruction forbidding questions, such as an unattended macro argument, takes precedence over the question invitation."

const RETURN_CONTRACT = (path: string, sessionID: string) => `Return contract:
As your last act, call the macro_return tool with this JSON object and then stop:
{"status": "ok" | "failed", "summary": "<one line>", "findings": "<the gaps a later step must fix, when this step produces them>", "artifacts": ["<path>", ...], "tokens": <number>, "selected": "<task path>" | null}
Include "findings" when your result is a list of gaps or defects another step must work: put the list there verbatim, and keep "summary" to its one line.
Include "question" as a field of that same object when you need an operator decision, keeping the other fields.
${QUESTION_PRECEDENCE}
Set "selected" when the dispatch picks a task, and omit it otherwise.
The tool fills in the run identifiers itself, so send only the fields above.
If the macro_return tool is unavailable, use the file contract instead:
As your last act, write the file ${path} with this JSON object and then stop:
{"step": "<step id>", "session": "${sessionID}", "status": "ok" | "failed",
 "summary": "<one line>", "findings": "<the gaps a later step must fix, when this step produces them>", "artifacts": ["<path>", ...], "tokens": <number>}
Include "question" as a field of that same object when you need an operator decision, keeping the other fields:
{"step": "<step id>", "session": "${sessionID}", "status": "ok", "summary": "<one line>", "question": {"text": "...", "options": ["..."], "default": "...", "context": "..."}}
A return whose "session" is not your own session id is ignored.`

/**
 * The summary token a repeat predicate reads from this step's return, or null
 * when this step is not the one the predicate reads.
 */
function predicateSummaryHint(
  instance: StepInstance,
  state: RunState,
  roundEndIndex: number,
): string | null {
  const repeat = instance.repeat
  if (!repeat) return null
  if (repeat.until === "audit_stamped" && instance.verb === "audit") {
    return 'Repeat rule: the predicate reads this audit\'s one-line summary, so a passing summary must begin with "audited".'
  }
  if (repeat.until === "findings_zero" && instance.verb === "audit") {
    return 'Repeat rule: the predicate reads this audit\'s one-line summary, so a passing summary must begin with "no findings" (or "findings: 0").'
  }
  if ((repeat.until === "review_clean" || repeat.until === "no_bugs") && instance.verb === "review") {
    return 'Repeat rule: the predicate reads this review\'s one-line summary, so a passing summary must begin with "clean".'
  }
  if (repeat.until.startsWith("status_is(")) {
    // The predicate reads the round's last step return, so only that step is
    // told to carry the token; every other step keeps its own verb rule.
    const decider = state.instances[roundEndIndex]
    if (decider?.id !== instance.id) return null
    const wanted = repeat.until.slice("status_is(".length, -1)
    return `Repeat rule: the predicate reads this round\'s last step summary, so a passing summary must be exactly "${wanted}".`
  }
  return null
}

/** Every task path a `do` loop has already selected in this run. */
function handledItems(state: RunState): string[] {
  const keys = new Set<string>()
  for (const loop of Object.values(state.doLoops ?? {})) {
    for (const key of loop.handled) keys.add(key)
  }
  return [...keys]
}

/** One repeat's absolute round bounds, read from the instance or a frame. */
function roundBoundsOf(
  instance: StepInstance,
  key: string,
): { start: number; end: number } | null {
  if (instance.repeat?.key === key) {
    return { start: instance.roundStartIndex, end: instance.roundEndIndex }
  }
  const frame = (instance.enclosing ?? []).find((candidate) => candidate.repeat.key === key)
  return frame ? { start: frame.roundStartIndex, end: frame.roundEndIndex } : null
}

/** The verb a repeat predicate reads, or null when it reads the round's last step. */
function decidingVerb(until: string): string | null {
  if (until === "audit_stamped" || until === "findings_zero") return "audit"
  if (until === "review_clean" || until === "no_bugs") return "review"
  return null
}

/** The prior round's deciding return, as the brief's carried-findings block renders it. */
interface PriorRound {
  readonly round: number
  readonly verb: string
  readonly summary: string
  readonly findings?: string
}

/**
 * The deciding step of the round before this instance's, when one exists. A
 * repeat's next round must work the verdict that ended the prior round, so this
 * reads the step the predicate reads: the audit for `audit_stamped`, the review
 * for `review_clean`, and the round's last step for a `status_is(...)` token.
 */
function priorRoundOf(state: RunState, instance: StepInstance): PriorRound | null {
  const repeat = instance.repeat
  if (!repeat || repeat.round <= 1) return null
  const bounds = roundBoundsOf(instance, repeat.key)
  if (!bounds || bounds.start <= 0) return null
  const priorLast = state.instances[bounds.start - 1]
  if (!priorLast) return null
  const priorBounds = roundBoundsOf(priorLast, repeat.key)
  if (!priorBounds) return null
  const verb = decidingVerb(repeat.until)
  const decider =
    verb === null
      ? priorLast
      : (state.instances
          .slice(priorBounds.start, priorBounds.end + 1)
          .find((candidate) => candidate.verb === verb && candidate.repeat?.key === repeat.key) ??
        priorLast)
  const record = state.steps[decider.id]
  if (!record || record.returnStatus !== "ok" || typeof record.summary !== "string") return null
  const prior: PriorRound = {
    round: repeat.round - 1,
    verb: decider.verb,
    summary: record.summary,
    ...(record.findings !== undefined ? { findings: record.findings } : {}),
  }
  return prior
}

/**
 * The archived path of a recorded task path whose live file is gone but whose
 * archived copy exists under `tasks/archive/`, or null when the live file still
 * exists or the task exists in neither location.
 */
function archivedTaskPath(repo: string, recordedPath: string | undefined): string | null {
  if (recordedPath === undefined) return null
  if (!/^tasks\/[^/]+\.md$/.test(recordedPath)) return null
  if (existsSync(join(repo, recordedPath))) return null
  const archived = `tasks/archive/${recordedPath.slice("tasks/".length)}`
  return existsSync(join(repo, archived)) ? archived : null
}

/** The task path a work item records, whether it sits on `path` or a path-valued `id`. */
function recordedTaskPathOf(item: { id: string; path?: string }): string | undefined {
  if (item.path !== undefined) return item.path
  return /^tasks\/[^/]+\.md$/.test(item.id) ? item.id : undefined
}

/** Render the brief for one step instance. */
export function renderPrompt(input: {
  instance: StepInstance
  state: RunState
  runDir: string
  /** The worktree this child runs in: the run repo or the instance's lane. */
  repo: string
  childSessionID: string
  /** The active attempt whose fallback mailbox path the brief names. */
  attempt?: number
  answer?: string
  compacted?: boolean
  /** The figures a bound-killed prior attempt left, for the retry it names. */
  priorAttempt?: PriorAttempt
}): string {
  const { instance, state, runDir, repo, childSessionID, attempt } = input
  const path = sessionMailboxPath(runDir, instance.id, childSessionID, attempt)
  const item = instance.workItem
  const recordedTaskPath = item ? recordedTaskPathOf(item) : undefined
  const movedTaskPath = archivedTaskPath(repo, recordedTaskPath)
  const replaceMovedPath = (value: string): string =>
    movedTaskPath !== null && recordedTaskPath !== undefined
      ? value.split(recordedTaskPath).join(movedTaskPath)
      : value
  const args = resolveArgs(instance, state.run.paramValues ?? {}).map(replaceMovedPath)
  const lane = ownLaneKey(instance)
  const lines: string[] = []

  lines.push(`You are one step of a macro run. Step id: ${instance.id}.`)
  lines.push(`Verb: ${instance.verb}${instance.skill ? ` (skill: ${instance.skill})` : ""}`)
  if (instance.verb === "prompt") {
    lines.push(`Instruction: ${args.join(" ")}`)
  } else if (args.length > 0) {
    lines.push(`Arguments: ${args.join(" ")}`)
  }
  if (item) {
    const displayId =
      movedTaskPath !== null && item.id === recordedTaskPath ? movedTaskPath : item.id
    const displayPath = movedTaskPath ?? item.path
    lines.push(
      `Work item: ${displayId}${displayPath ? ` (${displayPath})` : ""}${
        item.meta?.description ? ` — ${item.meta.description}` : ""
      }`,
    )
  }
  lines.push(`Repository: ${repo}`)
  lines.push(`Run directory: ${runDir}`)
  if (lane !== null) {
    lines.push(`Lane branch: ${laneBranch(state.run.id, lane)}`)
  }

  if (!input.compacted) {
    if (instance.verb === "select") {
      lines.push(
        "Selection rule: rank the iteration's work item. The selector already decided eligibility, so select the yielded item whatever its status, including implemented and audited; the yielded item then proceeds through the loop's following steps, in the order the macro declares. When the item carries an operator decision that is still unresolved, return status \"failed\" with summary \"needs_operator_decision\" instead of selecting it.",
      )
    }
    if (instance.verb === "pick") {
      lines.push(
        "Pick rule: choose exactly one task to run next from the live backlog. Rank eligible tasks with task_select's criteria: impact, implementation complexity, implementation friction, ordering dependencies, and viable bug-fix priority. Choose only a task that can be implemented without an operator decision.",
      )
      if (instance.workItem) {
        lines.push(
          "The work item above is the task this iteration is processing; choose a different task for the next iteration and never select that task again.",
        )
      }
      const handled = handledItems(state)
      if (handled.length > 0) {
        lines.push(`Already handled by this run, never select these: ${handled.join(", ")}`)
      }
      const accepted = pickedStatusFilter(state, instance)
      if (accepted !== null) {
        lines.push(
          `Accepted statuses: the picked loop accepts only a task whose frontmatter status is one of ${accepted.join(", ")}; a task outside that list fails this step.`,
        )
      }
      lines.push(
        'Mailbox field: write the chosen task\'s repo-relative path, ending in .md, into "selected" in the return object, or null when no eligible task remains.',
      )
    }
    if (instance.verb === "commit") {
      if (lane !== null) {
        lines.push(
          "Commit rule: this is a lane worktree; stage only the paths this lane changed, then commit. Do not stage or commit another lane's files. When the working tree is clean, return status \"ok\" with summary \"nothing to commit\" instead of failing.",
        )
      } else {
        lines.push(
          'Commit rule: when the working tree is clean, return status "ok" with summary "nothing to commit" instead of failing.',
        )
      }
    }
    if (instance.verb === "push") {
      if (lane !== null) {
        lines.push(
          `Push rule: run \`git push -u origin ${laneBranch(state.run.id, lane)}\` directly; a worktree created by path has no upstream, so name the branch explicitly. No skill is involved.`,
        )
      } else {
        lines.push("Push rule: run `git push` directly; no skill is involved.")
      }
    }
    lines.push(
      `Bound rule: never sleep, poll, or wait for a clock time inside a step. If a command or condition is blocked, write the return with \`status: "failed"\` and a question naming the blocker, or return \`status: "ok"\` with the partial result and what remains. ${QUESTION_PRECEDENCE}`,
    )
    lines.push(`Budget: ${JSON.stringify(state.budget)}`)
    const summaryHint = predicateSummaryHint(instance, state, instance.roundEndIndex)
    if (summaryHint !== null) {
      lines.push(summaryHint)
    }
    // The generic line names only the "audited" and "clean" tokens, so it goes
    // to the deciding audit or review step of those predicates alone. A
    // `findings_zero` audit keeps its own "no findings" repeat rule and a
    // `status_is(...)` repeat emits no generic line at all.
    if (instance.repeat !== null && instance.repeat.until !== "findings_zero") {
      const deciding = decidingVerb(instance.repeat.until)
      if (deciding !== null && deciding === instance.verb) {
        lines.push(
          'Summary token: the repeat predicate reads a one-line summary; a passing audit summary begins with "audited" and a passing review summary begins with "clean".',
        )
      }
    }
  } else {
    lines.push("This is a compacted brief after a context-limit rejection; carry out the step and return.")
  }

  const priorRound = priorRoundOf(state, instance)
  if (priorRound !== null) {
    lines.push(
      `Prior round: round ${priorRound.round} of this repeat ended with the ${priorRound.verb} returning "${priorRound.summary}".`,
    )
    if (priorRound.findings !== undefined) {
      lines.push(`Carried findings from that return:\n${priorRound.findings}`)
    }
  }

  if (input.answer !== undefined) {
    lines.push(`Operator answer to your earlier question: ${input.answer}`)
    lines.push("The operator answer settles that question; do not ask it again.")
  }

  const prior = input.priorAttempt
  if (prior !== undefined) {
    const figures =
      prior.tokenSource === "unreadable"
        ? "an unreadable token count"
        : `${prior.tokens} tokens`
    lines.push(
      `Prior attempt: attempt ${prior.forAttempt - 1} of verb "${prior.verb}" was killed at its bound after ${(prior.durationMs / 60_000).toFixed(1)} minutes with ${figures}. Its checkpoint is ${prior.checkpointPath}. Read that checkpoint and the worktree first, then continue from what it established; do not repeat work it already completed.`,
    )
  }

  lines.push(RETURN_CONTRACT(path, childSessionID))
  return lines.join("\n")
}
