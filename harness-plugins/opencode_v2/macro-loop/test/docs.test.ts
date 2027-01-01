import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * The repository wiki travels with the checkout, not with the published
 * package, so a package test outside the repository skips these assertions
 * instead of failing on a path it cannot read.
 */
const WIKI = join(import.meta.dir, "..", "..", "..", "..", "wiki")
const CONCEPTS = join(WIKI, "concepts")
const present = existsSync(CONCEPTS)

function page(name: string): string {
  return readFileSync(join(CONCEPTS, name), "utf8").replace(/\s+/g, " ")
}

const suite = present ? describe : describe.skip

suite("the wiki states the answered-parked resume path and the parked recipe", () => {
  test("the run-ownership resume passage carries the two-step recipe and drops the no-recipe claim", () => {
    const text = page("macro-loop-run-ownership.md")
    expect(text).toContain("An `awaiting_operator` run is the fourth accepted state")
    expect(text).toContain("`macro answer` for its open question, then `macro resume` to adopt the run")
    expect(text).toContain(
      "stalled parked entry with a readable open question prints the answer-then-resume",
    )
    expect(text).toContain(
      "when no open question is readable, the hint drops the `macro answer` clause and keeps the `macro resume` step alone",
    )
    expect(text).not.toContain("prints its label with no recipe, because neither command advances it")
    expect(text).toContain("A stopped or failed run with no parked record keeps its cursor-preserving semantics")
    expect(text).toContain("a stopped run whose record is still parked resumes into `awaiting_operator` for the answer")
    expect(text).toContain("`paused`, `stopped`, or `failed`")
    expect(text).not.toContain("The paused and stopped paths keep their control-file transition and their cursor-preserving semantics")
  })

  test("the registry hint passage names the parked entry's answer-then-resume hint", () => {
    const text = page("macro-loop-run-registry.md")
    expect(text).toContain(
      "A stalled `awaiting_operator` entry with a readable open question carries the answer-then-resume recipe instead",
    )
    expect(text).toContain(
      "When no open question is readable, the hint drops the `macro answer` clause and keeps the `macro resume` step alone",
    )
    expect(text).toContain("the answered-parked adoption supersedes that rejection")
    expect(text).not.toContain(
      "A parked `awaiting_operator` entry and every non-stalled entry carry no hint",
    )
  })

  test("the bounds stop passage states every accepted resume path", () => {
    const text = page("macro-loop-bounds-and-retry-budget.md")
    expect(text).toContain("resumes a stopped run whose record is still parked into `awaiting_operator` for the answer")
    expect(text).toContain("adopts an `awaiting_operator` run whose parked step carries a fresh answer")
    expect(text).toContain("and adopts a `running` run left behind by a restart")
    expect(text).not.toContain("accepts a paused or stopped run and continues it from its cursor ([`service.ts`]")
  })

  test("the wiki log carries one entry naming every edited page", () => {
    const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
    expect(log).toContain("Resume adopts an answered parked run")
    expect(log).toContain("concepts/macro-loop-run-ownership.md")
    expect(log).toContain("concepts/macro-loop-run-registry.md")
    expect(log).toContain("concepts/macro-loop-bounds-and-retry-budget.md")
  })

  test("every edited page bumps its updated field", () => {
    for (const name of [
      "macro-loop-run-ownership.md",
      "macro-loop-run-registry.md",
      "macro-loop-bounds-and-retry-budget.md",
    ]) {
      const updated = page(name).match(/updated: (\d{4}-\d{2}-\d{2})/)?.[1] ?? ""
      expect(updated).not.toBe("")
      expect(Date.parse(updated)).toBeGreaterThanOrEqual(Date.parse("2026-12-11"))
    }
  })
})

suite("the README and wiki state the completion-fold resolver and failed-run resume", () => {
  test("the README completion-fold passage covers the completion-fold resolver and per-lane failure isolation", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    expect(readme).toContain("dispatches the same conflict resolver a settle-time fold does")
    expect(readme).toContain("state.laneFolds[key].resolver")
    expect(readme).toContain("never sets a `lane_fold_failed` stop reason")
    expect(readme).toContain("retained failed lane keys")
    expect(readme).toContain("deletes terminal entries and each such lane's `state.retainedWorktrees[key]` entry")
    expect(readme).toContain("clears a settle-time `fold_failed` retention that has no terminal lane fold")
    expect(readme).toContain("A `fold_failed` retention clears on resume")
  })

  test("the README and wiki resume passages list failed beside paused and stopped", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    expect(readme).toMatch(/resume` accepts a paused run, a stopped one, or a failed one/)
    const bounds = page("macro-loop-bounds-and-retry-budget.md")
    expect(bounds).toContain("`resume` accepts a paused run, a stopped one, and a failed one")
    const ownership = page("macro-loop-run-ownership.md")
    expect(ownership).toContain("`paused`, `stopped`, or `failed`")
    const isolation = page("macro-loop-lane-isolation.md")
    expect(isolation).toContain("`state.laneFolds[key].resolver`")
    expect(isolation).toContain("resume` accepts a `failed` run")
    expect(isolation).toContain("clears a settle-time `fold_failed` retention that has no terminal lane fold")
  })
})

describe("the published descriptions name the direct shell command step", () => {
  test("the package description and the harness README row both name the command step", () => {
    const pkg = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"),
    ) as { description: string }
    expect(pkg.description).toContain("a direct shell `command` step")
    expect(pkg.description).not.toContain("one fresh agent session per step, state on disk")
    const harnessReadme = readFileSync(join(import.meta.dir, "..", "..", "README.md"), "utf8")
    const row = (
      harnessReadme
        .split("\n")
        .find((line) => line.includes("| [`macro-loop`](macro-loop/README.md)")) ?? ""
    ).replace(/\s+/g, " ")
    expect(row).toContain("a direct shell `command` step")
    expect(row).not.toContain("one fresh agent session per step, state on disk")
  })
})

describe("the README documents command steps", () => {
  test("the Command steps section states syntax, validation, quoting, output, exit mapping, bound/stop semantics, and log events", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    const start = readme.indexOf("## Command steps")
    expect(start).toBeGreaterThanOrEqual(0)
    const end = readme.indexOf("## Failure policies", start)
    expect(end).toBeGreaterThan(start)
    const section = readme.slice(start, end)
    expect(section).toContain('command [shell=<sh|bash|zsh>]')
    expect(section).toContain("command cwd unavailable")
    expect(section).toContain("command cwd outside root")
    expect(section).toContain("command shell unavailable")
    expect(section).toContain("command spawn failed")
    expect(section).toContain("has already consumed the attempt and one budget dispatch")
    expect(section).toContain("echo \\\"$task\\\"")
    expect(section).toContain("COMMAND_OUTPUT_LIMIT_BYTES")
    expect(section).toContain("incrementally while the command runs")
    expect(section).toContain("stays at or below `COMMAND_OUTPUT_LIMIT_BYTES`")
    expect(section).toContain("preserves any existing output file")
    expect(section).toContain("reports the retained bytes read back")
    expect(section).toContain("true when the read-back file size is at or above")
    expect(section).toContain("false when smaller")
    expect(section).toContain("command exited 0")
    expect(section).toContain("command killed by <signal>")
    expect(section).toContain("command timed out")
    expect(section).toContain("command_start")
    expect(section).toContain("command_result")
    expect(section).toContain("command_interrupted")
    expect(section).toContain("command_failed")
    expect(section).toContain("bound_overrun")
    const text = readme
    expect(text).toContain("`command` text, and a `command`'s `cwd`")
    expect(text).toContain("`command/` (per-step markers and captured stdout/stderr files)")
    expect(text).toContain("a command's shell, cwd, and command text")
  })

  test("the Command steps section states the owned-marker stranded command kill rule", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    const start = readme.indexOf("## Command steps")
    expect(start).toBeGreaterThanOrEqual(0)
    const end = readme.indexOf("## Failure policies", start)
    expect(end).toBeGreaterThan(start)
    const section = readme.slice(start, end)
    expect(section).toContain("stranded `dispatched` command record")
    expect(section).toContain(
      "matches this process kills the recorded process group after verifying the live child identity",
    )
    expect(section).toContain("whether or not an in-memory handle exists")
    expect(section).toContain("fails through `on_error`")
    expect(section).toContain("as `command interrupted` when the group was killed or already gone")
    expect(section).toContain(
      "as `command kill failed` with a `command_kill_failed` log event when the kill failed",
    )
  })
})

describe("the README documents prompt steps", () => {
  test("the Prompt steps section states syntax, quoting, placeholders, behavior, and the dedicated-verb preference", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    const start = readme.indexOf("## Prompt steps")
    expect(start).toBeGreaterThanOrEqual(0)
    const end = readme.indexOf("## Parameters", start)
    expect(end).toBeGreaterThan(start)
    const promptSection = readme.slice(start, end)
    expect(promptSection).toContain('step prompt "<instruction>"')
    expect(promptSection).toContain("one double-quoted string")
    expect(promptSection).toContain("unquoted multi-word instruction")
    expect(promptSection).toContain("$name")
    expect(promptSection).toContain("on_error")
    expect(promptSection).toContain("bound=")
    expect(promptSection).toContain("return contract")
    expect(promptSection).toContain("lane worktree")
    expect(promptSection).toContain("dedicated verb")
  })
})

describe("the shipped pause contract names the running-only acceptance and refusal", () => {
  const PLUGIN = join(import.meta.dir, "..")
  const toolSource = readFileSync(join(PLUGIN, "src", "tool.ts"), "utf8").replace(/\s+/g, " ")
  const readmeRaw = readFileSync(join(PLUGIN, "README.md"), "utf8")
  const pauseRow = (readmeRaw.split("\n").find((line) => line.startsWith("| `macro_pause` |")) ?? "").replace(
    /\s+/g,
    " ",
  )

  test("the macro_pause tool description accepts running and refuses every other status", () => {
    const match = /name: "macro_pause", description: "([^"]+)"/.exec(toolSource)
    expect(match).not.toBeNull()
    const description = match?.[1] ?? ""
    expect(description).toContain("`running`")
    expect(description).toContain("refuse any other status")
    expect(description).toContain("writing no control")
    expect(description).not.toContain("Write the pause control")
  })

  test("the README macro_pause row accepts running and refuses every other status", () => {
    expect(pauseRow).toContain("`running`")
    expect(pauseRow).toContain("refuse every other status")
    expect(pauseRow).toContain("writing no control")
    expect(pauseRow).not.toContain("Write the pause control")
  })
})

describe("the README states the display position", () => {
  test("the macro_status row, the pool passage, the Parallel blocks paragraph, and the registry overview name the loop-aware label", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    expect(readme).toContain(
      "its position as `step N/M` for a linear run or `iteration K · step N/M` inside a `do` iteration or `repeat` round (where `N/M` is the position within that iteration or round's instance range)",
    )
    expect(readme).toContain(
      "a printed position then steps into a live `do` iteration and labels it `iteration K · step N/M` over that iteration's instance range, or names the `repeat` round, while `positionOf` keeps driving scheduling",
    )
    expect(readme).toContain(
      "the label names the innermost enclosing loop as `iteration K · step N/M` (the `do` iteration or `repeat` round, with `N/M` the position within that loop's instance range) while a linear run keeps `step N/M` and `positionOf` keeps driving scheduling",
    )
    expect(readme).toContain(
      "`step N/M` for a linear run or `iteration K · step N/M` inside a `do` iteration or `repeat` round (with `N/M` the position within that loop's instance range)",
    )
  })
})

suite("the wiki records the display position", () => {
  test("the registry page names the loop-aware label, loopRange, and the legacy fallback", () => {
    const text = page("macro-loop-run-registry.md")
    expect(text).toContain("## The published position is display-only")
    expect(text).toContain("`displayStepOf` walks from that index into the lowest-index non-terminal instance")
    expect(text).toContain("`currentStep.loopIteration`")
    expect(text).toContain("`iteration K · step N/M` when a loop iteration is present")
    expect(text).toContain("when a legacy entry carries `loopIteration` without `loopRange`")
  })

  test("the log carries one entry naming the display-position page", () => {
    const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
    expect(log).toContain("A live do iteration is the published position")
    expect(log).toContain("Macro-loop progress semantics report honest counts and loop-aware position")
    expect(log).toContain("concepts/macro-loop-run-registry.md")
  })
})

describe("the docs state the derived terminal liveness and the runDir prune", () => {
  test("the README Run registry passage states a stopped run is terminal and a gone runDir is pruned", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    expect(readme).toContain(
      "A `stopped` run reads `terminal` at read time even when a legacy entry still carries `active: true`",
    )
    expect(readme).toContain(
      "an entry whose `runDir` is gone is pruned on the next pass whatever its `active` flag",
    )
    expect(readme).toContain("**seven-day**")
  })

  suite("the wiki", () => {
    test("the registry page states a stopped entry is terminal and that a gone runDir is pruned", () => {
      const text = page("macro-loop-run-registry.md")
      expect(text).toContain(
        "a `stopped` run even when a legacy entry still carries `active: true`, read `terminal`",
      )
      expect(text).toContain(
        "removes any entry whose `runDir` no longer exists, whatever its `active` flag",
      )
      expect(text).not.toContain("A run whose `active` is false is `terminal`")
    })

    test("the index names the derived terminal label and the runDir prune beside the seven-day prune", () => {
      const index = readFileSync(join(WIKI, "index.md"), "utf8").replace(/\s+/g, " ")
      expect(index).toContain("a `stopped` entry reads `terminal`")
      expect(index).toContain(
        "the prune of any entry whose `runDir` is gone whatever its `active` flag",
      )
    })

    test("the page's updated field is current and the log names it", () => {
      const text = page("macro-loop-run-registry.md")
      const updated = text.match(/updated: (\d{4}-\d{2}-\d{2})/)?.[1] ?? ""
      expect(Date.parse(updated)).toBeGreaterThanOrEqual(Date.parse("2026-12-12"))
      const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
      expect(log).toContain("The registry prunes unreachable entries and reads a stopped run as terminal")
      expect(log).toContain("concepts/macro-loop-run-registry.md")
    })
  })
})

describe("the operator-stop adoption wording", () => {
  const PLUGIN = join(import.meta.dir, "..")
  const files = [
    join(PLUGIN, "README.md"),
    join(WIKI, "concepts", "macro-loop-hot-swap.md"),
    join(WIKI, "concepts", "macro-loop-run-ownership.md"),
    join(PLUGIN, "src", "abandoned.ts"),
    join(PLUGIN, "src", "index.ts"),
    join(PLUGIN, "src", "state.ts"),
    join(PLUGIN, "src", "tick.ts"),
  ]
  function collapsed(path: string): string {
    return readFileSync(path, "utf8").replace(/\s+/g, " ")
  }
  function occurrences(text: string, phrase: string): number {
    let count = 0
    let from = 0
    for (;;) {
      const at = text.indexOf(phrase, from)
      if (at < 0) return count
      count += 1
      from = at + phrase.length
    }
  }

  test("the superseded universal stop-abandons wording is gone and the canonical statement stands once", () => {
    const superseded = [
      "A stop abandons and interrupts every dispatched child",
      "A stop, a policy stop, a bound overrun, and a lost return each record the child's session",
      "A stop or a bound overrun records the session in the run's",
      "A stop or bound overrun archives the session it abandoned.",
      "because a stop already abandoned every dispatched child",
      "tick already abandons every dispatched child",
      "Every dispatched child is in flight, so every one is abandoned and",
      "where every dispatched child is already abandoned",
      "a stop or bound overrun records the child as abandoned",
    ]
    for (const phrase of superseded) {
      for (const path of files) {
        expect({ phrase, path, count: occurrences(collapsed(path), phrase) }).toEqual({
          phrase,
          path,
          count: 0,
        })
      }
    }
    const canonical = "A stop adopts a dispatched child's already-written valid return"
    expect(occurrences(collapsed(files[0]), canonical)).toBe(1)
    expect(files.reduce((sum, path) => sum + occurrences(collapsed(path), canonical), 0)).toBe(1)
    const policy = "Abandon and interrupt every dispatched child"
    expect(occurrences(collapsed(join(PLUGIN, "src", "tick.ts")), policy)).toBe(1)
    expect(files.reduce((sum, path) => sum + occurrences(collapsed(path), policy), 0)).toBe(1)
  })

  test("both edited wiki pages bumped updated and the log records one update naming both", () => {
    const hotSwap = collapsed(join(WIKI, "concepts", "macro-loop-hot-swap.md"))
    const ownership = collapsed(join(WIKI, "concepts", "macro-loop-run-ownership.md"))
    const hotSwapUpdated = hotSwap.match(/updated: (\d{4}-\d{2}-\d{2})/)?.[1] ?? ""
    const ownershipUpdated = ownership.match(/updated: (\d{4}-\d{2}-\d{2})/)?.[1] ?? ""
    expect(Date.parse(hotSwapUpdated)).toBeGreaterThan(Date.parse("2026-12-09"))
    expect(Date.parse(ownershipUpdated)).toBeGreaterThan(Date.parse("2026-12-14"))
    const log = collapsed(join(WIKI, "log.md"))
    const entry = /## \[[^\]]+\] update \| A stop adopts a written return and abandons only the rest (.*?)## \[/s.exec(
      `${log} ## [`,
    )
    expect(entry).not.toBeNull()
    expect(entry?.[1]).toContain("concepts/macro-loop-hot-swap.md")
    expect(entry?.[1]).toContain("concepts/macro-loop-run-ownership.md")
  })
})

suite("the docs state the question-return policy, answered-brief wording, and every-retry answer delivery", () => {
  const PRECEDENCE =
    "A step's own instruction forbidding questions, such as an unattended macro argument, takes precedence over the question invitation."
  const EVERY_RETRY = "the answer reaches every retry of the answered attempt until it settles"
  const BRIEF_SETTLES = "the answered brief states that the answer settles the question and forbids re-asking it"
  const SUPERSEDED_ONE_DISPATCH = "so the answered step re-dispatches with the answer in its brief"

  function readme(): string {
    return readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
  }

  function slice(text: string, startMarker: string, endMarker: string): string {
    const start = text.indexOf(startMarker)
    expect(start).toBeGreaterThanOrEqual(0)
    const end = text.indexOf(endMarker, start + startMarker.length)
    expect(end).toBeGreaterThan(start)
    return text.slice(start, end)
  }

  test("README Failure policies states the question-return policy interaction", () => {
    const body = slice(readme(), "## Failure policies", "## Run directory")
    expect(body).toContain("question-bearing return")
    expect(body).toContain("base `skip` step")
    expect(body).toContain("without retrying and without running the summary classifier")
    expect(body).toContain("`stop` and `escalate`")
    expect(body).toContain("park the run for a human answer")
  })

  test("README Return contract states the unattended precedence and answered-brief wording", () => {
    const body = slice(readme(), "#### Return contract", "## Prompt steps")
    expect(body).toContain(PRECEDENCE)
    expect(body).toContain("no phrase detection over the free-text `Arguments:` line")
    expect(body).toContain("answer settles the question and forbids re-asking it")
  })

  test("README Commands and Restart passages state the every-retry answer and brief wording with no one-dispatch-only statement", () => {
    const text = readme()
    const commands = slice(text, "`resume` accepts a paused run", "### Tools")
    const restart = slice(text, "A parked `awaiting_operator` run splits the recovery", "## Run registry")
    for (const passage of [commands, restart]) {
      expect(passage).toContain(EVERY_RETRY)
      expect(passage).toContain(BRIEF_SETTLES)
      expect(passage).not.toContain(SUPERSEDED_ONE_DISPATCH)
    }
  })

  test("the wiki Failure postures states the question-return policy interaction", () => {
    const bounds = page("macro-loop-bounds-and-retry-budget.md")
    const start = bounds.indexOf("## Failure postures")
    const end = bounds.indexOf("## Choosing a bound", start)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const body = bounds.slice(start, end)
    expect(body).toContain("question-bearing return")
    expect(body).toContain("base `skip` step")
    expect(body).toContain("without retrying and without running the summary classifier")
    expect(body).toContain("`stop` and `escalate`")
    expect(body).toContain("park the run for a human answer")
  })

  test("the wiki Resume is the adoption verb passage states the every-retry answer and brief wording", () => {
    const ownership = page("macro-loop-run-ownership.md")
    const start = ownership.indexOf("## Resume is the adoption verb")
    expect(start).toBeGreaterThanOrEqual(0)
    const next = ownership.indexOf("## ", start + 1)
    const body = next > start ? ownership.slice(start, next) : ownership.slice(start)
    expect(body).toContain(EVERY_RETRY)
    expect(body).toContain("answer settles the question and forbids re-asking it")
  })

  test("both wiki pages bump updated, the index entries name the change, and the log records it", () => {
    for (const name of ["macro-loop-bounds-and-retry-budget.md", "macro-loop-run-ownership.md"]) {
      const updated = page(name).match(/updated: (\d{4}-\d{2}-\d{2})/)?.[1] ?? ""
      expect(updated).not.toBe("")
      expect(Date.parse(updated)).toBeGreaterThanOrEqual(Date.parse("2026-12-24"))
    }
    const index = readFileSync(join(WIKI, "index.md"), "utf8").replace(/\s+/g, " ")
    expect(index).toContain("question-bearing return follows the step's base `on_error` policy")
    expect(index).toContain("how an answered step's brief settles the question and reaches every retry until it settles")
    const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
    expect(log).toContain("Question returns follow on_error and answered briefs settle the question")
    expect(log).toContain("concepts/macro-loop-bounds-and-retry-budget.md")
    expect(log).toContain("concepts/macro-loop-run-ownership.md")
    expect(log).toContain("index.md")
  })
})

suite("the docs describe top-level worktree blocks beside lanes", () => {
  test("both concept pages name the top-level worktree block and the worktree block as a skip/abandon lane boundary", () => {
    const lanes = page("macro-loop-lane-isolation.md")
    expect(lanes).toContain("top-level `worktree` block")
    expect(lanes).toContain("skip/abandon lane boundary")
    expect(lanes).toContain("<runDir>/worktrees/<sanitized name>")
    expect(lanes).toContain("macro-worktree/<runId>/<sanitized name>")
    expect(lanes).toContain("worktree_retained")

    const bounds = page("macro-loop-bounds-and-retry-budget.md")
    const start = bounds.indexOf("Two boundaries qualify the ladder.")
    expect(start).toBeGreaterThanOrEqual(0)
    const end = bounds.indexOf("`stop` halts the run", start)
    expect(end).toBeGreaterThan(start)
    const boundary = bounds.slice(start, end)
    expect(boundary).toContain("top-level `worktree` block")
    expect(boundary).toContain("skip/abandon lane boundary")
  })

  test("the index entry and the log entry name the top-level worktree block", () => {
    const index = readFileSync(join(WIKI, "index.md"), "utf8").replace(/\s+/g, " ")
    expect(index).toContain("top-level `worktree` block")
    const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
    expect(log).toContain("Top-level worktree blocks in macro-loop")
    expect(log).toContain("concepts/macro-loop-lane-isolation.md")
    expect(log).toContain("concepts/macro-loop-bounds-and-retry-budget.md")
    expect(log).toContain("index.md")
  })

  test("the README Run directory, Parallel blocks, and Failure policies passages describe the block and its boundary", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    const failureStart = readme.indexOf("## Failure policies")
    const runStart = readme.indexOf("## Run directory")
    expect(failureStart).toBeGreaterThanOrEqual(0)
    expect(runStart).toBeGreaterThan(failureStart)
    const failure = readme.slice(failureStart, runStart)
    expect(failure).toContain("top-level `worktree` block")
    expect(failure).toContain("skip/abandon lane boundary")

    const parallelStart = readme.indexOf("### Parallel blocks")
    const pickedStart = readme.indexOf("### Picked loops")
    expect(parallelStart).toBeGreaterThanOrEqual(0)
    expect(pickedStart).toBeGreaterThan(parallelStart)
    expect(readme.slice(parallelStart, pickedStart)).toContain("top-level `worktree <name> [retain]` block")

    const run = readme.slice(runStart)
    expect(run).toContain("top-level `worktree <name>` block")
    expect(run).toContain("worktree_retained")
    expect(run).toContain("retainedWorktrees")
  })

  test("both concept pages bump their updated field to the change date", () => {
    for (const name of ["macro-loop-lane-isolation.md", "macro-loop-bounds-and-retry-budget.md"]) {
      const updated = page(name).match(/updated: (\d{4}-\d{2}-\d{2})/)?.[1] ?? ""
      expect(updated).not.toBe("")
      expect(Date.parse(updated)).toBeGreaterThanOrEqual(Date.parse("2026-12-20"))
    }
  })
})

suite("the docs state the step-scoped requeue recovery for a stuck dispatched step", () => {
  test("the registry page states the stale dispatched-step trigger and requeue recipe in place of the no-hint claim", () => {
    const text = page("macro-loop-run-registry.md")
    expect(text).toContain("`dispatchedAt !== null`")
    expect(text).toContain("`elapsedMs > boundMs`")
    expect(text).toContain("`macro requeue <run> <step>`")
    expect(text).toContain("`dispatchedSteps`")
    expect(text).toContain("a fresh dispatch still within its bound carries no hint")
    expect(text).not.toContain("Every non-stalled entry carries no hint")
    expect(text).toContain("`macro_requeue`")
  })

  test("the ownership page states the live-run hint in place of its stalled-only recipe", () => {
    const text = page("macro-loop-run-ownership.md")
    expect(text).toContain("A live run with a stuck dispatched step is the case `macro resume` cannot reach")
    expect(text).toContain("`macro requeue <run> <step>`")
    expect(text).toContain("naming that record's own id")
    expect(text).toContain("`macro_requeue`")
  })

  test("the index ownership summary names the step-scoped requeue hint", () => {
    const index = readFileSync(join(WIKI, "index.md"), "utf8").replace(/\s+/g, " ")
    expect(index).toContain("step-scoped `macro requeue` hint naming the stuck record's own step id")
  })

  test("the log records the update naming both edited pages and the index", () => {
    const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
    expect(log).toContain("Step-scoped requeue recovers a stuck dispatched step")
    expect(log).toContain("concepts/macro-loop-run-registry.md")
    expect(log).toContain("concepts/macro-loop-run-ownership.md")
    expect(log).toContain("index.md")
  })

  test("the README recovery recipes name requeue and its effect on other children, plus the detail and flyout fields", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    expect(readme).toContain("`macro requeue <run> <step> --repo <repo>`")
    expect(readme).toContain("Every other dispatched child keeps running untouched")
    expect(readme).toContain("interrupts every in-flight child, so the step-scoped requeue is the narrower recovery")
    expect(readme).toContain("each dispatched step's id, verb, elapsed time, bound, dispatch instant, and child session")
    expect(readme).toContain("(`macro_resume` / `macro_answer` / `macro_requeue`)")
    expect(readme).toContain("| `macro_requeue` |")
  })
})

suite("the docs state the nested-tree and post-return token accounting", () => {
  test("the README token-accounting paragraph names descendant usage, post-return usage, and once-per-session counting", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    const start = readme.indexOf("Token totals are measured, not guessed")
    expect(start).toBeGreaterThanOrEqual(0)
    const end = readme.indexOf("A run keeps a monotonic `spentTokens` total", start)
    expect(end).toBeGreaterThan(start)
    const paragraph = readme.slice(start, end)
    expect(paragraph).toContain("descendant subagent session")
    expect(paragraph).toContain("usage accrued after the return is first read")
    expect(paragraph).toContain("counts each session once")
    expect(paragraph).not.toContain("reads each child session's cumulative usage")
  })

  test("the Session usage passage in sst-opencode.md names the nested-tree sum and post-return delta", () => {
    const text = readFileSync(join(WIKI, "entities", "sst-opencode.md"), "utf8").replace(/\s+/g, " ")
    const start = text.indexOf("### Session usage")
    expect(start).toBeGreaterThanOrEqual(0)
    const end = text.indexOf("### Session step timing", start)
    expect(end).toBeGreaterThan(start)
    const section = text.slice(start, end)
    expect(section).toContain("sums the dispatched session and its descendant sessions")
    expect(section).toContain("session.list({ parentID })")
    expect(section).toContain("post-return delta")
    expect(section).toContain("counting each session once")
    expect(section).not.toContain("This is the per-session read a token budget needs;")
  })
})

suite("the README, wiki, and code state the running-shell hold", () => {
  test("the README liveness passage names the running shell read and the bound as last resort", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    expect(readme).not.toContain("the tree cannot see it. The idle hook is the only reporter of a shell")
    expect(readme).toContain('a `type: "shell"` session message')
    expect(readme).toContain('an assistant `type: "tool"` part named `shell` whose `state.status` is `running`')
    expect(readme).toContain("backgrounded shell tool part")
    expect(readme).toContain("`state.metadata.status` is `running`")
    expect(readme).toContain('a `type: "synthetic"` background-result message')
    expect(readme).toContain('`metadata` carries `source: "shell"`')
    expect(readme).toContain("a terminal `state` (`completed`)")
    expect(readme).not.toContain(
      "until a `type: \"shell\"` message with that `shellID` and a terminal top-level `status` (`exited`, `timeout`, or `killed`) appears anywhere in the history",
    )
    expect(readme).toMatch(/running shell job holds the step/i)
    expect(readme).toMatch(/step bound stays the last-resort kill/i)
    expect(readme).toMatch(/shell part in the session history that predates this process/i)
  })

  test("the wiki lost-return passage names the running shell read and the bound as last resort", () => {
    const text = page("macro-loop-bounds-and-retry-budget.md")
    expect(text).not.toContain("Background work is the one fact the session record does not carry")
    expect(text).not.toContain("cannot see a shell whose idle event it missed")
    expect(text).toContain("ctx.session.context")
    expect(text).not.toContain("in both shapes the `SessionMessageInfo` union carries")
    expect(text).toContain("backgrounded shell tool part")
    expect(text).toContain("`state.metadata.shellID`")
    expect(text).toContain('a `type: "synthetic"` background-result message')
    expect(text).toContain('`metadata` carries `source: "shell"`')
    expect(text).toContain("a terminal `state` (the host emits `completed`)")
    expect(text).not.toContain(
      "which reads as completed once a `type: \"shell\"` message with that `shellID` and a terminal top-level `status` (`exited`, `timeout`, or `killed`) appears anywhere in the history",
    )
    expect(text).toMatch(/running shell job holds the step/i)
    expect(text).toMatch(/step bound remains the last-resort kill/i)
    expect(text).toMatch(/shell-part read ignores a shell part that predates this process/i)
  })

  test("the superseded liveness code comments are rewritten in place", () => {
    const source = ["index.ts", "background.ts", "tick.ts"]
      .map((name) => readFileSync(join(import.meta.dir, "..", "src", name), "utf8"))
      .join("\n")
    expect(source).not.toContain("The idle hook is the only place a child's background work is visible")
    expect(source).not.toContain("The idle hook is the only reporter of a child's background work")
    expect(source).not.toContain("because the runtime cannot see a shell whose idle event it missed")
    expect(source).toContain('a `type: "synthetic"` background-result message')
    expect(source).not.toContain(
      "treated as completed once the history carries a `type: \"shell\"` message with the same `shellID`",
    )
  })

  test("the wiki log records the synthetic shell completion update", () => {
    const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
    expect(log).toContain("Macro-loop recognizes the synthetic shell completion in liveness")
    expect(log).toContain("concepts/macro-loop-bounds-and-retry-budget.md")
  })
})

suite("the docs state the bounded step diagnosis and log filters", () => {
  test("the README usage lines, tool table, and stats passage name macro_steps, the logs filters, and the honest failure counts", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    expect(readme).toContain("/macro steps <run> [<step>] [--repo DIR]")
    expect(readme).toContain("macro steps <run> [<step>] [--repo DIR]")
    expect(readme).toContain("/macro logs <run> [--repo DIR] [--tail N] [--step STEP] [--event EVENT]")
    expect(readme).toContain("macro logs <run> [--repo DIR] [--tail N] [--step STEP] [--event EVENT]")
    expect(readme).toContain("| `macro_steps` |")
    expect(readme).toContain("| `macro_logs` | `{ run, tail?, step?, event?, repo? }` |")
    expect(readme).toContain("`failed` count for each verb's failed `return`, `return_missing`, `command_failed`, and `command_kill_failed` entry")
  })

  test("the registry wiki page names the step-diagnosis surface, status payload, log filters, and stats failure counting", () => {
    const text = page("macro-loop-run-registry.md")
    expect(text).toContain("`macro_steps <run> [<step>]`")
    expect(text).toContain("`macro_logs` accepts `--step` and `--event` flags")
    expect(text).toContain("`macro_stats` counts one failed entry per verb")
    expect(text).toContain("no prompt text reaches the store")
    const updated = text.match(/updated: (\d{4}-\d{2}-\d{2})/)?.[1] ?? ""
    expect(Date.parse(updated)).toBeGreaterThanOrEqual(Date.parse("2026-12-28"))
    const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
    expect(log).toContain("Macro-loop exposes bounded step diagnosis and log filters")
    expect(log).toContain("concepts/macro-loop-run-registry.md")
  })
})

suite("the docs state the widened step-scoped and mid-run control verbs", () => {
  test("the README names the widened requeue statuses, step-targeted stop, validated answer, and immutable budget top-up", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    expect(readme).toContain("accepts a record whose status is `dispatched`, `failed`, `abandoned`, or `parked`")
    expect(readme).toContain("A requeued parked record removes its question and answer files, clears its `answered` flag, leaves sibling parked records parked")
    expect(readme).toContain("`stop <run> <step>` narrows the stop to one dispatched record")
    expect(readme).toContain("refused with a `stop_ignored` log event naming the step and its status")
    expect(readme).toContain("only an answer matching one of them is accepted, and any other answer is refused with an actionable error naming the stored options")
    expect(readme).toContain("The stored `default` stays a suggestion only and is never applied by `answer`")
    expect(readme).toContain("`params` and `agent` are immutable and any top-up carrying either key, or any field outside `Budget`, is refused with an actionable error naming the field")
    expect(readme).toContain("| `macro_budget` |")
    expect(readme).toContain("/macro budget <run>")
  })

  test("the registry and ownership pages record the widened control and the log names the update", () => {
    const registry = page("macro-loop-run-registry.md")
    expect(registry).toContain("Run control covers step-scoped and mid-run actions")
    expect(registry).toContain("refusing an unknown or non-dispatched step with `stop_ignored`")
    expect(registry).toContain("`state.run.paramValues` and `state.run.childAgent` stay unchanged")
    expect(registry).toContain("`macro_budget`")
    const ownership = page("macro-loop-run-ownership.md")
    expect(ownership).toContain("`requeue` widened beyond a stuck dispatched record")
    expect(ownership).toContain("A step-targeted `stop` narrows the stop to one dispatched record and keeps the run `running`")
    expect(ownership).toContain("`answer` validates an explicit answer against the stored question's `options`")
    const index = readFileSync(join(WIKI, "index.md"), "utf8").replace(/\s+/g, " ")
    expect(index).toContain("Requeue also retries failed, abandoned, and parked steps")
    const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
    expect(log).toContain("Macro-loop run control widens to step-scoped and mid-run actions")
    expect(log).toContain("concepts/macro-loop-run-registry.md")
    expect(log).toContain("concepts/macro-loop-run-ownership.md")
    expect(log).toContain("index.md")
  })
})
