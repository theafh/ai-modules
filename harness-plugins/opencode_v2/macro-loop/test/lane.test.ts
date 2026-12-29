import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import { writeControl } from "../src/control.js"
import { writeAnswer } from "../src/inbox.js"
import { findReturnTarget } from "../src/index.js"
import type { MacroNode, StepNode } from "../src/language/ast.js"
import { parse } from "../src/language/parser.js"
import type { MacroRoots } from "../src/macros.js"
import { macroTools } from "../src/tool.js"
import {
  completeResolvedFold,
  laneBranch,
  laneWorktreePath,
  ownLaneKey,
  worktreeNameOf,
} from "../src/lanes.js"
import { startRun } from "../src/run.js"
import {
  mailboxPath,
  readLog,
  readState,
  statePath,
  type RunState,
} from "../src/state.js"
import { entryOf, formatRegistryDetail } from "../src/registry.js"
import { formatSnapshot, snapshotOf } from "../src/snapshot.js"
import { tick } from "../src/tick.js"
import {
  FakeChild,
  FakeClock,
  makeDeps,
  makeService,
  tempRepo,
  writeSpec,
  type FakeReply,
  type ReplyContext,
} from "./fake.js"

function task(name: string): string {
  return `---\nstatus: open\ndescription: ${name}\n---\n\n# ${name}\n`
}

function tree(names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [`${name}.md`, task(name)]))
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
}

async function boot(source: string, repo = tempRepo(), specName = "run.macro") {
  const clock = new FakeClock()
  const child = new FakeChild()
  const deps = makeDeps(clock, child)
  const specPath = writeSpec(repo, source, specName)
  const started = await startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
  })
  return { repo, clock, child, deps, specPath, ...started }
}

function withhold(child: FakeChild): void {
  child.reply = () => null
}

function dispatchOf(child: FakeChild, stepId: string) {
  return child.dispatches.find((dispatch) => dispatch.stepId === stepId)
}

function settle(
  runDir: string,
  child: FakeChild,
  stepId: string,
  summary = "ok",
  status: "ok" | "failed" = "ok",
): void {
  const dispatch = dispatchOf(child, stepId)
  if (!dispatch) throw new Error(`no dispatch for ${stepId}`)
  writeJsonAtomic(mailboxPath(runDir, stepId), {
    step: stepId,
    session: dispatch.sessionID,
    status,
    summary,
    artifacts: [],
  })
}

async function drive(runDir: string, deps: ReturnType<typeof makeDeps>, limit = 200): Promise<RunState> {
  for (let i = 0; i < limit; i++) {
    const state = readState(runDir) as RunState
    if (state.run.status === "done" || state.run.status === "stopped" || state.run.status === "failed") {
      return state
    }
    if (state.run.status === "awaiting_operator" || state.run.status === "paused") return state
    await tick(runDir, deps)
  }
  return readState(runDir) as RunState
}

/** Commit a file in a child's working directory, the way a real implementer does. */
function commitFile(directory: string, name: string, content = "x\n"): void {
  writeFileSync(join(directory, name), content)
  git(directory, "add", name)
  git(directory, "commit", "-qm", `add ${name}`)
}

/** The repo-relative file a task item names. */
function itemFile(stepText: string): string | null {
  const withPath = /Work item: \S+ \(([^)]+)\)/.exec(stepText)
  if (withPath) return withPath[1]
  const match = /Work item: (\S+)/.exec(stepText)
  return match ? match[1] : null
}

function logEvents(runDir: string): Array<Record<string, unknown>> {
  return readLog(runDir, 0).map((line) => JSON.parse(line) as Record<string, unknown>)
}

describe("lane worktrees and folding", () => {
  test("two lanes implement and commit in their own trees, fold in lane order, and clean up", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
  step commit $task
end
`,
      repo,
    )
    // The implement child commits its own file inside its lane worktree.
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        const file = itemFile(context.text)
        if (file) commitFile(context.directory, file.replace(/^tasks\//, ""), `work ${file}\n`)
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")

    // Each child ran in its own lane worktree under the run directory.
    const implementT1 = dispatchOf(child, "s2@t1")
    const implementT2 = dispatchOf(child, "s2@t2")
    const pathT1 = laneWorktreePath(runDir, "s1/t1")
    const pathT2 = laneWorktreePath(runDir, "s1/t2")
    expect(implementT1?.directory).toBe(pathT1)
    expect(implementT2?.directory).toBe(pathT2)
    expect(implementT1?.text).toContain(`Repository: ${pathT1}`)
    expect(implementT2?.text).toContain(`Repository: ${pathT2}`)

    // Both commits reached the run repo, in lane order, each holding one file.
    const files = git(repo, "log", "--reverse", "--format=%s", "HEAD").split("\n")
    const added = files.filter((subject) => subject.startsWith("add "))
    expect(added).toEqual(["add a.md", "add b.md"])
    expect(git(repo, "show", "--name-only", "--format=", "HEAD~1").trim()).toBe("a.md")
    expect(git(repo, "show", "--name-only", "--format=", "HEAD").trim()).toBe("b.md")

    // Each completed lane's worktree and branch are gone.
    expect(existsSync(pathT1)).toBe(false)
    expect(existsSync(pathT2)).toBe(false)
    expect(git(repo, "branch", "--list", `macro-lane/${runId}/s1-t1`)).toBe("")
  })

  test("a finish after a folded commit folds nothing and logs no fold event", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task
  step finish $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "a.md", "work\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const folds = logEvents(runDir).filter((entry) => entry.event === "fold")
    expect(folds).toHaveLength(1)
    expect(folds[0].step).toBe("s3@t1")
    // Both commits applied exactly once.
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n").filter((s) => s === "add a.md")).toHaveLength(1)
  })

  test("two dependent commits in one lane fold in one pick oldest-first", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step review $task
  step commit $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        commitFile(context.directory, "shared.txt", "first\n")
        git(context.directory, "commit", "--amend", "-qm", "first edit")
      }
      if (verb === "review") {
        writeFileSync(join(context.directory, "shared.txt"), "second\n")
        git(context.directory, "add", "shared.txt")
        git(context.directory, "commit", "-qm", "second edit")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s4@t1"].foldStatus).toBe("folded")
    const subjects = git(repo, "log", "--reverse", "--format=%s", "HEAD").split("\n")
    expect(subjects.filter((s) => s === "first edit" || s === "second edit")).toEqual([
      "first edit",
      "second edit",
    ])
    expect(readFileSync(join(repo, "shared.txt"), "utf8")).toBe("second\n")
    const folds = logEvents(runDir).filter((entry) => entry.event === "fold")
    expect(folds).toHaveLength(1)
    expect(folds[0].step).toBe("s4@t1")
    expect(folds[0].commits).toBe(2)
    expect(folds[0].target).toBe(state.run.repo)
  })

  test("one lane with two commits folds after each and applies both exactly once", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task
  step review $task
  step commit $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "one.txt", "1\n")
      if (verb === "review") commitFile(context.directory, "two.txt", "2\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const subjects = git(repo, "log", "--format=%s", "HEAD").split("\n")
    expect(subjects.filter((s) => s === "add one.txt")).toHaveLength(1)
    expect(subjects.filter((s) => s === "add two.txt")).toHaveLength(1)
    const folds = logEvents(runDir).filter((entry) => entry.event === "fold")
    expect(folds.map((entry) => entry.step)).toEqual(["s3@t1", "s5@t1"])
    // The second fold picked only the commit created after the first fold.
    expect(folds[1].commits).toBe(1)
  })
})

describe("lane paths and branches", () => {
  test("worktree paths derive from sanitized lane keys, and sibling blocks stay distinct", async () => {
    const repo = tempRepo()
    for (const name of ["a", "b"]) {
      mkdirSync(join(repo, "one"), { recursive: true })
      mkdirSync(join(repo, "two"), { recursive: true })
      writeFileSync(join(repo, "one", `${name}.md`), task(name))
      writeFileSync(join(repo, "two", `${name}.md`), task(name))
    }
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach files(glob=one/*.md) as f parallel 2
  step implement $f
end
foreach files(glob=two/*.md) as f parallel 2
  step implement $f
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    const lanes = state.instances.map((instance) => ownLaneKey(instance)).filter((key) => key !== null)
    expect(new Set(lanes).size).toBe(lanes.length)
    // Both blocks yield `t1`, but their node ids keep the keys distinct.
    expect(lanes).toContain("s1/t1")
    expect(lanes).toContain("s3/t1")
    for (const key of lanes) {
      expect(laneWorktreePath(runDir, key as string)).toBe(
        join(runDir, "lanes", (key as string).replace(/[^A-Za-z0-9._-]/g, "-")),
      )
    }
    // Each dispatch ran on its own `macro-lane/<runId>/<key>` branch.
    for (const key of lanes) {
      const branch = git(laneWorktreePath(runDir, key as string), "rev-parse", "--abbrev-ref", "HEAD")
      expect(branch).toBe(laneBranch(state.run.id, key as string))
    }
  })

  test("the lane push brief names the branch with an upstream while a non-lane brief says plain git push", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step push $task
end
step push
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const lanePush = dispatchOf(child, "s2@t1")
    expect(lanePush?.text).toContain("git push -u origin macro-lane/")
    settle(runDir, child, "s2@t1")
    await tick(runDir, deps)
    const plain = dispatchOf(child, "s3")
    expect(plain?.text).toContain("Push rule: run `git push` directly")
  })
})

describe("startRun git probe and seed", () => {
  test("startRun records isGit and a clean repository records no seed commit", async () => {
    const repo = tempRepo()
    const specDir = mkdtempSync(join(tmpdir(), "macro-loop-spec-"))
    const specPath = writeSpec(specDir, `macro one\nstep implement tasks/a.md\n`)
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const { runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const state = readState(runDir) as RunState
    expect(state.run.isGit).toBe(true)
    const events = logEvents(runDir)
    expect(events.some((entry) => entry.event === "seed")).toBe(false)
    expect(events.some((entry) => entry.event === "seed_skipped")).toBe(false)
  })

  test("a dirty run repository seeds tracked and untracked changes after the gitignore is written", async () => {
    const repo = tempRepo()
    writeFileSync(join(repo, "tracked.txt"), "base\n")
    git(repo, "add", "tracked.txt")
    git(repo, "commit", "-qm", "tracked")
    writeFileSync(join(repo, "tracked.txt"), "changed\n")
    writeFileSync(join(repo, "untracked.txt"), "new\n")
    const { runDir } = await boot(`macro one\nstep implement tasks/a.md\n`, repo)
    const subjects = git(repo, "log", "--format=%s", "HEAD").split("\n")
    expect(subjects[0]).toBe("macro-loop: seed uncommitted work")
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(git(repo, "ls-files", "tracked.txt")).toBe("tracked.txt")
    expect(git(repo, "ls-files", "untracked.txt")).toBe("untracked.txt")
    // The run root itself never enters the commit.
    expect(git(repo, "ls-files", ".macro-loop")).toBe("")
    const events = logEvents(runDir)
    expect(events.some((entry) => entry.event === "seed")).toBe(true)
  })

  test("a repository with no configured git identity skips the seed and logs seed_skipped", async () => {
    const repo = tempRepo()
    // Blank the repo-local identity, which overrides any global one, so the
    // seed check reads no usable identity.
    git(repo, "config", "user.email", "")
    git(repo, "config", "user.name", "")
    writeFileSync(join(repo, "untracked.txt"), "new\n")
    const { runDir } = await boot(`macro one\nstep implement tasks/a.md\n`, repo)
    const events = logEvents(runDir)
    expect(events.some((entry) => entry.event === "seed_skipped")).toBe(true)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
  })

  test("a seed commit that a failing pre-commit hook rejects restores the index unchanged", async () => {
    const repo = tempRepo()
    writeFileSync(join(repo, "staged.txt"), "staged\n")
    git(repo, "add", "staged.txt")
    // Staged, then modified again: the index holds one version while the work
    // tree holds another, so a rewritten index is visible either way.
    writeFileSync(join(repo, "staged.txt"), "staged and modified\n")
    writeFileSync(join(repo, "untracked.txt"), "untracked\n")
    // A failing pre-commit hook makes `git commit` exit non-zero after the seed
    // has staged every change, which is the path that must restore the index.
    const hook = join(repo, ".git", "hooks", "pre-commit")
    writeFileSync(hook, "#!/bin/sh\nexit 1\n")
    execFileSync("chmod", ["755", hook])
    const indexPath = join(repo, ".git", "index")
    const indexBefore = readFileSync(indexPath)
    const stagedBefore = git(repo, "diff", "--cached", "--name-only")
    const headBefore = git(repo, "rev-parse", "HEAD")
    const { runDir } = await boot(`macro one\nstep implement tasks/a.md\n`, repo)
    expect(readFileSync(indexPath).equals(indexBefore)).toBe(true)
    expect(git(repo, "diff", "--cached", "--name-only")).toBe(stagedBefore)
    expect(git(repo, "rev-parse", "HEAD")).toBe(headBefore)
    expect(existsSync(`${indexPath}.macro-loop-seed`)).toBe(false)
    expect(logEvents(runDir).some((entry) => entry.event === "seed_skipped")).toBe(true)
  })
})

/** A plain temp directory with task files and no git. */
function plainRepo(tasks: Record<string, string> = {}): string {
  const repo = mkdtempSync(join(tmpdir(), "macro-loop-plain-"))
  mkdirSync(join(repo, "tasks"), { recursive: true })
  for (const [name, body] of Object.entries(tasks)) {
    writeFileSync(join(repo, "tasks", name), body)
  }
  return repo
}

function bareRemote(): string {
  const dir = mkdtempSync(join(tmpdir(), "macro-loop-remote-"))
  git(dir, "init", "--bare", "-q")
  return dir
}

describe("clamping outside git and for legacy frames", () => {
  test("a non-git repository clamps parallel 3 to one child, with no worktree, branch, or push", async () => {
    const repo = plainRepo(tree(["a", "b", "c"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 3
  step implement $task
  step push $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)
    const state = readState(runDir) as RunState
    expect(state.run.isGit).toBe(false)
    expect(existsSync(join(runDir, "lanes"))).toBe(false)
    expect(child.dispatches[0].directory).toBe(repo)
  })

  test("a git repository keeps its declared parallel width", async () => {
    const repo = tempRepo(tree(["a", "b", "c"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 3
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(3)
  })

  test("a resumed state whose frames predate kind and id runs clamped with no lane worktree", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    const raw = JSON.parse(readFileSync(statePath(runDir), "utf8")) as Record<string, unknown>
    const run = raw.run as Record<string, unknown>
    delete run.isGit
    raw.instances = (raw.instances as Array<Record<string, unknown>>).map((instance) => {
      const foreachs = (instance.foreachs as Array<Record<string, unknown>> | undefined)?.map((frame) => ({
        varName: frame.varName,
        item: frame.item,
      }))
      return { ...instance, ...(foreachs !== undefined ? { foreachs } : {}) }
    })
    writeJsonAtomic(statePath(runDir), raw)
    withhold(child)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.isGit).toBe(true)
    expect(state.run.lanesDisabled).toBe(true)
    expect(child.dispatches).toHaveLength(1)
    expect(existsSync(join(runDir, "lanes"))).toBe(false)
  })

  test("a resumed state with no isGit in a git repo still creates lane worktrees", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    const raw = JSON.parse(readFileSync(statePath(runDir), "utf8")) as Record<string, unknown>
    delete (raw.run as Record<string, unknown>).isGit
    writeJsonAtomic(statePath(runDir), raw)
    withhold(child)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.isGit).toBe(true)
    expect(state.run.lanesDisabled).toBeUndefined()
    expect(child.dispatches.length).toBeGreaterThan(0)
    for (const dispatch of child.dispatches) {
      expect(dispatch.directory).toContain(join(runDir, "lanes"))
    }
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(true)
  })

  test("a resumed state with no isGit in a non-git repo stays clamped with no worktree", async () => {
    const repo = plainRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    const raw = JSON.parse(readFileSync(statePath(runDir), "utf8")) as Record<string, unknown>
    delete (raw.run as Record<string, unknown>).isGit
    writeJsonAtomic(statePath(runDir), raw)
    withhold(child)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.isGit).toBe(false)
    expect(child.dispatches).toHaveLength(1)
    expect(existsSync(join(runDir, "lanes"))).toBe(false)
  })
})

describe("lane-less instances", () => {
  test("top-level steps, repeat bodies, top-level do bodies, and checkpoints run in the repo", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "x.md"), "# x\n")
    const { runDir, deps, child } = await boot(
      `macro nolane
step implement tasks/a.md
repeat max_rounds=1 on_unmet skip
  step review tasks/a.md
until status_is(ok)
do files(glob=specs/*.md) as f
  step review $f
until no_work_left
checkpoint
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "review") return { status: "ok", summary: "ok" }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    // Every non-foreach child ran in the run repo; the foreach child in a lane.
    const foreachInstance = state.instances.find((instance) => instance.verb === "implement" && ownLaneKey(instance) !== null)
    expect(foreachInstance).toBeDefined()
    for (const dispatch of child.dispatches) {
      if (dispatch.stepId === foreachInstance?.id) {
        expect(dispatch.directory).toContain(join(runDir, "lanes"))
      } else {
        expect(dispatch.directory).toBe(repo)
      }
    }
  })
})

describe("checkpoint and first-instance lane creation", () => {
  test("a checkpoint inside a lane records the lane worktree HEAD and status, including as its first instance", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  checkpoint
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const path = laneWorktreePath(runDir, "s1/t1")
    expect(existsSync(join(path, ".git"))).toBe(true)
    const checkpoint = JSON.parse(readFileSync(join(runDir, "checkpoint", "s2@t1.json"), "utf8"))
    expect(checkpoint.head).toBe(git(path, "rev-parse", "HEAD"))
    expect(checkpoint.porcelain).toBe("")
    expect(git(path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(laneBranch(runId, "s1/t1"))
  })

  test("a do placeholder as a lane's first instance creates the worktree and resolves against it", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  do tasks(status=open) as inner
    step implement $inner
  until no_work_left
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const path = laneWorktreePath(runDir, "s1/t1")
    expect(existsSync(join(path, ".git"))).toBe(true)
    expect(child.dispatches[0].directory).toBe(laneWorktreePath(runDir, "s1/t1/s2/w1"))
  })

  test("a failed lane worktree creation fails the instance, logs lane_failed, and dispatches no child", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    // A stale, non-empty lane directory makes `git worktree add` fail.
    const path = laneWorktreePath(runDir, "s1/t1")
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, "stale.txt"), "stale partial lane directory\n")
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("failed")
    expect(state.steps["s2@t1"].summary).toContain("git worktree add failed")
    const events = logEvents(runDir)
    expect(events.some((entry) => entry.event === "lane_failed" && entry.lane === "s1/t1")).toBe(true)
    expect(child.dispatches).toHaveLength(0)
    expect(existsSync(join(path, ".git"))).toBe(false)
  })
})

describe("lane evidence retention", () => {
  test("an abandoned lane keeps its worktree with a checkpoint of that tree", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child, clock } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    // Leave partial work in the lane tree, so the checkpoint's status field
    // proves it recorded that worktree's status rather than an empty default.
    child.reply = (context) => {
      writeFileSync(join(context.directory, "abandoned.txt"), "partial\n")
      return null
    }
    await tick(runDir, deps)
    const path = laneWorktreePath(runDir, "s1/t1")
    expect(existsSync(join(path, ".git"))).toBe(true)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("abandoned")
    expect(existsSync(join(path, ".git"))).toBe(true)
    const checkpoint = JSON.parse(readFileSync(join(runDir, "checkpoint", "s2@t1.json"), "utf8"))
    expect(checkpoint.head).toBe(git(path, "rev-parse", "HEAD"))
    expect(checkpoint.porcelain.trim()).toBe(git(path, "status", "--porcelain"))
    expect(checkpoint.porcelain).toContain("abandoned.txt")
    expect(checkpoint.changedPaths).toContain("abandoned.txt")
  })

  test("a lane whose last step leaves its tree dirty keeps the worktree and logs lane_dirty", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    child.reply = (context) => {
      writeFileSync(join(context.directory, "left-behind.txt"), "dirty\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const path = laneWorktreePath(runDir, "s1/t1")
    expect(existsSync(join(path, ".git"))).toBe(true)
    expect(logEvents(runDir).some((entry) => entry.event === "lane_dirty" && entry.lane === "s1/t1")).toBe(true)
    // A retained worktree is named on the completed run, distinct from a failed removal.
    const pending = logEvents(runDir).find((entry) => entry.event === "lane_cleanup_pending")
    expect(pending?.lane).toBe("s1/t1")
    expect(pending?.path).toBe(path)
    expect(pending?.reason).toBe("retained")
  })

  test("a dirty ordinary lane logs lane_dirty once across a tick's two settleAll calls and later ticks", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
end
step audit tasks/a.md
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        writeFileSync(join(context.directory, "left-behind.txt"), "dirty\n")
        return { status: "ok", summary: "ok" }
      }
      return null
    }
    // The first tick dispatches implement; the second settles it and dispatches
    // the withheld audit, keeping the run open across both settleAll calls.
    await tick(runDir, deps)
    await tick(runDir, deps)
    const dirtyLines = () =>
      logEvents(runDir).filter((entry) => entry.event === "lane_dirty" && entry.lane === "s1/t1")
    expect(dirtyLines()).toHaveLength(1)
    expect((readState(runDir) as RunState).run.status).toBe("running")
    await tick(runDir, deps)
    expect(dirtyLines()).toHaveLength(1)
  })

  test("a clean tick resets the dirty-log flag so a later dirty episode logs lane_dirty again", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
end
step audit tasks/a.md
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        writeFileSync(join(context.directory, "left-behind.txt"), "dirty\n")
        return { status: "ok", summary: "ok" }
      }
      return null
    }
    const path = laneWorktreePath(runDir, "s1/t1")
    const branch = laneBranch(runId, "s1/t1")
    const dirtyLines = () =>
      logEvents(runDir).filter((entry) => entry.event === "lane_dirty" && entry.lane === "s1/t1")
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect(dirtyLines()).toHaveLength(1)
    // Lock the worktree so the clean tick's removal fails and the tree stays.
    git(repo, "worktree", "lock", path)
    rmSync(join(path, "left-behind.txt"))
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("running")
    expect(existsSync(join(path, ".git"))).toBe(true)
    expect(git(repo, "branch", "--list", branch)).toContain(branch)
    expect(dirtyLines()).toHaveLength(1)
    // Unlock and dirty the tree again: the new episode logs once more.
    git(repo, "worktree", "unlock", path)
    writeFileSync(join(path, "dirtied-again.txt"), "dirty\n")
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("running")
    expect(dirtyLines()).toHaveLength(2)
  })

  test("a lane whose folding commit settled skipped and whose finish folds the commits removes the worktree", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task on_error skip
  step finish $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "kept.txt", "x\n")
      if (verb === "commit") return { status: "failed", summary: "commit failed" }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s3@t1"].status).toBe("skipped")
    expect(state.steps["s4@t1"].status).toBe("done")
    // The finish folded the commit the skipped commit step left behind, so the
    // skipped fold is superseded by a clean fold on a clean tree and the lane is
    // removed (tasks/macro-loop_lane-cleanup-retention.md).
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add kept.txt")
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(false)
    expect(git(repo, "branch", "--list", laneBranch(runId, "s1/t1"))).toBe("")
    expect(logEvents(runDir).some((entry) => entry.event === "lane_removed" && entry.lane === "s1/t1")).toBe(true)
  })

  test("a lane whose skipped folding step leaves unintegrated commits keeps its worktree and branch", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task on_error skip
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "unfolded.txt", "x\n")
      if (verb === "commit") return { status: "failed", summary: "commit failed" }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s3@t1"].status).toBe("skipped")
    // The commit never folded, so the lane branch still carries unintegrated
    // commits and the worktree and branch survive as evidence.
    const path = laneWorktreePath(runDir, "s1/t1")
    expect(existsSync(join(path, ".git"))).toBe(true)
    expect(git(repo, "branch", "--list", laneBranch(runId, "s1/t1"))).toContain(
      laneBranch(runId, "s1/t1"),
    )
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).not.toContain("add unfolded.txt")
    const pending = logEvents(runDir).find((entry) => entry.event === "lane_cleanup_pending")
    expect(pending?.lane).toBe("s1/t1")
    expect(pending?.reason).toBe("retained")
  })

  test("an early-exit repeat whose later commits are skipped and whose final fold is clean removes the lane", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task
  repeat max_rounds=4 on_unmet stop
    step review
    step commit
  until review_clean
  step finish $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "early.txt", "x\n")
      if (verb === "review") return { status: "ok", summary: "clean" }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    // The repeat exited after round 1, marking its later commit steps skipped.
    const laterCommits = state.instances.filter(
      (instance) => instance.verb === "commit" && (instance.repeat?.round ?? 0) > 1,
    )
    expect(laterCommits.length).toBeGreaterThan(0)
    for (const instance of laterCommits) {
      expect(state.steps[instance.id]?.status).toBe("skipped")
    }
    // The finish folded the lane cleanly on a clean tree, so the skipped folds
    // no longer retain the lane (tasks/macro-loop_lane-cleanup-retention.md).
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add early.txt")
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(false)
    expect(git(repo, "branch", "--list", laneBranch(runId, "s1/t1"))).toBe("")
    expect(logEvents(runDir).some((entry) => entry.event === "lane_removed" && entry.lane === "s1/t1")).toBe(true)
  })
})

describe("fold failure", () => {
  /** A lane whose implement commits out.txt and whose commit dirties the repo first. */
  function foldConflict(source: string, repo: string, file = "out.txt") {
    return boot(source, repo).then((started) => {
      started.child.reply = (context) => {
        const verb = /Verb: (\w+)/.exec(context.text)?.[1]
        if (verb === "implement") commitFile(context.directory, file, "lane\n")
        if (verb === "commit") writeFileSync(join(repo, file), "operator work\n")
        return { status: "ok", summary: "ok" }
      }
      return started
    })
  }

  test("a fold that fails leaves the run repo untouched and fails the folding step under stop", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps } = await foldConflict(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task on_error stop
end
`,
      repo,
    )
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(state.steps["s3@t1"].status).toBe("failed")
    expect(state.steps["s3@t1"].foldStatus).toBe("failed")
    // The repo HEAD is the seed commit and the lane commit is not applied.
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).not.toContain("add out.txt")
    expect(git(repo, "diff", "--cached", "--name-only")).toBe("")
    expect(git(repo, "status", "--porcelain")).toContain("out.txt")
  })

  test("a fold failure under skip marks the record skipped, verifies it, and keeps finish eligible", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await foldConflict(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task on_error skip
  step finish $task on_error skip
  step review $task
end
`,
      repo,
    )
    const state = await drive(runDir, deps)
    expect(state.steps["s3@t1"].status).toBe("skipped")
    expect(state.consumed.consecutive_errors).toBe(0)
    expect(state.steps["s5@t1"].status).toBe("skipped")
    expect(child.dispatches.some((dispatch) => dispatch.stepId === "s4@t1")).toBe(true)
  })

  test("a skipped fold's finish folds the commits the failed fold left behind", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task on_error skip
  step finish $task on_error skip
  step review $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "kept.txt", "x\n")
      if (verb === "commit") writeFileSync(join(repo, "kept.txt"), "operator work\n")
      // The finish clears the overlap that failed the commit's fold, so its own
      // fold can take the commit the failed fold left on the lane branch.
      if (verb === "finish") rmSync(join(repo, "kept.txt"))
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s3@t1"].status).toBe("skipped")
    // The finish's fold integrated the lane branch, so the skipped step's stale
    // failed fold is cleared; with the skipped fold superseded by a clean fold
    // on a clean tree the lane is removed
    // (tasks/macro-loop_lane-cleanup-retention.md).
    expect(state.steps["s3@t1"].foldStatus).toBeUndefined()
    expect(state.steps["s4@t1"].status).toBe("done")
    expect(state.steps["s4@t1"].foldStatus).toBe("folded")
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add kept.txt")
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(false)
    expect(git(repo, "branch", "--list", laneBranch(runId, "s1/t1"))).toBe("")
    expect(logEvents(runDir).some((entry) => entry.event === "lane_removed" && entry.lane === "s1/t1")).toBe(true)
  })

  test("a fold failure under retry(2) stops the run and dispatches no second committing child", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await foldConflict(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task on_error retry(2)
end
`,
      repo,
    )
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(child.dispatches.filter((dispatch) => dispatch.stepId === "s3@t1")).toHaveLength(1)
  })

  test("a fold failure under escalate parks the record as skipped and an answer resumes the lane", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child, clock } = await foldConflict(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task on_error escalate
  step finish $task on_error skip
  step review $task
end
`,
      repo,
    )
    let state = await drive(runDir, deps)
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps["s3@t1"].status).toBe("parked")
    expect(state.steps["s3@t1"].settleAs).toBe("skipped")
    const skipBefore = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "skip" && record.step === "s3@t1").length
    clock.advance(1000)
    writeAnswer(runDir, {
      id: "s3@t1",
      answer: "skip it",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    await tick(runDir, deps)
    const skipAfter = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "skip" && record.step === "s3@t1").length
    expect(skipAfter - skipBefore).toBe(1)
    expect(
      readLog(runDir, 0)
        .map((line) => JSON.parse(line))
        .some((record) => record.event === "done" && record.step === "s3@t1"),
    ).toBe(false)
    state = readState(runDir) as RunState
    expect(state.steps["s3@t1"].status).toBe("skipped")
    expect(state.steps["s5@t1"].status).toBe("skipped")
    expect(child.dispatches.some((dispatch) => dispatch.stepId === "s4@t1")).toBe(true)
  })

  test("a second conflicting commit aborts the whole pick, leaving the first unapplied", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step review $task
  step commit $task on_error stop
end
`,
      repo,
    )
    let headBefore = ""
    // Set the reply after boot so the closure can capture the pre-fold HEAD.
    const booted = { runDir, deps }
    const child = (deps as unknown as { spawner: FakeChild }).spawner
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "one.txt", "1\n")
      if (verb === "review") commitFile(context.directory, "two.txt", "2\n")
      if (verb === "commit") {
        headBefore = git(repo, "rev-parse", "HEAD")
        writeFileSync(join(repo, "two.txt"), "operator work\n")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(booted.runDir, booted.deps)
    expect(state.run.status).toBe("stopped")
    expect(state.steps["s4@t1"].foldStatus).toBe("failed")
    expect(git(repo, "rev-parse", "HEAD")).toBe(headBefore)
    expect(git(repo, "diff", "--cached", "--name-only")).toBe("")
    expect(existsSync(join(repo, "one.txt"))).toBe(false)
  })

  test("a higher lane's fold failure waits for a lower in-flight lane before applying its policy", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
  step commit $task on_error stop
end
`,
      repo,
    )
    // Implement commits its own file; hold both commit steps.
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        commitFile(context.directory, `out-${context.stepId}.txt`, "x\n")
        return { status: "ok", summary: "ok" }
      }
      return null
    }
    await tick(runDir, deps)
    await tick(runDir, deps)
    // Dirty the repo file t2's lane committed, so t2's fold fails while t1's
    // commit step is still dispatched.
    writeFileSync(join(repo, "out-s2@t2.txt"), "dirty\n")
    settle(runDir, child, "s3@t2")
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps["s3@t2"].status).toBe("failed")
    expect(state.steps["s3@t2"].settledActionApplied).toBe(false)
    expect(state.run.status).toBe("running")
    settle(runDir, child, "s3@t1")
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
  })
})

describe("fold conflict resolution", () => {
  const conflictSpec = (commitLine: string) => `macro lanes
foreach tasks(status=open) as task
  step implement $task
  ${commitLine}
end
`

  /** Resolve conflict.txt in a target worktree and finish the paused cherry-pick. */
  function resolveConflict(directory: string, content = "resolved\n"): void {
    writeFileSync(join(directory, "conflict.txt"), content)
    git(directory, "add", "conflict.txt")
    execFileSync("git", ["-c", "core.editor=true", "cherry-pick", "--continue"], {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
  }

  /**
   * Boot a run whose lane commits conflict.txt as "lane" while the commit step
   * moves the target repo's conflict.txt to "target", producing a genuine
   * content conflict when the lane folds.
   */
  async function conflictRun(source: string, repo = tempRepo(tree(["a"]))) {
    writeFileSync(join(repo, "conflict.txt"), "base\n")
    git(repo, "add", "conflict.txt")
    git(repo, "commit", "-qm", "base conflict")
    const started = await boot(source, repo)
    const resolverReply = (context: ReplyContext): FakeReply | null => {
      if (context.stepId.endsWith(".fold-resolver")) {
        return { status: "failed", summary: "cannot resolve" }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "conflict.txt", "lane\n")
      if (verb === "commit") {
        writeFileSync(join(repo, "conflict.txt"), "target\n")
        git(repo, "add", "conflict.txt")
        git(repo, "commit", "-qm", "target conflict")
      }
      return { status: "ok", summary: "ok" }
    }
    started.child.reply = resolverReply
    return { ...started, repo }
  }

  /** The lane worktree directory holding the given folding step. */
  function laneDirOf(state: RunState, runDir: string, stepId: string): string {
    const instance = state.instances.find((candidate) => candidate.id === stepId)
    const key = instance ? ownLaneKey(instance) : null
    if (key === null) throw new Error(`no lane for ${stepId}`)
    return laneWorktreePath(runDir, key)
  }

  /** Drive ticks until the fold conflict resolver is dispatched, returning the state. */
  async function tickUntilResolver(
    runDir: string,
    deps: ReturnType<typeof makeDeps>,
  ): Promise<RunState> {
    for (let i = 0; i < 40; i++) {
      await tick(runDir, deps)
      const state = readState(runDir) as RunState
      if (Object.values(state.steps).some((record) => record.foldResolver !== undefined)) {
        return state
      }
    }
    throw new Error("fold conflict resolver was never dispatched")
  }

  test("a genuine conflict resolved by the resolver child completes the fold and settlement", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child, clock } = await conflictRun(
      conflictSpec("step commit $task on_error stop"),
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) {
        expect(context.directory).toBe(repo)
        resolveConflict(context.directory, "resolved\n")
        return { status: "ok", summary: "resolved conflict", tokens: 123 }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "conflict.txt", "lane\n")
      if (verb === "commit") {
        writeFileSync(join(repo, "conflict.txt"), "target\n")
        git(repo, "add", "conflict.txt")
        git(repo, "commit", "-qm", "target conflict")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s3@t1"].status).toBe("done")
    expect(state.steps["s3@t1"].foldStatus).toBe("folded")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("resolved")
    expect(state.steps["s3@t1"].foldResolver?.outcome).toBe("resolved")
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("resolved\n")
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add conflict.txt")
    expect(git(repo, "diff", "--cached", "--name-only")).toBe("")
    expect(existsSync(join(repo, ".git", "CHERRY_PICK_HEAD"))).toBe(false)

    const dispatch = child.dispatches.find((entry) => entry.stepId.endsWith(".fold-resolver"))
    expect(dispatch?.directory).toBe(repo)
    expect(dispatch?.text).toContain("conflict.txt")
    expect(dispatch?.text).toContain(
      laneBranch(state.run.id, ownLaneKey(state.instances.find((i) => i.id === "s3@t1")!)!),
    )
    expect(dispatch?.text).toContain("Target branch:")

    const events = logEvents(runDir)
    expect(
      events.some((entry) => entry.event === "fold_resolver_dispatched" && entry.step === "s3@t1"),
    ).toBe(true)
    expect(
      events.some(
        (entry) =>
          entry.event === "fold" &&
          entry.step === "s3@t1" &&
          entry.resolved === true &&
          entry.target === state.run.repo,
      ),
    ).toBe(true)
    expect(
      events.some(
        (entry) =>
          entry.event === "fold_resolver_resolved" && entry.step === "s3@t1" && entry.tokens === 123,
      ),
    ).toBe(true)
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.resolvers?.[0]).toMatchObject({
      step: "s3@t1",
      status: "resolved",
      outcome: "resolved",
      tokens: 123,
    })
    expect(formatSnapshot(snapshot)).toContain("resolver s3@t1")
  })

  test("the fold resolver prompt carries lockstep version guidance", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await conflictRun(
      conflictSpec("step commit $task on_error stop"),
      repo,
    )
    await tickUntilResolver(runDir, deps)
    const dispatch = child.dispatches.find((entry) => entry.stepId.endsWith(".fold-resolver"))
    const text = dispatch?.text ?? ""
    expect(text.toLowerCase()).toContain("lockstep")
    expect(text).toContain("plugins/<plugin>/.codex-plugin/plugin.json")
    expect(text).toContain("plugins/<plugin>/.claude-plugin/plugin.json")
    expect(text).toContain(".agents/plugins/marketplace.json")
    expect(text).toContain(".claude-plugin/marketplace.json")
  })

  test("a resolver failure restores the clean pre-fold target, retains the lane, and applies on_error", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await conflictRun(
      conflictSpec("step commit $task on_error skip"),
      repo,
    )
    const state = await drive(runDir, deps)
    expect(state.steps["s3@t1"].foldStatus).toBe("failed")
    expect(state.steps["s3@t1"].status).toBe("skipped")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("failed")
    expect(state.steps["s3@t1"].foldResolver?.outcome).toBe("resolver_failed")
    expect(state.consumed.consecutive_errors).toBe(0)
    // Target restored to its clean pre-fold state.
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("target\n")
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(git(repo, "log", "-1", "--format=%s")).toBe("target conflict")
    expect(git(repo, "diff", "--name-only", "--diff-filter=U")).toBe("")
    expect(existsSync(join(repo, ".git", "CHERRY_PICK_HEAD"))).toBe(false)
    // Lane worktree retained as evidence.
    const laneDir = laneDirOf(state, runDir, "s3@t1")
    expect(existsSync(join(laneDir, ".git"))).toBe(true)
    expect(existsSync(join(laneDir, "conflict.txt"))).toBe(true)
    const events = logEvents(runDir)
    expect(
      events.some(
        (entry) =>
          entry.event === "fold_resolver_failed" &&
          entry.step === "s3@t1" &&
          entry.outcome === "resolver_failed",
      ),
    ).toBe(true)
    expect(events.some((entry) => entry.event === "fold_failed" && entry.step === "s3@t1")).toBe(true)
    expect(child.dispatches.filter((entry) => entry.stepId.endsWith(".fold-resolver"))).toHaveLength(1)
  })

  test("a resolver that returns ok while leaving conflicts unresolved aborts and fails the fold", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await conflictRun(
      conflictSpec("step commit $task on_error stop"),
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) {
        // Leave conflict markers untouched and claim success.
        return { status: "ok", summary: "claimed resolved" }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "conflict.txt", "lane\n")
      if (verb === "commit") {
        writeFileSync(join(repo, "conflict.txt"), "target\n")
        git(repo, "add", "conflict.txt")
        git(repo, "commit", "-qm", "target conflict")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(state.steps["s3@t1"].foldStatus).toBe("failed")
    expect(state.steps["s3@t1"].foldResolver?.outcome).toBe("unresolved")
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("target\n")
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(git(repo, "diff", "--name-only", "--diff-filter=U")).toBe("")
    expect(existsSync(join(laneDirOf(state, runDir, "s3@t1"), ".git"))).toBe(true)
  })

  test("a non-conflict fold failure dispatches no resolver", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task on_error stop
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "out.txt", "lane\n")
      // Untracked file collision in the target, not a content conflict.
      if (verb === "commit") writeFileSync(join(repo, "out.txt"), "operator work\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.steps["s3@t1"].foldStatus).toBe("failed")
    expect(state.steps["s3@t1"].foldResolver).toBeUndefined()
    expect(child.dispatches.some((entry) => entry.stepId.endsWith(".fold-resolver"))).toBe(false)
    const events = logEvents(runDir)
    expect(events.some((entry) => entry.event === "fold_resolver_dispatched")).toBe(false)
    expect(events.some((entry) => entry.event === "fold_failed" && entry.step === "s3@t1")).toBe(true)
  })

  test("a pending resolver holds the folding step across pause and resume and its tokens reach the run total", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child, clock } = await conflictRun(
      conflictSpec("step commit $task on_error stop"),
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) return null
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "conflict.txt", "lane\n")
      if (verb === "commit") {
        writeFileSync(join(repo, "conflict.txt"), "target\n")
        git(repo, "add", "conflict.txt")
        git(repo, "commit", "-qm", "target conflict")
      }
      return { status: "ok", summary: "ok" }
    }
    let state = await tickUntilResolver(runDir, deps)
    expect(state.run.status).toBe("running")
    expect(state.steps["s3@t1"].status).toBe("returned")
    expect(state.steps["s3@t1"].foldStatus).toBeUndefined()
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("pending")
    const resolver = state.steps["s3@t1"].foldResolver!
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.resolvers?.[0]).toMatchObject({ step: "s3@t1", status: "pending" })
    expect(formatSnapshot(snapshot)).toContain("resolver s3@t1")

    // Pause past the folding step's bound: the resolver's bound clock is frozen.
    writeControl(runDir, "pause", clock.now())
    clock.advance(1000)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")
    clock.advance(31 * 60 * 1000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("pending")
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("pending")

    // The return arrives on a later tick.
    resolveConflict(repo, "resolved\n")
    writeJsonAtomic(mailboxPath(runDir, resolver.resolverStep), {
      step: resolver.resolverStep,
      session: resolver.sessionID,
      status: "ok",
      summary: "resolved after resume",
      tokens: 321,
      artifacts: [],
    })
    clock.advance(1000)
    state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s3@t1"].status).toBe("done")
    expect(state.steps["s3@t1"].foldStatus).toBe("folded")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("resolved")
    expect(state.steps["s3@t1"].foldResolver?.tokens).toBe(321)
    expect(state.spentTokens).toBe(321)
    expect(state.consumed.tokens).toBe(321)
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("resolved\n")
  })

  test("a stopped resolver is abandoned, restores the target, and applies on_error", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child, clock } = await conflictRun(
      conflictSpec("step commit $task on_error skip"),
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) return null
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "conflict.txt", "lane\n")
      if (verb === "commit") {
        writeFileSync(join(repo, "conflict.txt"), "target\n")
        git(repo, "add", "conflict.txt")
        git(repo, "commit", "-qm", "target conflict")
      }
      return { status: "ok", summary: "ok" }
    }
    let state = await tickUntilResolver(runDir, deps)
    const resolver = state.steps["s3@t1"].foldResolver!
    writeControl(runDir, "stop", clock.now())
    clock.advance(1000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(child.interrupted).toContain(resolver.sessionID!)
    expect(child.archived.some((entry) => entry.sessionID === resolver.sessionID)).toBe(true)
    expect(state.steps["s3@t1"].foldStatus).toBe("failed")
    expect(state.steps["s3@t1"].status).toBe("skipped")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("failed")
    expect(state.steps["s3@t1"].foldResolver?.outcome).toBe("stopped")
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("target\n")
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(git(repo, "diff", "--name-only", "--diff-filter=U")).toBe("")
    expect(existsSync(join(laneDirOf(state, runDir, "s3@t1"), ".git"))).toBe(true)
    const events = logEvents(runDir)
    expect(
      events.some(
        (entry) =>
          entry.event === "fold_resolver_failed" &&
          entry.step === "s3@t1" &&
          entry.outcome === "stopped",
      ),
    ).toBe(true)
  })

  test("a resolver past the folding step's bound is abandoned and applies on_error", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child, clock } = await conflictRun(
      conflictSpec("step commit $task bound=1m on_error skip"),
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) return null
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "conflict.txt", "lane\n")
      if (verb === "commit") {
        writeFileSync(join(repo, "conflict.txt"), "target\n")
        git(repo, "add", "conflict.txt")
        git(repo, "commit", "-qm", "target conflict")
      }
      return { status: "ok", summary: "ok" }
    }
    let state = await tickUntilResolver(runDir, deps)
    const resolver = state.steps["s3@t1"].foldResolver!
    expect(resolver.boundMs).toBe(60_000)
    clock.advance(61_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(child.interrupted).toContain(resolver.sessionID!)
    expect(state.steps["s3@t1"].foldStatus).toBe("failed")
    expect(state.steps["s3@t1"].status).toBe("skipped")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("failed")
    expect(state.steps["s3@t1"].foldResolver?.outcome).toBe("bound_overrun")
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("target\n")
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(git(repo, "diff", "--name-only", "--diff-filter=U")).toBe("")
    expect(existsSync(join(laneDirOf(state, runDir, "s3@t1"), ".git"))).toBe(true)
  })

  test("a resolver that commits one conflicted pick by hand still completes every queued lane commit", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await conflictRun(
      conflictSpec("step commit $task on_error stop"),
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) {
        // Resolve the first pick with a hand commit, which clears
        // CHERRY_PICK_HEAD while the sequencer still queues the second pick.
        writeFileSync(join(context.directory, "conflict.txt"), "resolved\n")
        git(context.directory, "add", "conflict.txt")
        git(context.directory, "commit", "-qm", "resolve first conflict")
        return { status: "ok", summary: "resolved first conflict" }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        commitFile(context.directory, "conflict.txt", "lane\n")
        commitFile(context.directory, "extra.txt", "lane2\n")
      }
      if (verb === "commit") {
        writeFileSync(join(repo, "conflict.txt"), "target\n")
        git(repo, "add", "conflict.txt")
        git(repo, "commit", "-qm", "target conflict")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s3@t1"].status).toBe("done")
    expect(state.steps["s3@t1"].foldStatus).toBe("folded")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("resolved")
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("resolved\n")
    expect(readFileSync(join(repo, "extra.txt"), "utf8")).toBe("lane2\n")
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(existsSync(join(repo, ".git", "CHERRY_PICK_HEAD"))).toBe(false)
    expect(existsSync(join(repo, ".git", "sequencer"))).toBe(false)
  })

  test("a resolver that leaves a queued multi-commit pick incomplete aborts and fails the fold", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await conflictRun(
      conflictSpec("step commit $task on_error stop"),
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) {
        // Resolve only the first pick by hand; the queued second pick conflicts
        // too, so continuing the sequencer must fail rather than mark folded.
        writeFileSync(join(context.directory, "conflict.txt"), "resolved\n")
        git(context.directory, "add", "conflict.txt")
        git(context.directory, "commit", "-qm", "resolve first conflict")
        return { status: "ok", summary: "resolved first conflict" }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        commitFile(context.directory, "conflict.txt", "lane1\n")
        commitFile(context.directory, "conflict.txt", "lane2\n")
      }
      if (verb === "commit") {
        writeFileSync(join(repo, "conflict.txt"), "target\n")
        git(repo, "add", "conflict.txt")
        git(repo, "commit", "-qm", "target conflict")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(state.steps["s3@t1"].foldStatus).toBe("failed")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("failed")
    expect(state.steps["s3@t1"].foldResolver?.outcome).toBe("unresolved")
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("target\n")
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(git(repo, "diff", "--name-only", "--diff-filter=U")).toBe("")
    expect(existsSync(join(repo, ".git", "CHERRY_PICK_HEAD"))).toBe(false)
    expect(existsSync(join(repo, ".git", "sequencer"))).toBe(false)
    expect(existsSync(join(laneDirOf(state, runDir, "s3@t1"), ".git"))).toBe(true)
  })

  test("another step's policy stop abandons a pending resolver and applies its on_error", async () => {
    const repo = tempRepo()
    mkdirSync(join(repo, "tasks", "one"), { recursive: true })
    mkdirSync(join(repo, "tasks", "two"), { recursive: true })
    writeFileSync(join(repo, "tasks", "one", "a.md"), task("a"))
    writeFileSync(join(repo, "tasks", "two", "b.md"), task("b"))
    writeFileSync(join(repo, "conflict.txt"), "base\n")
    git(repo, "add", "conflict.txt")
    git(repo, "commit", "-qm", "base conflict")
    const { runDir, deps, child } = await boot(
      `macro stop
foreach files(glob=tasks/one/*.md) as f parallel 2
  step implement $f
  step commit $f on_error skip
end
foreach files(glob=tasks/two/*.md) as f parallel 2
  step implement $f on_error stop
end
`,
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) return null
      if (context.stepId === "s5@t1") return null
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "conflict.txt", "lane\n")
      if (verb === "commit") {
        writeFileSync(join(repo, "conflict.txt"), "target\n")
        git(repo, "add", "conflict.txt")
        git(repo, "commit", "-qm", "target conflict")
      }
      return { status: "ok", summary: "ok" }
    }
    await tick(runDir, deps)
    settle(runDir, child, "s2@t1")
    await tick(runDir, deps)
    settle(runDir, child, "s3@t1")
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    const resolver = state.steps["s3@t1"].foldResolver!
    expect(resolver.status).toBe("pending")
    expect(state.steps["s3@t1"].status).toBe("returned")

    // The sibling block's step fails and its on_error: stop stops the run while
    // the resolver is still pending.
    settle(runDir, child, "s5@t1", "boom", "failed")
    await tick(runDir, deps)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(child.interrupted).toContain(resolver.sessionID!)
    expect(child.archived.some((entry) => entry.sessionID === resolver.sessionID)).toBe(true)
    expect(state.steps["s3@t1"].foldStatus).toBe("failed")
    expect(state.steps["s3@t1"].status).toBe("skipped")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("failed")
    expect(state.steps["s3@t1"].foldResolver?.outcome).toBe("stopped")
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("target\n")
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(git(repo, "diff", "--name-only", "--diff-filter=U")).toBe("")
    expect(existsSync(join(repo, ".git", "CHERRY_PICK_HEAD"))).toBe(false)
    expect(existsSync(join(laneDirOf(state, runDir, "s3@t1"), ".git"))).toBe(true)
  })

  test("a completion fold after a resolved conflict folds commits added after the resolved fold", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await conflictRun(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task on_error stop
  step custom extra $task
end
`,
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) {
        resolveConflict(context.directory, "resolved\n")
        return { status: "ok", summary: "resolved conflict" }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "conflict.txt", "lane\n")
      if (verb === "commit") {
        writeFileSync(join(repo, "conflict.txt"), "target\n")
        git(repo, "add", "conflict.txt")
        git(repo, "commit", "-qm", "target conflict")
      }
      if (verb === "custom") commitFile(context.directory, "extra.txt", "after resolution\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s3@t1"].foldResolver?.status).toBe("resolved")
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("resolved\n")
    expect(existsSync(join(repo, "extra.txt"))).toBe(true)
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add extra.txt")
  })
})

describe("run-branch push", () => {
  test("a fold pushes the run branch to a bare origin", async () => {
    const repo = tempRepo(tree(["a"]))
    const bare = bareRemote()
    git(repo, "remote", "add", "origin", bare)
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "pushed.txt", "x\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const branch = git(repo, "rev-parse", "--abbrev-ref", "HEAD")
    expect(git(bare, "rev-parse", `refs/heads/${branch}`)).toBe(git(repo, "rev-parse", "HEAD"))
    expect(git(bare, "log", "--format=%s", branch).split("\n")).toContain("add pushed.txt")
  })

  test("a failed run-branch push logs push_failed, retries three times, and leaves the record settled", async () => {
    const repo = tempRepo(tree(["a"]))
    git(repo, "remote", "add", "origin", join(repo, "no-such-remote"))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task
end
step push
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "kept.txt", "x\n")
      if (verb === "push") return null
      return { status: "ok", summary: "ok" }
    }
    // Drive the fold, then two more ticks retry the push.
    for (let i = 0; i < 6; i++) {
      const state = readState(runDir) as RunState
      if (state.steps["s3@t1"]?.foldStatus === "folded") break
      await tick(runDir, deps)
    }
    await tick(runDir, deps)
    await tick(runDir, deps)
    const events = logEvents(runDir).filter((entry) => entry.event === "push_failed")
    expect(events).toHaveLength(3)
    const state = readState(runDir) as RunState
    expect(state.steps["s3@t1"].status).toBe("done")
    expect(state.steps["s3@t1"].pushFailures).toBe(3)
    // A remote-branch deletion with no reachable remote is logged and tolerated.
    expect(logEvents(runDir).some((entry) => entry.event === "lane_remote_delete_failed")).toBe(true)
  })

  test("a final fold's push retries before done and reaches the remote", async () => {
    const repo = tempRepo(tree(["a"]))
    const bare = bareRemote()
    // The hook rejects the first push and accepts the next.
    const hook = join(bare, "hooks", "pre-receive")
    writeFileSync(
      hook,
      `#!/bin/sh\nif [ -f "$GIT_DIR/failed-once" ]; then exit 0; fi\ntouch "$GIT_DIR/failed-once"\nexit 1\n`,
    )
    execFileSync("chmod", ["755", hook])
    git(repo, "remote", "add", "origin", bare)
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "final.txt", "x\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s3@t1"].pushed).toBe(true)
    const branch = git(repo, "rev-parse", "--abbrev-ref", "HEAD")
    expect(git(bare, "rev-parse", `refs/heads/${branch}`)).toBe(git(repo, "rev-parse", "HEAD"))
    const events = logEvents(runDir)
    expect(events.some((entry) => entry.event === "push_failed")).toBe(true)
    expect(events.some((entry) => entry.event === "pushed")).toBe(true)
  })

  test("a completion fold's failed push is recorded in lanePushes and retried to the remote", async () => {
    const repo = tempRepo(tree(["a"]))
    const bare = bareRemote()
    // The hook rejects the first push and accepts the next, so the completion
    // fold's own push fails once and its retry must carry it to the remote.
    const hook = join(bare, "hooks", "pre-receive")
    writeFileSync(
      hook,
      `#!/bin/sh\nif [ -f "$GIT_DIR/failed-once" ]; then exit 0; fi\ntouch "$GIT_DIR/failed-once"\nexit 1\n`,
    )
    execFileSync("chmod", ["755", hook])
    git(repo, "remote", "add", "origin", bare)
    // The lane has no commit or finish step, so its own commits fold only at
    // completion, which is the path that records a lane push.
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    child.reply = (context) => {
      commitFile(context.directory, "completed.txt", "x\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.lanePushes?.["s1/t1"]?.pushed).toBe(true)
    const events = logEvents(runDir)
    expect(events.some((entry) => entry.event === "push_failed" && entry.lane === "s1/t1")).toBe(true)
    expect(events.some((entry) => entry.event === "pushed" && entry.lane === "s1/t1")).toBe(true)
    const branch = git(repo, "rev-parse", "--abbrev-ref", "HEAD")
    expect(git(bare, "rev-parse", `refs/heads/${branch}`)).toBe(git(repo, "rev-parse", "HEAD"))
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add completed.txt")
  })
})

describe("nested lanes", () => {
  test("a nested foreach branches from the enclosing lane and its commits reach the run repo", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    for (const name of ["x", "y"]) writeFileSync(join(repo, "specs", `${name}.md`), "# s\n")
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  foreach files(glob=specs/*.md) as f
    step implement $f
    step commit $f
  end
  step commit $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        const file = itemFile(context.text)
        if (file) commitFile(context.directory, file.replace(/^tasks\//, "").replace(/^specs\//, ""), "x\n")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    // The nested lane is on its own branch, derived from the outer lane key.
    expect(state.instances.some((instance) => ownLaneKey(instance) === "s1/t1/s3/t1")).toBe(true)
    const subjects = git(repo, "log", "--format=%s", "HEAD").split("\n")
    expect(subjects).toContain("add x.md")
    expect(subjects).toContain("add y.md")
    expect(subjects).toContain("add a.md")
    const nestedFolds = logEvents(runDir).filter(
      (entry) => entry.event === "fold" && entry.lane === "s1/t1/s3/t1",
    )
    expect(nestedFolds.length).toBeGreaterThan(0)
    for (const fold of nestedFolds) {
      expect(fold.target).toBe(laneWorktreePath(runDir, "s1/t1"))
    }
  })

  test("a foreach inside a do inside a foreach folds into the do-iteration lane then the outer lane", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "x.md"), "# s\n")
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  do files(glob=specs/*.md) as group
    foreach files(glob=specs/*.md) as f
      step implement $f
      step commit $f
    end
  until no_work_left
  step commit $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "deep.txt", "x\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const lanes = new Set(
      state.instances.map((instance) => ownLaneKey(instance)).filter((key) => key !== null),
    )
    expect(lanes.has("s1/t1/s2/w1/s3/t1")).toBe(true)
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add deep.txt")
  })

  test("a nested fold with an unstaged, non-overlapping inherited change lands and leaves it uncommitted", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "x.md"), "# s\n")
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step custom prepare $task
  foreach files(glob=specs/*.md) as f
    step implement $f
  end
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "custom") writeFileSync(join(context.directory, "inherited.txt"), "inherited\n")
      if (verb === "implement") commitFile(context.directory, "inner.txt", "x\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const outer = laneWorktreePath(runDir, "s1/t1")
    // The outer tree kept the inherited change uncommitted and the nested fold
    // added its own commit beside it.
    expect(readFileSync(join(outer, "inherited.txt"), "utf8")).toBe("inherited\n")
    expect(git(outer, "status", "--porcelain")).toContain("inherited.txt")
    expect(git(outer, "log", "--format=%s", "HEAD").split("\n")).toContain("add inner.txt")
  })

  test("a staged change in the fold target fails a nested fold", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "x.md"), "# s\n")
    const { runDir, deps, child, clock } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step custom prepare $task
  foreach files(glob=specs/*.md) as f
    step implement $f
  end
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "custom") {
        writeFileSync(join(context.directory, "staged.txt"), "staged\n")
        git(context.directory, "add", "staged.txt")
      }
      if (verb === "implement") commitFile(context.directory, "inner.txt", "x\n")
      return { status: "ok", summary: "ok" }
    }
    let state = readState(runDir) as RunState
    for (let i = 0; i < 20; i++) {
      if (
        state.run.status === "stopped" ||
        state.run.status === "done" ||
        state.run.status === "failed"
      ) {
        break
      }
      await tick(runDir, deps)
      clock.advance(60_000)
      state = readState(runDir) as RunState
    }
    // The superseding decision is
    // tasks/archive/macro-loop_lane-fold-resolver-and-isolation.md: a terminal
    // completion-fold failure marks only that lane, retains its worktree, and
    // never stops the run or abandons other lanes.
    expect(state.run.status).toBe("failed")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.run.result).toContain("s1/t1/s3/t1")
    const fold = state.laneFolds?.["s1/t1/s3/t1"]
    expect(fold?.terminal).toBe(true)
    expect(fold?.foldStatus).toBe("failed")
    expect(fold?.foldErrorClass).toBe("dirty-target")
    expect(fold?.summary).toBeTruthy()
    expect(logEvents(runDir).filter((entry) => entry.event === "lane_fold_failed")).toHaveLength(3)
    expect(logEvents(runDir).filter((entry) => entry.event === "lane_fold_escalated")).toHaveLength(1)
    const done = logEvents(runDir).find(
      (entry) => entry.event === "done" && entry.step === undefined,
    )
    expect(done?.result).toBe(state.run.result)
    const outer = laneWorktreePath(runDir, "s1/t1")
    expect(git(outer, "log", "--format=%s", "HEAD").split("\n")).not.toContain("add inner.txt")
  })
})

describe("completion fold failure lifecycle", () => {
  /** A lane with a folding commit step whose later custom step dirties the target. */
  async function bootCompletionFailure() {
    const repo = tempRepo(tree(["a"]))
    const started = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task
  step custom extra $task
end
`,
      repo,
    )
    started.child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "a.md", "work\n")
      if (verb === "custom") {
        writeFileSync(join(repo, "blocker.txt"), "staged\n")
        git(repo, "add", "blocker.txt")
        commitFile(context.directory, "b.txt", "b\n")
      }
      return { status: "ok", summary: "ok" }
    }
    return { ...started, repo }
  }

  /** Drive ticks with the clock advanced past each retry backoff. */
  async function driveWithClock(
    runDir: string,
    deps: ReturnType<typeof makeDeps>,
    clock: FakeClock,
  ): Promise<RunState> {
    let state = readState(runDir) as RunState
    for (let i = 0; i < 20; i++) {
      if (state.run.status === "stopped" || state.run.status === "done" || state.run.status === "failed") {
        return state
      }
      await tick(runDir, deps)
      clock.advance(60_000)
      state = readState(runDir) as RunState
    }
    return state
  }

  test("repeated completion-fold failure marks only the lane terminal and the run failed", async () => {
    const { runDir, deps, clock } = await bootCompletionFailure()
    const state = await driveWithClock(runDir, deps, clock)
    // The superseding decision is
    // tasks/archive/macro-loop_lane-fold-resolver-and-isolation.md: a terminal
    // completion-fold failure marks only that lane and retains its worktree.
    expect(state.run.status).toBe("failed")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.run.result).toContain("s1/t1")
    const fold = state.laneFolds?.["s1/t1"]
    expect(fold?.lane).toBe("s1/t1")
    expect(fold?.step).toBe("s3@t1")
    expect(fold?.failures).toBe(3)
    expect(fold?.terminal).toBe(true)
    expect(fold?.errorClass).toBe("dirty-target")
    expect(fold?.foldStatus).toBe("failed")
    expect(fold?.foldErrorClass).toBe("dirty-target")
    expect(fold?.summary).toBeTruthy()
    const folding = state.steps["s3@t1"]
    expect(folding.status).toBe("done")
    expect(folding.foldStatus).toBe("failed")
    expect(folding.foldErrorClass).toBe("dirty-target")
    expect(folding.summary).toBeTruthy()
    const events = logEvents(runDir)
    expect(events.filter((entry) => entry.event === "lane_fold_failed" && entry.lane === "s1/t1")).toHaveLength(3)
    expect(events.filter((entry) => entry.event === "lane_fold_escalated" && entry.lane === "s1/t1")).toHaveLength(1)
    const done = events.find((entry) => entry.event === "done" && entry.step === undefined)
    expect(done?.result).toBe(state.run.result)
    expect(events.some((entry) => entry.event === "done" && entry.result === "done")).toBe(false)
    for (let i = 0; i < 3; i++) {
      clock.advance(60_000)
      await tick(runDir, deps)
    }
    expect(
      logEvents(runDir).filter((entry) => entry.event === "lane_fold_failed" && entry.lane === "s1/t1"),
    ).toHaveLength(3)
  })

  test("the status snapshot and registry report the failed lane with a bounded error class", async () => {
    const { runDir, deps, clock } = await bootCompletionFailure()
    const state = await driveWithClock(runDir, deps, clock)
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.folds).toEqual([
      { lane: "s1/t1", step: "s3@t1", errorClass: "dirty-target", failures: 3, terminal: true },
    ])
    const text = formatSnapshot(snapshot)
    expect(text).toContain("fold s1/t1 s3@t1 dirty-target retries 3 terminal")
    expect(text).not.toContain("blocker.txt")
    const entry = entryOf({
      runDir,
      state,
      now: clock.now(),
      source: "disk",
      heartbeatAt: null,
      pid: null,
    })
    expect(entry.folds).toEqual(snapshot.folds)
    const detail = formatRegistryDetail({ ...entry, liveness: "terminal" }, clock.now())
    expect(detail).toContain("fold s1/t1 s3@t1 dirty-target retries 3 terminal")
    expect(detail).not.toContain("blocker.txt")
  })

  test("a resumed run whose lane branch is integrated clears the stale failure and removes the lane", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child, clock } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        commitFile(context.directory, "lane.txt", "lane\n")
        writeFileSync(join(repo, "blocker.txt"), "staged\n")
        git(repo, "add", "blocker.txt")
      }
      return { status: "ok", summary: "ok" }
    }
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.laneFolds?.["s1/t1"]?.failures).toBe(1)
    expect(state.run.status).toBe("running")

    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)

    // Integrate the lane branch into the run repo and clean the fold target.
    git(repo, "reset", "-q")
    rmSync(join(repo, "blocker.txt"))
    git(repo, "cherry-pick", laneBranch(runId, "s1/t1"))

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    expect(state.laneFolds?.["s1/t1"]).toBeUndefined()
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(false)
    expect(git(repo, "branch", "--list", laneBranch(runId, "s1/t1"))).toBe("")
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add lane.txt")
  })

  test("a failed step under the default on_error policy stops the run with on_error", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro one
step implement tasks/a.md
`,
      repo,
    )
    await tick(runDir, deps)
    settle(runDir, child, "s1", "boom", "failed")
    await tick(runDir, deps)
    const after = readState(runDir) as RunState
    expect(after.steps.s1.status).toBe("failed")
    expect(after.run.status).toBe("stopped")
    expect(after.run.stopReason).toBe("on_error")
  })
})

describe("reuse and cleanliness", () => {
  test("a retried first instance reuses the lane's existing worktree and branch", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const path = laneWorktreePath(runDir, "s1/t1")
    const head = git(path, "rev-parse", "HEAD")
    // Put the first instance back to pending as a crash before its mailbox write.
    const state = readState(runDir) as RunState
    state.steps["s2@t1"].status = "pending"
    state.steps["s2@t1"].sessionID = undefined
    writeJsonAtomic(statePath(runDir), state)
    await tick(runDir, deps)
    const after = readState(runDir) as RunState
    expect(after.steps["s2@t1"].status).toBe("dispatched")
    expect(child.dispatches.filter((dispatch) => dispatch.stepId === "s2@t1")).toHaveLength(2)
    expect(child.dispatches[1].directory).toBe(path)
    expect(git(path, "rev-parse", "HEAD")).toBe(head)
    expect(git(path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(laneBranch(runId, "s1/t1"))
  })

  test("creating and running a lane adds no entry to the run repository's status", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(git(repo, "status", "--porcelain")).toBe("")
  })
})

describe("settle-time folding and lane repositories", () => {
  test("a higher lane folds at its own settle time without waiting for a lower lane", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
  step commit $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        commitFile(context.directory, `out-${context.stepId}.txt`, "x\n")
        return { status: "ok", summary: "ok" }
      }
      return null
    }
    await tick(runDir, deps)
    await tick(runDir, deps)
    // t2's commit returns while t1's commit is still dispatched.
    settle(runDir, child, "s3@t2")
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s3@t1"].status).toBe("dispatched")
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add out-s2@t2.txt")
  })

  test("a do inside a foreach resolves its selector against the lane worktree", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  do files(glob=generated/*.md) as f
    step review $f
  until no_work_left
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        mkdirSync(join(context.directory, "generated"), { recursive: true })
        commitFile(context.directory, "generated/x.md", "x\n")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(child.dispatches.some((dispatch) => /Verb: review/.test(dispatch.text))).toBe(true)
  })

  test("a foreach nested inside a do resolves against the do's lane repository", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  do files(glob=generated/*.md) as group
    foreach files(glob=generated/*.md) as f
      step review $f
    end
  until no_work_left
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        mkdirSync(join(context.directory, "generated"), { recursive: true })
        commitFile(context.directory, "generated/x.md", "x\n")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(child.dispatches.some((dispatch) => /Verb: review/.test(dispatch.text))).toBe(true)
  })

  test("a do body's committed edit is visible to the item's later step and folds into its tree", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "x.md"), "# x\n")
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  do files(glob=specs/*.md) as f
    step implement $f
    step commit $f
  until no_work_left
  step audit $task
end
`,
      repo,
    )
    let auditSaw = false
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "deep.txt", "deep\n")
      if (verb === "audit") auditSaw = existsSync(join(context.directory, "deep.txt"))
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(auditSaw).toBe(true)
    // The item lane had no own commit step, so it folded at completion.
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add deep.txt")
  })
})

describe("seeded work and nested commit scope", () => {
  test("a run on an uncommitted task file seeds it, lets the lane read it, and ends clean", async () => {
    const repo = tempRepo({ "new.md": task("new") })
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach files(glob=tasks/new.md) as task
  step implement $task
  step commit $task
end
`,
      repo,
    )
    let sawTask = false
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        sawTask = readFileSync(join(context.directory, "tasks", "new.md"), "utf8").includes("# new")
        commitFile(context.directory, "result.txt", "done\n")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(sawTask).toBe(true)
    expect(git(repo, "status", "--porcelain")).toBe("")
  })

  test("a nested worktree sees the enclosing lane's committed work", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "x.md"), "# x\n")
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  foreach files(glob=specs/*.md) as f
    step review $f
  end
end
`,
      repo,
    )
    let sawOuter = false
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "outer.txt", "outer\n")
      if (verb === "review") sawOuter = existsSync(join(context.directory, "outer.txt"))
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(sawOuter).toBe(true)
  })

  test("a lane commit brief names the own-paths rule and a nested commit carries none of the seed changes", async () => {
    const repo = tempRepo(tree(["a"]))
    writeFileSync(join(repo, "seed.txt"), "seed\n")
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "x.md"), "# x\n")
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task
  foreach files(glob=specs/*.md) as f
    step implement $f
    step commit $f
  end
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        const file = itemFile(context.text)
        if (file) commitFile(context.directory, file.replace(/^tasks\//, "").replace(/^specs\//, ""), "x\n")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const laneCommit = child.dispatches.find((dispatch) => /Verb: commit/.test(dispatch.text) && /Lane branch:/.test(dispatch.text))
    expect(laneCommit?.text).toContain("stage only the paths this lane changed")
    // The seed commit is an ancestor, but the nested commit adds only its file.
    const innerSubject = git(repo, "log", "--format=%s", "HEAD").split("\n").indexOf("add x.md")
    const innerSha = git(repo, "rev-list", "HEAD").split("\n")[innerSubject]
    expect(git(repo, "show", "--name-only", "--format=", innerSha).trim()).toBe("x.md")
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("macro-loop: seed uncommitted work")
  })
})

describe("lane review subject excludes seed commit operator paths", () => {
  const REVIEW_ARGS = "exclude .opencode/macros/ exclude tasks/"
  const OPERATOR = ".opencode/macros/example.macro"
  const OPERATOR_CONTENT = "operator macro\n"

  function seedOperatorFile(repo: string, content = OPERATOR_CONTENT): string {
    const path = join(repo, OPERATOR)
    mkdirSync(join(repo, ".opencode", "macros"), { recursive: true })
    writeFileSync(path, content)
    return path
  }

  function reviewRoundSource(reviewArgs: string): string {
    return `macro lanes
foreach tasks(status=open) as task
  step implement $task
  repeat max_rounds=4 on_unmet stop
    step review "${reviewArgs}"
    step commit
  until review_clean
end
`
  }

  test("a lane review brief carries both exclusions and its filtered diff keeps only lane code", async () => {
    const repo = tempRepo(tree(["a"]))
    seedOperatorFile(repo)
    const initial = git(repo, "rev-parse", "HEAD")
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step review "${REVIEW_ARGS}"
  step commit $task
end
`,
      repo,
      ".opencode/macros/run.macro",
    )
    let unfiltered = ""
    let filtered = ""
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "code.txt", "lane code\n")
      if (verb === "review") {
        unfiltered = git(context.directory, "diff", "--name-only", `${initial}..HEAD`)
        filtered = git(
          context.directory,
          "diff",
          "--name-only",
          `${initial}..HEAD`,
          "--",
          ".",
          ":(exclude).opencode/macros/",
          ":(exclude)tasks/",
        )
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const review = dispatchOf(child, "s3@t1")
    expect(review?.text).toContain("exclude .opencode/macros/")
    expect(review?.text).toContain("exclude tasks/")
    expect(unfiltered.split("\n")).toContain(".opencode/macros/example.macro")
    expect(unfiltered.split("\n")).toContain("tasks/a.md")
    expect(filtered.split("\n").filter(Boolean)).toEqual(["code.txt"])
  })

  test("every lane macro review step carries both exclusions while non-lane macros keep their arguments", () => {
    const macrosDir = join(import.meta.dir, "..", "..", "..", "..", ".opencode", "macros")
    const names = readdirSync(macrosDir)
      .filter((name) => name.endsWith(".macro"))
      .sort()
    function collect(
      nodes: readonly MacroNode[],
      inLane: boolean,
    ): Array<{ step: StepNode; inLane: boolean }> {
      const out: Array<{ step: StepNode; inLane: boolean }> = []
      for (const node of nodes) {
        if (node.kind === "step") {
          if (node.verb === "review") out.push({ step: node, inLane })
          continue
        }
        if (node.kind === "foreach" || node.kind === "worktree") {
          out.push(...collect(node.body, true))
        } else if (node.kind === "repeat" || node.kind === "do") {
          out.push(...collect(node.body, inLane))
        }
      }
      return out
    }
    const reviewsByMacro = new Map<string, Array<{ step: StepNode; inLane: boolean }>>()
    for (const name of names) {
      const ast = parse(readFileSync(join(macrosDir, name), "utf8")).ast
      reviewsByMacro.set(name, collect(ast.body, false))
    }
    const laneMacros: string[] = []
    const missingOperator: string[] = []
    const missingTasks: string[] = []
    const leftoverPhrase: string[] = []
    for (const [name, reviews] of reviewsByMacro) {
      if (reviews.some(({ inLane }) => inLane)) laneMacros.push(name)
      for (const { step, inLane } of reviews) {
        if (!inLane) continue
        const args = step.args.join(" ")
        if (!args.includes("exclude .opencode/macros/")) missingOperator.push(`${name}: ${args}`)
        if (!args.includes("exclude tasks/")) missingTasks.push(`${name}: ${args}`)
        if (args.includes("ignore changes to task files")) leftoverPhrase.push(`${name}: ${args}`)
      }
    }
    for (const expected of [
      "backlog-single-lane-ship.macro",
      "five-lane-scope-ship.macro",
      "four-lane-scope-ship.macro",
      "git-rcq-dual-lane.macro",
      "six-lane-slice-ship.macro",
      "tests-single-lane-ship.macro",
    ]) {
      expect(laneMacros).toContain(expected)
    }
    expect(missingOperator).toEqual([])
    expect(missingTasks).toEqual([])
    expect(leftoverPhrase).toEqual([])
    for (const name of ["macro-loop-full-ship.macro", "macro-backlog-driver.macro"]) {
      const reviews = reviewsByMacro.get(name) ?? []
      expect(reviews.length).toBeGreaterThan(0)
      for (const { step, inLane } of reviews) {
        expect(inLane).toBe(false)
        expect(step.args.join(" ")).toBe("ignore changes to task files")
      }
    }
  })

  test("the run seed commit remains the lane branch base", async () => {
    const repo = tempRepo(tree(["a"]))
    const operatorPath = seedOperatorFile(repo)
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
      ".opencode/macros/run.macro",
    )
    const seed = git(repo, "rev-parse", "HEAD")
    expect(git(repo, "log", "-1", "--format=%s")).toBe("macro-loop: seed uncommitted work")
    withhold(child)
    await tick(runDir, deps)
    const lanePath = laneWorktreePath(runDir, "s1/t1")
    expect(git(lanePath, "rev-parse", "HEAD")).toBe(seed)
    expect(git(repo, "rev-parse", laneBranch(runId, "s1/t1"))).toBe(seed)
    expect(readFileSync(join(lanePath, OPERATOR), "utf8")).toBe(readFileSync(operatorPath, "utf8"))
  })

  async function runReviewRound(reviewArgs: string) {
    const repo = tempRepo(tree(["a"]))
    const operatorPath = seedOperatorFile(repo)
    const { runDir, deps, child } = await boot(
      reviewRoundSource(reviewArgs),
      repo,
      ".opencode/macros/run.macro",
    )
    let laneStatus = ""
    let laneOperator = ""
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "code.txt", "lane code\n")
      if (verb === "review") {
        if (!context.text.includes("exclude .opencode/macros/")) {
          writeFileSync(join(context.directory, OPERATOR), "edited by review\n")
        }
        return { status: "ok", summary: "clean" }
      }
      if (verb === "commit") {
        laneStatus = git(context.directory, "status", "--porcelain")
        laneOperator = readFileSync(join(context.directory, OPERATOR), "utf8")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    return { state, operatorPath, laneStatus, laneOperator, events: logEvents(runDir) }
  }

  test("a lane round with the exclusion leaves the operator file and lane worktree untouched", async () => {
    const { state, operatorPath, laneStatus, laneOperator, events } = await runReviewRound(REVIEW_ARGS)
    expect(state.run.status).toBe("done")
    expect(readFileSync(operatorPath, "utf8")).toBe(OPERATOR_CONTENT)
    expect(laneOperator).toBe(OPERATOR_CONTENT)
    expect(laneStatus).toBe("")
    expect(events.some((entry) => entry.event === "lane_dirty")).toBe(false)
  })

  test("a lane review brief without the exclusion lets the review child dirty the operator file", async () => {
    const { state, operatorPath, laneStatus, laneOperator, events } = await runReviewRound(
      "ignore changes to task files",
    )
    expect(state.run.status).toBe("done")
    expect(laneOperator).toBe("edited by review\n")
    expect(laneStatus).toContain(".opencode/macros/example.macro")
    expect(events.some((entry) => entry.event === "lane_dirty")).toBe(true)
    // The uncommitted lane edit never folds, so the run repository's seed copy stays unchanged.
    expect(readFileSync(operatorPath, "utf8")).toBe(OPERATOR_CONTENT)
  })

  test("the README lane-worktree passage states the seed commit operator paths are excluded from the lane review subject", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    const start = readme.indexOf("A parallel lane runs in its own git worktree under")
    expect(start).toBeGreaterThanOrEqual(0)
    const end = readme.indexOf("A lane's and a worktree block's", start)
    expect(end).toBeGreaterThan(start)
    const passage = readme.slice(start, end)
    expect(passage).toContain("seed commit's operator paths")
    expect(passage).toContain("excluded from the lane review subject")
  })
})

describe("nested do lanes and branch bases", () => {
  test("a foreach inside a do body gives two iterations' first items distinct worktree paths", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "x.md"), "# x\n")
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  do files(glob=specs/*.md) as f
    step review $f
  until no_work_left
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const first = laneWorktreePath(runDir, "s1/t1/s2/w1")
    const second = laneWorktreePath(runDir, "s1/t2/s2/w1")
    expect(first).not.toBe(second)
    expect(existsSync(join(first, ".git"))).toBe(true)
    expect(existsSync(join(second, ".git"))).toBe(true)
  })

  test("a foreach inside a top-level do branches from the run repo's HEAD", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
do tasks(status=open) as group
  foreach tasks(status=open) as task
    step implement $task
  end
until no_work_left
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const lane = laneWorktreePath(runDir, "s1/w1/s2/t1")
    expect(existsSync(join(lane, ".git"))).toBe(true)
    // The lane branches from the run repo's HEAD, not from a lane worktree.
    expect(git(lane, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "HEAD"))
  })
})

describe("remote branch cleanup and push marker", () => {
  test("a completed lane's local and remote branch are deleted", async () => {
    const repo = tempRepo(tree(["a"]))
    const bare = bareRemote()
    git(repo, "remote", "add", "origin", bare)
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "gone.txt", "x\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const branch = laneBranch(runId, "s1/t1")
    expect(git(repo, "branch", "--list", branch)).toBe("")
    // The lane branch was never pushed to the reachable remote, so the removal
    // skips the remote delete instead of logging a false failure.
    expect(logEvents(runDir).some((entry) => entry.event === "lane_remote_delete_failed")).toBe(false)
    let remoteRef = ""
    try {
      remoteRef = execFileSync("git", ["--git-dir", bare, "rev-parse", "--verify", `refs/heads/${branch}`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim()
    } catch {
      remoteRef = ""
    }
    expect(remoteRef).toBe("")
  })

  test("a successful push sets pushed and no later tick pushes that branch again", async () => {
    const repo = tempRepo(tree(["a"]))
    const bare = bareRemote()
    git(repo, "remote", "add", "origin", bare)
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "marker.txt", "x\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s3@t1"].pushed).toBe(true)
    const pushedBefore = logEvents(runDir).filter((entry) => entry.event === "pushed").length
    await tick(runDir, deps)
    await tick(runDir, deps)
    const pushedAfter = logEvents(runDir).filter((entry) => entry.event === "pushed").length
    expect(pushedAfter).toBe(pushedBefore)
    expect(logEvents(runDir).filter((entry) => entry.event === "push_failed")).toHaveLength(0)
  })
})

describe("lane cleanup failure visibility", () => {
  test("a locked lane worktree logs lane_remove_failed with the git error, then removal retries once unlocked", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const path = laneWorktreePath(runDir, "s1/t1")
    const branch = laneBranch(runId, "s1/t1")
    expect(existsSync(join(path, ".git"))).toBe(true)
    git(repo, "worktree", "lock", path)
    settle(runDir, child, "s2@t1")
    await tick(runDir, deps)

    const events = logEvents(runDir)
    const failed = events.find((entry) => entry.event === "lane_remove_failed")
    expect(failed?.lane).toBe("s1/t1")
    expect(failed?.path).toBe(path)
    expect(typeof failed?.error).toBe("string")
    expect((failed?.error as string).length).toBeGreaterThan(0)
    const branchFailure = events.find((entry) => entry.event === "lane_branch_delete_failed")
    expect(branchFailure?.lane).toBe("s1/t1")
    expect(branchFailure?.branch).toBe(branch)
    expect(
      events.some((entry) => entry.event === "lane_remote_delete_failed" && entry.lane === "s1/t1"),
    ).toBe(true)
    // The failure leaves the evidence in place.
    expect(existsSync(join(path, ".git"))).toBe(true)
    expect(git(repo, "branch", "--list", branch)).toContain(branch)
    expect((readState(runDir) as RunState).run.status).toBe("running")

    git(repo, "worktree", "unlock", path)
    await tick(runDir, deps)
    expect(existsSync(join(path, ".git"))).toBe(false)
    expect(
      logEvents(runDir).some((entry) => entry.event === "lane_removed" && entry.lane === "s1/t1"),
    ).toBe(true)
    expect(git(repo, "branch", "--list", branch)).toBe("")
  })

  test("a stale ref lock makes the local branch deletion log lane_branch_delete_failed", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const branch = laneBranch(runId, "s1/t1")
    // A stale lock file beside the branch ref makes `git branch -D` exit non-zero
    // without a PATH shim or a new git seam.
    const refDir = join(repo, ".git", "refs", "heads", ...branch.split("/").slice(0, -1))
    mkdirSync(refDir, { recursive: true })
    writeFileSync(join(refDir, `${branch.split("/").slice(-1)[0]}.lock`), "")
    settle(runDir, child, "s2@t1")
    await tick(runDir, deps)

    const failure = logEvents(runDir).find((entry) => entry.event === "lane_branch_delete_failed")
    expect(failure?.lane).toBe("s1/t1")
    expect(failure?.branch).toBe(branch)
    // The worktree removal itself succeeded; only the branch deletion failed.
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(false)
    expect(git(repo, "branch", "--list", branch)).toContain(branch)
  })

  test("a completed run with a failed removal logs lane_cleanup_pending before done", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const path = laneWorktreePath(runDir, "s1/t1")
    git(repo, "worktree", "lock", path)
    settle(runDir, child, "s2@t1")
    await tick(runDir, deps)

    expect((readState(runDir) as RunState).run.status).toBe("done")
    const events = logEvents(runDir)
    const pending = events.filter((entry) => entry.event === "lane_cleanup_pending")
    expect(pending).toHaveLength(1)
    expect(pending[0].lane).toBe("s1/t1")
    expect(pending[0].path).toBe(path)
    expect(pending[0].reason).toBe("removal_failed")
    const pendingIndex = events.findIndex((entry) => entry.event === "lane_cleanup_pending")
    const doneIndex = events.findIndex((entry) => entry.event === "done" && entry.result === "done")
    expect(doneIndex).toBeGreaterThan(pendingIndex)
  })
})

describe("shipped single-task spec folds its commits", () => {
  test("a run of single-task-implement-audit folds its repeat and finish commits into the run repo", async () => {
    const repo = tempRepo({ "my_task.md": task("my_task") })
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = join(import.meta.dir, "..", "specs", "single-task-implement-audit.macro")
    const { runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
      params: { task_file: "my_task" },
    })
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "impl.txt", "impl\n")
      if (verb === "audit") return { status: "ok", summary: "audited" }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const subjects = git(repo, "log", "--format=%s", "HEAD").split("\n")
    expect(subjects).toContain("add impl.txt")
    // The repeat's commit and the finish's commit are both in the spec.
    expect(logEvents(runDir).filter((entry) => entry.event === "fold").length).toBeGreaterThanOrEqual(1)
  })
})

describe("top-level worktree scope", () => {
  test("runs a worktree block in worktrees/<name> on the macro-worktree branch, and outside steps in the repo", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro wt
param target default="tasks/a.md"
step implement $target
worktree feature-a retain
  step implement $target
end
step review $target
`,
      repo,
    )
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.run.lanesDisabled).toBeUndefined()

    const key = "s2/wt-feature-a"
    const wtPath = join(runDir, "worktrees", "feature-a")
    const branch = `macro-worktree/${runId}/feature-a`
    expect(worktreeNameOf(key)).toBe("feature-a")
    expect(worktreeNameOf("s1/t1")).toBeNull()
    expect(laneWorktreePath(runDir, key)).toBe(wtPath)
    expect(laneBranch(runId, key)).toBe(branch)

    const blockInstance = state.instances.find((instance) => instance.id === "s3@wt-feature-a")
    expect(blockInstance).toBeDefined()
    expect(blockInstance?.lane).toBe(key)
    expect(blockInstance?.workItem).toBeNull()
    expect(blockInstance?.foreachVar).toBeNull()
    expect(blockInstance?.foreachNodeId).toBeNull()
    const frame = blockInstance?.foreachs?.[0]
    expect(frame?.kind).toBe("worktree")
    expect(frame?.id).toBe("s2")
    expect(frame?.name).toBe("feature-a")
    expect(frame?.retain).toBe(true)
    expect(frame?.varName).toBeUndefined()
    expect(frame?.item).toBeUndefined()

    const blockDispatch = dispatchOf(child, "s3@wt-feature-a")
    expect(blockDispatch?.directory).toBe(wtPath)
    expect(blockDispatch?.text).toContain(`Repository: ${wtPath}`)
    expect(blockDispatch?.text).toContain(`Lane branch: ${branch}`)
    expect(blockDispatch?.text).toContain("Arguments: tasks/a.md")
    expect(dispatchOf(child, "s1")?.directory).toBe(repo)
    expect(dispatchOf(child, "s4")?.directory).toBe(repo)
    expect(dispatchOf(child, "s1")?.text).toContain("Arguments: tasks/a.md")
    expect(git(wtPath, "rev-parse", "--abbrev-ref", "HEAD")).toBe(branch)
    expect(git(repo, "branch", "--list", branch)).toContain(branch)
  })

  test("a spec whose only step sits inside a worktree block parses and runs", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro wt-only
worktree feature-a
  step implement tasks/a.md
end
`,
      repo,
    )
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(child.dispatches).toHaveLength(1)
    expect(child.dispatches[0].directory).toBe(join(runDir, "worktrees", "feature-a"))
  })

  test("a foreach inside a worktree opens a nested lane branching from and folding into the worktree branch", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro wt-nested
worktree feature-a
  step implement tasks/a.md
  foreach tasks(status=open) as task
    step implement $task
  end
end
`,
      repo,
    )
    const sawBlock: boolean[] = []
    child.reply = (context) => {
      if (context.stepId === "s2@wt-feature-a") {
        commitFile(context.directory, "block.txt", "block\n")
        return { status: "ok", summary: "ok" }
      }
      sawBlock.push(existsSync(join(context.directory, "block.txt")))
      const file = itemFile(context.text)
      if (file) commitFile(context.directory, file.replace(/^tasks\//, ""), `nested ${file}\n`)
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(sawBlock).toEqual([true, true])
    const nested = state.instances.filter((instance) => instance.id.startsWith("s4@"))
    expect(nested.map((instance) => instance.lane)).toEqual([
      "s1/wt-feature-a/s3/t1",
      "s1/wt-feature-a/s3/t2",
    ])
    expect(nested.map((instance) => instance.workItem?.id)).toEqual(["a", "b"])
    expect(nested.map((instance) => instance.foreachVar)).toEqual(["task", "task"])
    for (const instance of nested) {
      expect(dispatchOf(child, instance.id)?.directory).toContain(join(runDir, "lanes"))
    }
    const subjects = git(repo, "log", "--format=%s", "HEAD").split("\n")
    expect(subjects).toContain("add block.txt")
    expect(subjects).toContain("add a.md")
    expect(subjects).toContain("add b.md")
  })

  test("a do inside a worktree opens a nested lane branching from and folding into the worktree branch", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro wt-nested-do
worktree feature-a
  step implement tasks/a.md
  do files(glob=tasks/*.md) as f
    step implement $f
  until no_work_left
end
`,
      repo,
    )
    const sawBlock: boolean[] = []
    child.reply = (context) => {
      if (context.stepId === "s2@wt-feature-a") {
        commitFile(context.directory, "block.txt", "block\n")
        return { status: "ok", summary: "ok" }
      }
      sawBlock.push(existsSync(join(context.directory, "block.txt")))
      const file = itemFile(context.text)
      if (file) commitFile(context.directory, file.replace(/^tasks\//, ""), `nested ${file}\n`)
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(sawBlock).toEqual([true, true])
    const placeholder = state.instances.find((instance) => instance.id === "s3@wt-feature-a")
    expect(placeholder?.lane).toBe("s1/wt-feature-a")
    const spliced = state.instances.filter((instance) => instance.doIteration !== undefined)
    expect(spliced.map((instance) => instance.lane).sort()).toEqual([
      "s1/wt-feature-a/s3/w1",
      "s1/wt-feature-a/s3/w2",
    ])
    const subjects = git(repo, "log", "--format=%s", "HEAD").split("\n")
    expect(subjects).toContain("add block.txt")
    expect(subjects).toContain("add a.md")
    expect(subjects).toContain("add b.md")
  })

  test("a repeat inside a worktree runs every round in the same worktree", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro wt-repeat
worktree feature-a
  repeat max_rounds=2 on_unmet stop
    step review tasks/a.md
  until review_clean
end
`,
      repo,
    )
    child.reply = (context) => ({
      status: "ok",
      summary: context.stepId.endsWith(".r1") ? "needs work" : "clean",
    })
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const wtPath = join(runDir, "worktrees", "feature-a")
    const rounds = state.instances.filter((instance) => instance.verb === "review")
    expect(rounds).toHaveLength(2)
    expect(rounds.every((instance) => instance.lane === "s1/wt-feature-a")).toBe(true)
    for (const instance of rounds) {
      expect(dispatchOf(child, instance.id)?.directory).toBe(wtPath)
    }
  })

  test("a skip inside a worktree marks later pending block and nested-lane instances skipped and decides later repeat rounds", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro wt-skip
worktree feature-a
  step implement tasks/a.md on_error skip
  foreach tasks(status=open) as task
    do files(glob=tasks/*.md) as f
      step review $f
    until no_work_left
  end
  repeat max_rounds=2 on_unmet stop
    step audit tasks/a.md
  until audit_stamped
  step finish tasks/a.md
end
step review tasks/a.md
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") return { status: "failed", summary: "boom" }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s2@wt-feature-a"].status).toBe("skipped")
    const doPlaceholders = state.instances.filter((instance) => instance.verb === "do")
    expect(doPlaceholders.length).toBe(2)
    expect(doPlaceholders.every((instance) => state.steps[instance.id]?.status === "skipped")).toBe(true)
    const repeatSteps = state.instances.filter((instance) => instance.verb === "audit")
    expect(repeatSteps).toHaveLength(2)
    expect(repeatSteps.every((instance) => state.steps[instance.id]?.status === "skipped")).toBe(true)
    expect(state.steps["s8@wt-feature-a"].status).toBe("skipped")
    expect(state.steps["s9"].status).toBe("done")
    expect(state.decidedRounds).toContain("s6|wt-feature-a#1")
    expect(state.decidedRounds).toContain("s6|wt-feature-a#2")
    expect(child.dispatches.some((dispatch) => dispatch.stepId === "s9")).toBe(true)
    expect(child.dispatches.some((dispatch) => dispatch.stepId.startsWith("s4@"))).toBe(false)
    expect(child.dispatches.some((dispatch) => dispatch.stepId.startsWith("s7@"))).toBe(false)
  })

  test("a skip at top level outside any block marks only itself", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro top-skip
step implement tasks/a.md on_error skip
step review tasks/a.md
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") return { status: "failed", summary: "boom" }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps.s1.status).toBe("skipped")
    expect(state.steps.s2.status).toBe("done")
    expect(child.dispatches.some((dispatch) => dispatch.stepId === "s2")).toBe(true)
  })
})

describe("worktree retention and cleanup", () => {
  test("a worktree retain block keeps its worktree and branch and macro status lists it", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child, clock } = await boot(
      `macro wt-retain
worktree feature-a retain
  step implement tasks/a.md
end
`,
      repo,
    )
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const key = "s1/wt-feature-a"
    const wtPath = join(runDir, "worktrees", "feature-a")
    const branch = `macro-worktree/${runId}/feature-a`
    expect(existsSync(join(wtPath, ".git"))).toBe(true)
    expect(git(repo, "branch", "--list", branch)).toContain(branch)
    expect(state.retainedWorktrees?.[key]).toEqual(
      expect.objectContaining({ key, path: wtPath, branch, reason: "retain" }),
    )
    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.retainedWorktrees).toEqual([
      expect.objectContaining({ key, path: wtPath, branch, reason: "retain" }),
    ])
    expect(formatSnapshot(snapshot)).toContain(`worktree ${wtPath} ${branch} retain`)
    const events = logEvents(runDir)
    const retained = events.filter((entry) => entry.event === "worktree_retained")
    expect(retained).toHaveLength(1)
    expect(retained[0]).toEqual(
      expect.objectContaining({ lane: key, path: wtPath, reason: "retain" }),
    )
    expect(
      events.some((entry) => entry.event === "lane_cleanup_pending" && entry.lane === key),
    ).toBe(false)
    const instance = state.instances.find((candidate) => candidate.id === "s2@wt-feature-a")
    expect(instance?.foreachs?.[0]).toEqual(
      expect.objectContaining({ name: "feature-a", retain: true, retainedReason: "retain" }),
    )
  })

  test("a worktree retained for a dirty tree is not removed after the tree is cleaned while the run ticks", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro wt-retained-clean
worktree feature-a
  step implement tasks/a.md
end
step audit tasks/a.md
`,
      repo,
    )
    const key = "s1/wt-feature-a"
    const wtPath = join(runDir, "worktrees", "feature-a")
    const branch = laneBranch(runId, key)
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        writeFileSync(join(context.directory, "left-behind.txt"), "dirty\n")
        return { status: "ok", summary: "ok" }
      }
      return null
    }
    // The first tick dispatches the implement step; the second settles it and
    // retains the dirty worktree while the withheld audit keeps the run ticking.
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect(existsSync(join(wtPath, ".git"))).toBe(true)
    const retained = logEvents(runDir).filter((entry) => entry.event === "worktree_retained")
    expect(retained).toHaveLength(1)
    expect(retained[0]?.reason).toBe("dirty")
    // The operator cleans the retained tree and commits inspection work in it
    // while the run is still running.
    rmSync(join(wtPath, "left-behind.txt"))
    commitFile(wtPath, "operator-inspection.txt", "inspection\n")
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(existsSync(join(wtPath, ".git"))).toBe(true)
    expect(git(repo, "branch", "--list", branch)).toContain(branch)
    expect(
      logEvents(runDir).some((entry) => entry.event === "lane_removed" && entry.lane === key),
    ).toBe(false)
    // The retained worktree's operator commit is not folded into the run repository.
    expect(git(repo, "log", "--format=%s").split("\n")).not.toContain(
      "add operator-inspection.txt",
    )
    expect(existsSync(join(repo, "operator-inspection.txt"))).toBe(false)
    expect(
      logEvents(runDir).some(
        (entry) => entry.event === "fold" && entry.lane === key && Number(entry.commits) > 0,
      ),
    ).toBe(false)
  })

  test("a dirty worktree tree retains with reason dirty", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro wt-dirty
worktree feature-a
  step implement tasks/a.md
end
`,
      repo,
    )
    child.reply = (context) => {
      writeFileSync(join(context.directory, "left-behind.txt"), "dirty\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const events = logEvents(runDir)
    const retained = events.filter((entry) => entry.event === "worktree_retained")
    expect(retained).toHaveLength(1)
    expect(retained[0]?.reason).toBe("dirty")
    expect(retained[0]?.lane).toBe("s1/wt-feature-a")
    expect(existsSync(join(runDir, "worktrees", "feature-a", ".git"))).toBe(true)
    expect(
      events.some(
        (entry) => entry.event === "lane_cleanup_pending" && entry.lane === "s1/wt-feature-a",
      ),
    ).toBe(false)
  })

  test("an abandoned instance retains with reason abandoned", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child, clock } = await boot(
      `macro wt-abandoned
worktree feature-a
  step implement tasks/a.md
end
`,
      repo,
    )
    child.reply = () => null
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s2@wt-feature-a"].status).toBe("abandoned")
    const retained = logEvents(runDir).filter((entry) => entry.event === "worktree_retained")
    expect(retained).toHaveLength(1)
    expect(retained[0]?.reason).toBe("abandoned")
    expect(retained[0]?.lane).toBe("s1/wt-feature-a")
    expect(existsSync(join(runDir, "worktrees", "feature-a", ".git"))).toBe(true)
  })

  test("a failed settle-time fold retains with reason fold_failed", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro wt-fold-failed
worktree feature-a
  step implement tasks/a.md
  step commit on_error stop
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "out.txt", "lane\n")
      if (verb === "commit") writeFileSync(join(repo, "out.txt"), "operator work\n")
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.steps["s3@wt-feature-a"].foldStatus).toBe("failed")
    const events = logEvents(runDir)
    const retained = events.filter((entry) => entry.event === "worktree_retained")
    expect(retained).toHaveLength(1)
    expect(retained[0]?.reason).toBe("fold_failed")
    expect(retained[0]?.lane).toBe("s1/wt-feature-a")
    expect(existsSync(join(runDir, "worktrees", "feature-a", ".git"))).toBe(true)
    expect(
      events.some(
        (entry) => entry.event === "lane_cleanup_pending" && entry.lane === "s1/wt-feature-a",
      ),
    ).toBe(false)
  })

  test("a skipped folding step with unintegrated commits retains with reason skipped_fold", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro wt-skipped-fold
worktree feature-a
  step implement tasks/a.md
  step commit on_error skip
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "unfolded.txt", "x\n")
      if (verb === "commit") return { status: "failed", summary: "commit failed" }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const key = "s1/wt-feature-a"
    expect(state.steps["s3@wt-feature-a"].status).toBe("skipped")
    expect(existsSync(join(runDir, "worktrees", "feature-a", ".git"))).toBe(true)
    expect(git(repo, "branch", "--list", laneBranch(runId, key))).toContain(laneBranch(runId, key))
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).not.toContain("add unfolded.txt")
    const retained = logEvents(runDir).filter((entry) => entry.event === "worktree_retained")
    expect(retained).toHaveLength(1)
    expect(retained[0]?.reason).toBe("skipped_fold")
    expect(retained[0]?.lane).toBe(key)
  })

  test("a worktree whose removal fails logs lane_remove_failed and cleanup pending with the worktrees path", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child } = await boot(
      `macro wt-remove-fail
worktree feature-a
  step implement tasks/a.md
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const key = "s1/wt-feature-a"
    const wtPath = join(runDir, "worktrees", "feature-a")
    expect(existsSync(join(wtPath, ".git"))).toBe(true)
    git(repo, "worktree", "lock", wtPath)
    settle(runDir, child, "s2@wt-feature-a")
    await tick(runDir, deps)
    const events = logEvents(runDir)
    const failed = events.find((entry) => entry.event === "lane_remove_failed")
    expect(failed?.lane).toBe(key)
    expect(failed?.path).toBe(wtPath)
    const pending = events.find((entry) => entry.event === "lane_cleanup_pending")
    expect(pending?.lane).toBe(key)
    expect(pending?.path).toBe(wtPath)
    expect(pending?.reason).toBe("removal_failed")
    expect(String(pending?.path)).not.toContain(join(runDir, "lanes"))
    expect(laneBranch(runId, key)).toBe(`macro-worktree/${runId}/feature-a`)
  })

  test("a retained worktree block containing a do keeps name, retain, and reason on every member including spliced iterations", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps } = await boot(
      `macro wt-do-retain
worktree feature-a retain
  do tasks(status=open) as task
    step implement $task
  until no_work_left
end
`,
      repo,
    )
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.retainedWorktrees?.["s1/wt-feature-a"]?.reason).toBe("retain")
    const spliced = state.instances.filter((instance) => instance.doIteration !== undefined)
    expect(spliced).toHaveLength(2)
    expect(spliced.map((instance) => instance.lane).sort()).toEqual([
      "s1/wt-feature-a/s2/w1",
      "s1/wt-feature-a/s2/w2",
    ])
    for (const instance of state.instances) {
      const frame = instance.foreachs?.find((candidate) => candidate.kind === "worktree")
      expect(frame).toEqual(
        expect.objectContaining({ name: "feature-a", retain: true, retainedReason: "retain" }),
      )
    }
    const retained = logEvents(runDir).filter((entry) => entry.event === "worktree_retained")
    expect(retained).toHaveLength(1)
    expect(retained[0]?.reason).toBe("retain")
  })

  test("a clean completed worktree settles folds, pushes, and removes its local and remote branch", async () => {
    const repo = tempRepo(tree(["a"]))
    const bare = bareRemote()
    git(repo, "remote", "add", "origin", bare)
    const { runDir, runId, deps, child } = await boot(
      `macro wt-push
worktree feature-a
  step implement tasks/a.md
  step commit
  step review tasks/a.md
end
`,
      repo,
    )
    const runBranch = git(repo, "rev-parse", "--abbrev-ref", "HEAD")
    let reviewSawFoldedCommit = false
    let reviewSawPush = false
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "one.txt", "1\n")
      if (verb === "review") {
        reviewSawFoldedCommit = git(repo, "log", "--format=%s", "HEAD").split("\n").includes("add one.txt")
        reviewSawPush = logEvents(runDir).some(
          (entry) => entry.event === "pushed" && entry.branch === runBranch,
        )
        commitFile(context.directory, "two.txt", "2\n")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(reviewSawFoldedCommit).toBe(true)
    expect(reviewSawPush).toBe(true)
    const subjects = git(repo, "log", "--format=%s", "HEAD").split("\n")
    expect(subjects).toContain("add one.txt")
    expect(subjects).toContain("add two.txt")
    const pushed = logEvents(runDir).filter((entry) => entry.event === "pushed")
    expect(pushed.length).toBeGreaterThanOrEqual(2)
    const key = "s1/wt-feature-a"
    const wtPath = join(runDir, "worktrees", "feature-a")
    expect(existsSync(wtPath)).toBe(false)
    expect(git(repo, "branch", "--list", laneBranch(runId, key))).toBe("")
    const remoteRefs = git(bare, "for-each-ref", "--format=%(refname)")
    expect(remoteRefs).not.toContain(laneBranch(runId, key))
    expect(remoteRefs).toContain(`refs/heads/${runBranch}`)
  })

  test("resuming a settle-time fold failure clears fold_failed and a later successful fold removes the worktree", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child, clock } = await boot(
      `macro wt-fold-failed-resume
worktree feature-a
  step implement tasks/a.md
  step commit on_error stop
end
`,
      repo,
    )
    let dirtied = false
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "out.txt", "lane\n")
      if (verb === "commit" && !dirtied) {
        dirtied = true
        writeFileSync(join(repo, "out.txt"), "operator work\n")
      }
      return { status: "ok", summary: "ok" }
    }
    let state = await drive(runDir, deps)
    const key = "s1/wt-feature-a"
    const wtPath = join(runDir, "worktrees", "feature-a")
    const branch = laneBranch(runId, key)
    expect(state.run.status).toBe("stopped")
    expect(state.steps["s3@wt-feature-a"].foldStatus).toBe("failed")
    expect(state.retainedWorktrees?.[key]?.reason).toBe("fold_failed")
    expect(existsSync(join(wtPath, ".git"))).toBe(true)
    expect(formatSnapshot(snapshotOf(state, runDir, clock.now()))).toContain(
      `worktree ${wtPath} ${branch} fold_failed`,
    )

    // The operator clears the dirty fold target and resumes the stopped run.
    rmSync(join(repo, "out.txt"))
    const service = makeService(deps, repo)
    const resumed = await service.resume({ run: runId })
    expect(resumed.ok).toBe(true)
    state = readState(runDir) as RunState
    expect(state.retainedWorktrees?.[key]).toBeUndefined()
    expect(formatSnapshot(snapshotOf(state, runDir, clock.now()))).not.toContain("fold_failed")

    state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.retainedWorktrees).toBeUndefined()
    expect(existsSync(join(wtPath, ".git"))).toBe(false)
    expect(git(repo, "branch", "--list", branch)).toBe("")
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add out.txt")
    expect(formatSnapshot(snapshotOf(state, runDir, clock.now()))).not.toContain("fold_failed")
  })

  test("a retain retention not tied to a terminal lane fold survives resume", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child, clock } = await boot(
      `macro wt-retain-resume
worktree feature-a retain
  step implement tasks/a.md
end
step review tasks/a.md
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "review") return null
      return { status: "ok", summary: "ok" }
    }
    const key = "s1/wt-feature-a"
    const wtPath = join(runDir, "worktrees", "feature-a")
    let state = readState(runDir) as RunState
    for (let i = 0; i < 10 && state.retainedWorktrees?.[key] === undefined; i++) {
      await tick(runDir, deps)
      state = readState(runDir) as RunState
    }
    expect(state.retainedWorktrees?.[key]?.reason).toBe("retain")
    expect(existsSync(join(wtPath, ".git"))).toBe(true)

    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    const service = makeService(deps, repo)
    const resumed = await service.resume({ run: runId })
    expect(resumed.ok).toBe(true)
    state = readState(runDir) as RunState
    expect(state.laneFolds?.[key]?.terminal).toBeUndefined()
    expect(state.retainedWorktrees?.[key]?.reason).toBe("retain")
    expect(existsSync(join(wtPath, ".git"))).toBe(true)
    expect(formatSnapshot(snapshotOf(state, runDir, clock.now()))).toContain(
      `worktree ${wtPath} ${laneBranch(runId, key)} retain`,
    )
  })
})

describe("worktree failures", () => {
  test("a git worktree creation failure fails the first instance with lane_failed and applies on_error", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro wt-create-fail
worktree feature-a
  step implement tasks/a.md on_error skip
  step audit tasks/a.md on_error skip
end
`,
      repo,
    )
    const wtPath = join(runDir, "worktrees", "feature-a")
    mkdirSync(wtPath, { recursive: true })
    writeFileSync(join(wtPath, "stale.txt"), "stale\n")
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(child.dispatches).toHaveLength(0)
    expect(state.steps["s2@wt-feature-a"].status).toBe("skipped")
    expect(state.steps["s3@wt-feature-a"].status).toBe("skipped")
    const events = logEvents(runDir)
    const failed = events.find((entry) => entry.event === "lane_failed")
    expect(failed?.lane).toBe("s1/wt-feature-a")
    expect(String(failed?.error)).toContain("git worktree add failed")
  })

  test("a non-git repository refuses worktree creation with a failed first instance", async () => {
    const repo = plainRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro wt-nongit
worktree feature-a
  step implement tasks/a.md on_error skip
end
`,
      repo,
    )
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(child.dispatches).toHaveLength(0)
    expect(state.steps["s2@wt-feature-a"].status).toBe("skipped")
    const failed = logEvents(runDir).find((entry) => entry.event === "lane_failed")
    expect(failed?.lane).toBe("s1/wt-feature-a")
    expect(existsSync(join(runDir, "worktrees"))).toBe(false)
  })

  test("a run with lanesDisabled refuses worktree creation instead of dispatching in the repo", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro wt-disabled
worktree feature-a
  step implement tasks/a.md on_error skip
end
`,
      repo,
    )
    const raw = JSON.parse(readFileSync(statePath(runDir), "utf8")) as Record<string, unknown>
    ;(raw.run as Record<string, unknown>).lanesDisabled = true
    writeJsonAtomic(statePath(runDir), raw)
    withhold(child)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(0)
    expect(state.steps["s2@wt-feature-a"].status).toBe("skipped")
    expect(logEvents(runDir).some((entry) => entry.event === "lane_failed")).toBe(true)
  })

  test("a worktree fold conflict dispatches the existing resolver", async () => {
    const repo = tempRepo(tree(["a"]))
    writeFileSync(join(repo, "conflict.txt"), "base\n")
    git(repo, "add", "conflict.txt")
    git(repo, "commit", "-qm", "base conflict")
    const { runDir, runId, deps, child } = await boot(
      `macro wt-conflict
worktree feature-a
  step implement tasks/a.md
  step commit on_error stop
end
`,
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) {
        writeFileSync(join(context.directory, "conflict.txt"), "resolved\n")
        git(context.directory, "add", "conflict.txt")
        execFileSync("git", ["-c", "core.editor=true", "cherry-pick", "--continue"], {
          cwd: context.directory,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        })
        return { status: "ok", summary: "resolved conflict" }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "conflict.txt", "lane\n")
      if (verb === "commit") {
        writeFileSync(join(repo, "conflict.txt"), "target\n")
        git(repo, "add", "conflict.txt")
        git(repo, "commit", "-qm", "target conflict")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.steps["s3@wt-feature-a"].foldResolver?.status).toBe("resolved")
    const resolver = child.dispatches.find((dispatch) => dispatch.stepId.endsWith(".fold-resolver"))
    expect(resolver?.directory).toBe(repo)
    expect(resolver?.text).toContain(laneBranch(runId, "s1/wt-feature-a"))
    expect(
      logEvents(runDir).some((entry) => entry.event === "fold_resolver_dispatched"),
    ).toBe(true)
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("resolved\n")
  })

  test("a failed worktree completion fold retries and marks only that worktree lane terminal", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, clock, deps, child } = await boot(
      `macro wt-fold-retry
worktree feature-a
  step implement tasks/a.md
end
`,
      repo,
    )
    child.reply = (context) => {
      commitFile(context.directory, "out.txt", "lane\n")
      writeFileSync(join(repo, "out.txt"), "operator work\n")
      return { status: "ok", summary: "ok" }
    }
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    const key = "s1/wt-feature-a"
    expect(state.run.status).toBe("running")
    expect(state.laneFolds?.[key]?.failures).toBe(1)
    expect(state.laneFolds?.[key]?.foldStatus).toBeUndefined()
    clock.advance(31_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.laneFolds?.[key]?.failures).toBe(2)
    expect(state.laneFolds?.[key]?.foldStatus).toBeUndefined()
    clock.advance(61_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    // The superseding decision is
    // tasks/archive/macro-loop_lane-fold-resolver-and-isolation.md: a terminal
    // worktree completion-fold failure is per-lane, not a run-wide stop.
    expect(state.run.status).toBe("failed")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.run.result).toContain(key)
    const fold = state.laneFolds?.[key]
    expect(fold?.terminal).toBe(true)
    expect(fold?.errorClass).toBe("dirty-target")
    expect(fold?.foldStatus).toBe("failed")
    expect(fold?.foldErrorClass).toBe("dirty-target")
    expect(fold?.summary).toBeTruthy()
    expect(state.retainedWorktrees?.[key]?.reason).toBe("fold_failed")
    const events = logEvents(runDir)
    expect(events.filter((entry) => entry.event === "lane_fold_failed")).toHaveLength(3)
    expect(events.some((entry) => entry.event === "lane_fold_escalated")).toBe(true)
    const retained = events.filter((entry) => entry.event === "worktree_retained")
    expect(retained).toHaveLength(1)
    expect(retained[0]?.reason).toBe("fold_failed")
    expect(retained[0]?.lane).toBe(key)
  })
})

describe("completion fold resolver and per-lane failure isolation", () => {
  /** Resolve conflict.txt in a target worktree and finish the paused cherry-pick. */
  function resolveConflict(directory: string, content = "resolved\n"): void {
    writeFileSync(join(directory, "conflict.txt"), content)
    git(directory, "add", "conflict.txt")
    execFileSync("git", ["-c", "core.editor=true", "cherry-pick", "--continue"], {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
  }

  function seedConflictBase(repo: string): void {
    writeFileSync(join(repo, "conflict.txt"), "base\n")
    git(repo, "add", "conflict.txt")
    git(repo, "commit", "-qm", "base conflict")
  }

  function stepEventsFor(runDir: string, stepId: string, event: string): number {
    return logEvents(runDir).filter((entry) => entry.event === event && entry.step === stepId).length
  }

  function stepFields(state: RunState, stepId: string) {
    const record = state.steps[stepId]
    return {
      status: record?.status,
      owedAction: record?.owedAction,
      settledActionApplied: record?.settledActionApplied,
      foldResolver: record?.foldResolver,
    }
  }

  async function driveWithClock(
    runDir: string,
    deps: ReturnType<typeof makeDeps>,
    clock: FakeClock,
    limit = 60,
  ): Promise<RunState> {
    let state = readState(runDir) as RunState
    for (let i = 0; i < limit; i++) {
      if (
        state.run.status === "done" ||
        state.run.status === "stopped" ||
        state.run.status === "failed"
      ) {
        return state
      }
      if (state.run.status === "awaiting_operator" || state.run.status === "paused") return state
      await tick(runDir, deps)
      clock.advance(60_000)
      state = readState(runDir) as RunState
    }
    return state
  }

  async function tickUntil(
    runDir: string,
    deps: ReturnType<typeof makeDeps>,
    clock: FakeClock | null,
    predicate: (state: RunState) => boolean,
    limit = 60,
  ): Promise<RunState> {
    let state = readState(runDir) as RunState
    for (let i = 0; i < limit; i++) {
      if (predicate(state)) return state
      await tick(runDir, deps)
      if (clock !== null) clock.advance(60_000)
      state = readState(runDir) as RunState
    }
    return state
  }

  test("a resolved completion-fold conflict folds, pushes, clears the lane fold state, and does not re-pick", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const bare = bareRemote()
    git(repo, "remote", "add", "origin", bare)
    seedConflictBase(repo)
    const { runDir, runId, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) {
        expect(context.directory).toBe(repo)
        resolveConflict(context.directory, "resolved\n")
        return { status: "ok", summary: "resolved completion conflict", tokens: 55 }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        const file = itemFile(context.text) ?? ""
        const id = file.replace(/^tasks\//, "").replace(/\.md$/, "")
        commitFile(context.directory, "conflict.txt", id === "a" ? "lane1\n" : "lane2\n")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.run.result).toBe("done")
    expect(state.laneFolds).toBeUndefined()
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("resolved\n")
    expect(git(repo, "status", "--porcelain")).toBe("")
    const subjects = git(repo, "log", "--format=%s", "HEAD").split("\n")
    expect(subjects.filter((subject) => subject === "add conflict.txt")).toHaveLength(2)
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(false)
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t2"), ".git"))).toBe(false)
    const resolverDispatches = child.dispatches.filter((dispatch) =>
      dispatch.stepId.endsWith(".fold-resolver"),
    )
    expect(resolverDispatches).toHaveLength(1)
    const resolverDispatch = resolverDispatches[0]!
    expect(resolverDispatch.text).toContain("Conflicting files:")
    expect(resolverDispatch.text).toContain("- conflict.txt")
    expect(resolverDispatch.text).toContain("Target branch:")
    expect(resolverDispatch.text).toContain(`Lane branch: ${laneBranch(runId, "s1/t2")}`)
    expect(resolverDispatch.text).toContain("Step id: s2@t2.fold-resolver")
    expect(resolverDispatch.text).toContain(
      `write the file ${mailboxPath(runDir, "s2@t2.fold-resolver")}`,
    )
    const events = logEvents(runDir)
    expect(
      events.some(
        (entry) =>
          entry.event === "fold_resolver_dispatched" &&
          entry.lane === "s1/t2" &&
          entry.step === "s2@t2",
      ),
    ).toBe(true)
    expect(
      events.some(
        (entry) =>
          entry.event === "fold_resolver_resolved" &&
          entry.lane === "s1/t2" &&
          entry.tokens === 55,
      ),
    ).toBe(true)
    expect(
      events.some(
        (entry) =>
          entry.event === "fold" &&
          entry.lane === "s1/t2" &&
          entry.resolved === true &&
          entry.target === state.run.repo,
      ),
    ).toBe(true)
    expect(events.some((entry) => entry.event === "done" && entry.result === "done")).toBe(true)
    expect(state.lanePushes?.["s1/t2"]?.pushed).toBe(true)
    const branch = git(repo, "rev-parse", "--abbrev-ref", "HEAD")
    expect(git(bare, "rev-parse", `refs/heads/${branch}`)).toBe(git(repo, "rev-parse", "HEAD"))
    expect(git(bare, "log", "--format=%s", branch).split("\n")).toContain("add conflict.txt")
  })

  test("a completion-fold resolver's macro_return is accepted from the resolver mailbox and completes the fold", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    seedConflictBase(repo)
    const { runDir, clock, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) return null
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        const file = itemFile(context.text) ?? ""
        const id = file.replace(/^tasks\//, "").replace(/\.md$/, "")
        commitFile(context.directory, "conflict.txt", id === "a" ? "lane1\n" : "lane2\n")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await tickUntil(
      runDir,
      deps,
      null,
      (candidate) => candidate.laneFolds?.["s1/t2"]?.resolver?.status === "pending",
    )
    const resolver = state.laneFolds?.["s1/t2"]?.resolver
    expect(resolver?.status).toBe("pending")
    const sessionID = resolver!.sessionID as string
    const service = makeService(deps, repo)
    const target = findReturnTarget(repo, service, sessionID)
    expect(target).toEqual({
      runDir,
      step: "s2@t2.fold-resolver",
      returnPath: mailboxPath(runDir, "s2@t2.fold-resolver"),
    })
    const index = JSON.parse(readFileSync(join(runDir, "sessions.json"), "utf8")) as Record<
      string,
      { runDir: string; step: string }
    >
    expect(index[sessionID]).toEqual({ runDir, step: "s2@t2.fold-resolver" })
    const roots: MacroRoots = {
      user: join(repo, "macro-roots", "user"),
      repo: join(repo, ".opencode", "macros"),
      shipped: join(repo, "shipped"),
    }
    const tool = macroTools({
      service,
      roots,
      baseDir: repo,
      repo,
      repoIsGit: true,
      by: "tester",
      findReturnTarget: (id) => findReturnTarget(repo, service, id),
      now: () => clock.now(),
    }).find((candidate) => candidate.name === "macro_return")
    if (!tool) throw new Error("no macro_return tool")

    const text = await tool.execute(
      { status: "ok", summary: "resolved completion conflict" },
      sessionID,
    )

    expect(text).toBe("recorded the return for s2@t2.fold-resolver")
    const returned = JSON.parse(readFileSync(target!.returnPath, "utf8")) as Record<string, unknown>
    expect(returned).toMatchObject({
      step: "s2@t2.fold-resolver",
      session: sessionID,
      status: "ok",
      summary: "resolved completion conflict",
    })
    resolveConflict(repo, "resolved\n")
    const final = await drive(runDir, deps)
    expect(final.run.status).toBe("done")
    expect(final.run.result).toBe("done")
    expect(final.laneFolds).toBeUndefined()
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("resolved\n")
    const cleared = JSON.parse(readFileSync(join(runDir, "sessions.json"), "utf8")) as Record<
      string,
      unknown
    >
    expect(cleared[sessionID]).toBeUndefined()
  })

  test("a no-folding-step completion fold holds its resolver on laneFolds, waits other folds, and leaves step records untouched", async () => {
    const repo = tempRepo(tree(["a", "b", "c"]))
    seedConflictBase(repo)
    const { runDir, deps, child } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 3
  step implement $task
end
`,
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) return null
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        const file = itemFile(context.text) ?? ""
        const id = file.replace(/^tasks\//, "").replace(/\.md$/, "")
        if (id === "c") commitFile(context.directory, "lane3.txt", "lane three\n")
        else commitFile(context.directory, "conflict.txt", id === "a" ? "lane1\n" : "lane2\n")
      }
      return { status: "ok", summary: "ok" }
    }
    let state = await tickUntil(
      runDir,
      deps,
      null,
      (candidate) => candidate.laneFolds?.["s1/t2"]?.resolver?.status === "pending",
    )
    const resolver = state.laneFolds?.["s1/t2"]?.resolver
    expect(resolver?.status).toBe("pending")
    expect(resolver?.step).toBe("s2@t2")
    expect(resolver?.resolverStep).toBe("s2@t2.fold-resolver")
    expect(resolver?.target).toBe(repo)
    // No folding step exists, so the lane's own fold entry carries the resolver.
    expect(state.steps["s2@t2"].foldResolver).toBeUndefined()
    expect(state.steps["s2@t2"].status).toBe("done")
    // Another fold into the same target waits while the resolver is pending.
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t3"), ".git"))).toBe(true)
    expect(existsSync(join(repo, "lane3.txt"))).toBe(false)
    expect(state.laneFolds?.["s1/t3"]).toBeUndefined()
    // The cherry-pick stays paused in the target.
    expect(existsSync(join(repo, ".git", "CHERRY_PICK_HEAD"))).toBe(true)
    expect(git(repo, "diff", "--name-only", "--diff-filter=U")).toContain("conflict.txt")
    const stepIds = state.instances.map((instance) => instance.id)
    const beforeFields = Object.fromEntries(
      stepIds.map((id) => [id, stepFields(state, id)]),
    )
    const beforeEvents = Object.fromEntries(
      stepIds.map((id) => [
        id,
        {
          verified: stepEventsFor(runDir, id, "verified"),
          done: stepEventsFor(runDir, id, "done"),
        },
      ]),
    )
    // The next tick while pending neither re-calls foldLane nor aborts the pick.
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.laneFolds?.["s1/t2"]?.resolver?.status).toBe("pending")
    expect(existsSync(join(repo, ".git", "CHERRY_PICK_HEAD"))).toBe(true)
    expect(existsSync(join(repo, "lane3.txt"))).toBe(false)
    expect(
      logEvents(runDir).filter(
        (entry) => entry.event === "fold_resolver_dispatched" && entry.lane === "s1/t2",
      ),
    ).toHaveLength(1)
    expect(
      logEvents(runDir).filter(
        (entry) => entry.event === "fold_resolver_dispatched" && entry.lane === "s1/t3",
      ),
    ).toHaveLength(0)
    for (const id of stepIds) {
      expect(stepFields(state, id)).toEqual(beforeFields[id])
      expect(stepEventsFor(runDir, id, "verified")).toBe(beforeEvents[id].verified)
      expect(stepEventsFor(runDir, id, "done")).toBe(beforeEvents[id].done)
    }

    resolveConflict(repo, "resolved\n")
    writeJsonAtomic(mailboxPath(runDir, resolver!.resolverStep), {
      step: resolver!.resolverStep,
      session: resolver!.sessionID,
      status: "ok",
      summary: "resolved after wait",
      tokens: 77,
      artifacts: [],
    })
    state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.run.result).toBe("done")
    expect(state.laneFolds).toBeUndefined()
    expect(readFileSync(join(repo, "conflict.txt"), "utf8")).toBe("resolved\n")
    expect(readFileSync(join(repo, "lane3.txt"), "utf8")).toBe("lane three\n")
    const subjects = git(repo, "log", "--format=%s", "HEAD").split("\n")
    expect(subjects.filter((subject) => subject === "add conflict.txt")).toHaveLength(2)
    expect(subjects).toContain("add lane3.txt")
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(false)
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t2"), ".git"))).toBe(false)
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t3"), ".git"))).toBe(false)
    for (const id of stepIds) {
      expect(stepFields(state, id)).toEqual(beforeFields[id])
      expect(stepEventsFor(runDir, id, "verified")).toBe(beforeEvents[id].verified)
      expect(stepEventsFor(runDir, id, "done")).toBe(beforeEvents[id].done)
    }
  })

  test("a failed no-folding-step completion resolver marks only that lane terminal and leaves every step record untouched", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    seedConflictBase(repo)
    const { runDir, deps, child, clock } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) {
        return { status: "failed", summary: "cannot resolve" }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") {
        const file = itemFile(context.text) ?? ""
        const id = file.replace(/^tasks\//, "").replace(/\.md$/, "")
        commitFile(context.directory, "conflict.txt", id === "a" ? "lane1\n" : "lane2\n")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await driveWithClock(runDir, deps, clock)
    expect(state.run.status).toBe("failed")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.run.result).toContain("s1/t2")
    const fold = state.laneFolds?.["s1/t2"]
    expect(fold?.terminal).toBe(true)
    expect(fold?.failures).toBe(3)
    expect(fold?.step).toBeUndefined()
    expect(fold?.errorClass).toBe("conflict")
    expect(fold?.foldStatus).toBe("failed")
    expect(fold?.foldErrorClass).toBe("conflict")
    expect(fold?.summary).toContain("cannot resolve")
    // No folding step exists, so every step record stays untouched.
    for (const instance of state.instances) {
      const record = state.steps[instance.id]
      expect(record.foldResolver).toBeUndefined()
      expect(record.foldStatus).toBeUndefined()
    }
    expect(state.steps["s2@t2"].status).toBe("done")
    expect(state.steps["s2@t2"].owedAction).toBeUndefined()
    expect(state.steps["s2@t2"].settledActionApplied).toBe(true)
    const events = logEvents(runDir)
    expect(stepEventsFor(runDir, "s2@t2", "verified")).toBe(1)
    expect(stepEventsFor(runDir, "s2@t2", "done")).toBe(1)
    expect(
      events.filter((entry) => entry.event === "fold_resolver_dispatched" && entry.lane === "s1/t2"),
    ).toHaveLength(3)
    expect(events.filter((entry) => entry.event === "lane_fold_failed" && entry.lane === "s1/t2")).toHaveLength(3)
    expect(events.filter((entry) => entry.event === "lane_fold_escalated" && entry.lane === "s1/t2")).toHaveLength(1)
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(false)
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t2"), ".git"))).toBe(true)
  })

  test("a completion-fold resolver failure on a folding lane spends the three-attempt budget and retains only that lane", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    seedConflictBase(repo)
    const { runDir, runId, deps, child, clock } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
  step commit $task on_error stop
  step custom extra $task on_error stop
end
`,
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) {
        return { status: "failed", summary: "cannot resolve" }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      const file = itemFile(context.text) ?? ""
      const id = file.replace(/^tasks\//, "").replace(/\.md$/, "")
      if (verb === "implement") commitFile(context.directory, `${id}.txt`, `${id}\n`)
      if (verb === "custom") {
        commitFile(context.directory, "conflict.txt", id === "a" ? "laneA\n" : "laneB\n")
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await driveWithClock(runDir, deps, clock)
    expect(state.run.status).toBe("failed")
    expect(state.run.status).not.toBe("stopped")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.run.result).toContain("s1/t2")
    const fold = state.laneFolds?.["s1/t2"]
    expect(fold?.terminal).toBe(true)
    expect(fold?.step).toBe("s3@t2")
    expect(fold?.failures).toBe(3)
    expect(fold?.errorClass).toBe("conflict")
    expect(fold?.foldStatus).toBe("failed")
    expect(fold?.foldErrorClass).toBe("conflict")
    expect(fold?.summary).toContain("cannot resolve")
    const folding = state.steps["s3@t2"]
    expect(folding.foldStatus).toBe("failed")
    expect(folding.foldErrorClass).toBe("conflict")
    expect(folding.summary).toContain("cannot resolve")
    expect(folding.status).toBe("done")
    const events = logEvents(runDir)
    expect(
      events.filter((entry) => entry.event === "fold_resolver_dispatched" && entry.lane === "s1/t2"),
    ).toHaveLength(3)
    expect(events.filter((entry) => entry.event === "lane_fold_failed" && entry.lane === "s1/t2")).toHaveLength(3)
    expect(events.filter((entry) => entry.event === "lane_fold_escalated" && entry.lane === "s1/t2")).toHaveLength(1)
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t2"), ".git"))).toBe(true)
    expect(git(repo, "branch", "--list", laneBranch(runId, "s1/t2"))).not.toBe("")
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(false)
  })

  test("a completion-fold failure never applies the folding step's on_error policy and leaves another lane's child dispatched", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    seedConflictBase(repo)
    const { runDir, deps, child, clock } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
  step commit $task on_error stop
  step custom extra $task on_error stop
end
`,
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) {
        return { status: "failed", summary: "cannot resolve" }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      const file = itemFile(context.text) ?? ""
      const id = file.replace(/^tasks\//, "").replace(/\.md$/, "")
      if (verb === "implement") {
        // The second lane's commit folds the conflicting target content into
        // the run repository before the first lane's completion fold runs.
        if (id === "b") commitFile(context.directory, "conflict.txt", "target\n")
        else commitFile(context.directory, `${id}.txt`, `${id}\n`)
      }
      if (verb === "custom" && context.stepId === "s4@t1") {
        commitFile(context.directory, "conflict.txt", "laneA\n")
        return { status: "ok", summary: "ok" }
      }
      if (verb === "custom" && context.stepId === "s4@t2") return null
      return { status: "ok", summary: "ok" }
    }
    let state = await tickUntil(
      runDir,
      deps,
      null,
      (candidate) => candidate.laneFolds?.["s1/t1"]?.failures === 1,
    )
    const childOfOther = dispatchOf(child, "s4@t2")?.sessionID
    expect(childOfOther).toBeDefined()
    expect(state.laneFolds?.["s1/t1"]?.failures).toBe(1)
    expect(state.laneFolds?.["s1/t1"]?.terminal).toBeUndefined()
    expect(state.steps["s3@t1"].foldStatus).not.toBe("failed")
    expect(state.steps["s4@t1"].status).toBe("done")
    expect(state.steps["s4@t2"].status).toBe("dispatched")
    expect(child.interrupted).not.toContain(childOfOther!)
    expect(state.run.status).toBe("running")
    expect(state.run.stopReason).toBeUndefined()

    clock.advance(60_000)
    state = await tickUntil(
      runDir,
      deps,
      null,
      (candidate) => candidate.laneFolds?.["s1/t1"]?.failures === 2,
    )
    expect(state.laneFolds?.["s1/t1"]?.failures).toBe(2)
    expect(state.laneFolds?.["s1/t1"]?.terminal).toBeUndefined()
    expect(state.steps["s3@t1"].foldStatus).not.toBe("failed")
    expect(state.steps["s4@t2"].status).toBe("dispatched")

    clock.advance(60_000)
    state = await tickUntil(
      runDir,
      deps,
      null,
      (candidate) => candidate.laneFolds?.["s1/t1"]?.terminal === true,
    )
    const fold = state.laneFolds?.["s1/t1"]
    expect(fold?.terminal).toBe(true)
    expect(fold?.errorClass).toBe("conflict")
    expect(fold?.summary).toContain("cannot resolve")
    expect(state.steps["s3@t1"].foldStatus).toBe("failed")
    expect(state.steps["s3@t1"].foldErrorClass).toBe("conflict")
    expect(state.steps["s4@t1"].status).toBe("done")
    expect(state.steps["s4@t1"].owedAction).toBeUndefined()
    expect(state.steps["s4@t2"].status).toBe("dispatched")
    expect(child.interrupted).not.toContain(childOfOther!)
    expect(child.archived.some((entry) => entry.sessionID === childOfOther)).toBe(false)
    expect(state.run.status).toBe("running")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.run.stopReason).not.toBe("on_error")
    expect(state.run.stopReason).not.toBe("lane_fold_failed")
  })

  test("one lane's terminal fold failure leaves another lane scheduling, settling, and folding to a failed run", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    seedConflictBase(repo)
    const { runDir, deps, child, clock } = await boot(
      `macro lanes
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    child.reply = (context) => {
      if (context.stepId.endsWith(".fold-resolver")) {
        return { status: "failed", summary: "cannot resolve" }
      }
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement" && context.stepId === "s2@t1") return null
      if (verb === "implement" && context.stepId === "s2@t2") {
        commitFile(context.directory, "conflict.txt", "laneB\n")
        return { status: "ok", summary: "ok" }
      }
      return { status: "ok", summary: "ok" }
    }
    // Both lane worktrees exist after the first tick; then the target gains a
    // conflicting change before the second lane's completion fold runs.
    await tick(runDir, deps)
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(true)
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t2"), ".git"))).toBe(true)
    commitFile(repo, "conflict.txt", "target\n")

    let state = await tickUntil(runDir, deps, clock, (candidate) => {
      return candidate.laneFolds?.["s1/t2"]?.terminal === true
    })
    expect(state.run.status).toBe("running")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.laneFolds?.["s1/t2"]?.terminal).toBe(true)
    const otherSession = dispatchOf(child, "s2@t1")?.sessionID
    expect(otherSession).toBeDefined()
    expect(state.steps["s2@t1"].status).toBe("dispatched")
    expect(child.interrupted).not.toContain(otherSession!)
    expect(child.archived.some((entry) => entry.sessionID === otherSession)).toBe(false)
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(true)

    // The other lane finishes its work and still folds into the target.
    const otherDir = laneWorktreePath(runDir, "s1/t1")
    commitFile(otherDir, "c.txt", "lane one\n")
    const dispatch = dispatchOf(child, "s2@t1")!
    writeJsonAtomic(mailboxPath(runDir, "s2@t1"), {
      step: "s2@t1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    state = await driveWithClock(runDir, deps, clock)
    expect(state.run.status).toBe("failed")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.run.result).toContain("s1/t2")
    expect(state.run.result).not.toBe("done")
    expect(existsSync(join(repo, "c.txt"))).toBe(true)
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add c.txt")
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(false)
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t2"), ".git"))).toBe(true)
    const done = logEvents(runDir).find(
      (entry) => entry.event === "done" && entry.step === undefined,
    )
    expect(done?.result).toBe(state.run.result)
  })

  test("resume of a failed run clears the terminal lane fold and its folding step, then retries and folds", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child, clock } = await boot(
      `macro lanes
foreach tasks(status=open) as task
  step implement $task
  step commit $task
  step custom extra $task
end
`,
      repo,
    )
    child.reply = (context) => {
      const verb = /Verb: (\w+)/.exec(context.text)?.[1]
      if (verb === "implement") commitFile(context.directory, "a.md", "work\n")
      if (verb === "custom") {
        writeFileSync(join(repo, "blocker.txt"), "staged\n")
        git(repo, "add", "blocker.txt")
        commitFile(context.directory, "b.txt", "b\n")
      }
      return { status: "ok", summary: "ok" }
    }
    let state = await driveWithClock(runDir, deps, clock)
    expect(state.run.status).toBe("failed")
    expect(state.laneFolds?.["s1/t1"]?.terminal).toBe(true)
    expect(state.steps["s3@t1"].foldStatus).toBe("failed")
    expect(state.steps["s3@t1"].foldErrorClass).toBe("dirty-target")
    expect(state.steps["s3@t1"].summary).toBeTruthy()

    // The operator clears the dirty fold target, then resumes the failed run.
    git(repo, "reset", "-q")
    rmSync(join(repo, "blocker.txt"))
    expect(git(repo, "status", "--porcelain")).toBe("")
    const service = makeService(deps, repo)
    const resumed = await service.resume({ run: runId })
    expect(resumed.ok).toBe(true)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    expect(state.run.result).toBe("done")
    expect(state.laneFolds).toBeUndefined()
    expect(state.steps["s3@t1"].foldStatus).toBe("folded")
    expect(state.steps["s3@t1"].foldErrorClass).toBeUndefined()
    expect(state.steps["s3@t1"].summary).toBeUndefined()
    expect(git(repo, "log", "--format=%s", "HEAD").split("\n")).toContain("add b.txt")
    expect(existsSync(join(laneWorktreePath(runDir, "s1/t1"), ".git"))).toBe(false)
  })

  test("resume of a failed worktree fold clears its fold_failed retention and re-retains on another terminal failure", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child, clock } = await boot(
      `macro wt-fold-retry
worktree feature-a
  step implement tasks/a.md
end
`,
      repo,
    )
    child.reply = (context) => {
      commitFile(context.directory, "out.txt", "lane\n")
      writeFileSync(join(repo, "out.txt"), "operator work\n")
      return { status: "ok", summary: "ok" }
    }
    let state = await driveWithClock(runDir, deps, clock)
    const key = "s1/wt-feature-a"
    expect(state.run.status).toBe("failed")
    expect(state.laneFolds?.[key]?.terminal).toBe(true)
    expect(state.retainedWorktrees?.[key]?.reason).toBe("fold_failed")
    expect(logEvents(runDir).filter((entry) => entry.event === "worktree_retained")).toHaveLength(1)

    const service = makeService(deps, repo)
    const resumed = await service.resume({ run: runId })
    expect(resumed.ok).toBe(true)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.laneFolds?.[key]?.failures).toBe(1)
    expect(state.laneFolds?.[key]?.terminal).toBeUndefined()
    expect(state.retainedWorktrees?.[key]).toBeUndefined()
    expect(existsSync(join(laneWorktreePath(runDir, key), ".git"))).toBe(true)
    expect(logEvents(runDir).filter((entry) => entry.event === "worktree_retained")).toHaveLength(1)

    clock.advance(60_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.laneFolds?.[key]?.failures).toBe(2)
    clock.advance(60_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("failed")
    expect(state.laneFolds?.[key]?.terminal).toBe(true)
    expect(state.laneFolds?.[key]?.foldStatus).toBe("failed")
    expect(state.laneFolds?.[key]?.foldErrorClass).toBe("dirty-target")
    expect(state.retainedWorktrees?.[key]?.reason).toBe("fold_failed")
    const retained = logEvents(runDir).filter((entry) => entry.event === "worktree_retained")
    expect(retained).toHaveLength(2)
    expect(retained[1]?.reason).toBe("fold_failed")
    expect(retained[1]?.lane).toBe(key)

    const snapshot = snapshotOf(state, runDir, clock.now())
    expect(snapshot.status).toBe("failed")
    expect(snapshot.folds?.some((fold) => fold.lane === key && fold.terminal === true)).toBe(true)
    expect(
      snapshot.retainedWorktrees?.some((worktree) => worktree.key === key && worktree.reason === "fold_failed"),
    ).toBe(true)
    expect(formatSnapshot(snapshot)).toContain(`fold ${key}`)
    expect(formatSnapshot(snapshot)).toContain("worktree ")
    const entry = entryOf({
      runDir,
      state,
      now: clock.now(),
      source: "disk",
      heartbeatAt: null,
      pid: null,
    })
    expect(entry.status).toBe("failed")
  })

  test("resume clears a retain retention tied to a terminal lane fold", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, runId, deps, child, clock } = await boot(
      `macro wt-retain-terminal
worktree feature-a retain
  step implement tasks/a.md
end
`,
      repo,
    )
    child.reply = (context) => {
      commitFile(context.directory, "out.txt", "lane\n")
      writeFileSync(join(repo, "out.txt"), "operator work\n")
      return { status: "ok", summary: "ok" }
    }
    let state = await driveWithClock(runDir, deps, clock)
    const key = "s1/wt-feature-a"
    expect(state.run.status).toBe("failed")
    expect(state.laneFolds?.[key]?.terminal).toBe(true)
    expect(state.retainedWorktrees?.[key]?.reason).toBe("retain")
    const service = makeService(deps, repo)
    const resumed = await service.resume({ run: runId })
    expect(resumed.ok).toBe(true)
    state = readState(runDir) as RunState
    expect(state.laneFolds?.[key]?.terminal).toBeUndefined()
    expect(state.laneFolds?.[key]?.failures).toBe(1)
    expect(state.retainedWorktrees?.[key]).toBeUndefined()
    expect(existsSync(join(laneWorktreePath(runDir, key), ".git"))).toBe(true)
  })
})


describe("resolved fold lockstep manifest verification", () => {
  const pluginJson = (name: string, version: string): string =>
    JSON.stringify({ name, version }, null, 2)
  const marketplaceJson = (entries: readonly (readonly [string, string])[]): string =>
    JSON.stringify(
      {
        name: "test-repo",
        plugins: entries.map(([name, version]) => ({ name, version })),
      },
      null,
      2,
    )

  /** Commit manifests as the pre-fold base, then one applied lane commit. */
  function resolvedRepo(manifests: Record<string, string>): {
    readonly repo: string
    readonly preHead: string
    readonly commit: string
  } {
    const repo = tempRepo(tree(["a"]))
    for (const [relative, content] of Object.entries(manifests)) {
      mkdirSync(join(repo, relative, ".."), { recursive: true })
      writeFileSync(join(repo, relative), content)
    }
    if (Object.keys(manifests).length > 0) {
      git(repo, "add", "-A")
      git(repo, "commit", "-qm", "base manifests")
    }
    const preHead = git(repo, "rev-parse", "HEAD")
    writeFileSync(join(repo, "resolved.txt"), "resolved\n")
    git(repo, "add", "resolved.txt")
    git(repo, "commit", "-qm", "lane change")
    const commit = git(repo, "rev-parse", "HEAD")
    return { repo, preHead, commit }
  }

  test("a resolved fold with mismatched manifest versions fails naming the drift", () => {
    const { repo, preHead, commit } = resolvedRepo({
      "plugins/alpha/.codex-plugin/plugin.json": pluginJson("alpha", "1.0.0"),
      "plugins/alpha/.claude-plugin/plugin.json": pluginJson("alpha", "1.0.1"),
      ".agents/plugins/marketplace.json": marketplaceJson([["alpha", "1.0.0"]]),
      ".claude-plugin/marketplace.json": marketplaceJson([["alpha", "1.0.0"]]),
    })
    const result = completeResolvedFold({ target: repo, commits: [commit], preHead })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("alpha")
    expect(result.error).toContain("plugins/alpha/.claude-plugin/plugin.json")
    expect(result.error).toContain("1.0.1")
    expect(result.error).toContain("1.0.0")
  })

  test("a resolved fold with consistent manifests for two plugins at different versions completes", () => {
    const { repo, preHead, commit } = resolvedRepo({
      "plugins/alpha/.codex-plugin/plugin.json": pluginJson("alpha", "1.2.3"),
      "plugins/alpha/.claude-plugin/plugin.json": pluginJson("alpha", "1.2.3"),
      "plugins/beta/.codex-plugin/plugin.json": pluginJson("beta", "4.5.6"),
      "plugins/beta/.claude-plugin/plugin.json": pluginJson("beta", "4.5.6"),
      ".agents/plugins/marketplace.json": marketplaceJson([
        ["alpha", "1.2.3"],
        ["beta", "4.5.6"],
      ]),
      ".claude-plugin/marketplace.json": marketplaceJson([
        ["alpha", "1.2.3"],
        ["beta", "4.5.6"],
      ]),
    })
    const result = completeResolvedFold({ target: repo, commits: [commit], preHead })
    expect(result).toEqual({ ok: true })
  })

  test("a resolved fold in a repo with no plugin or marketplace manifests completes", () => {
    const { repo, preHead, commit } = resolvedRepo({})
    const result = completeResolvedFold({ target: repo, commits: [commit], preHead })
    expect(result).toEqual({ ok: true })
  })

  test("a plugin missing from one lockstep surface fails naming the missing surface", () => {
    const { repo, preHead, commit } = resolvedRepo({
      "plugins/alpha/.codex-plugin/plugin.json": pluginJson("alpha", "1.2.3"),
      "plugins/alpha/.claude-plugin/plugin.json": pluginJson("alpha", "1.2.3"),
      ".agents/plugins/marketplace.json": marketplaceJson([["alpha", "1.2.3"]]),
      ".claude-plugin/marketplace.json": marketplaceJson([]),
    })
    const result = completeResolvedFold({ target: repo, commits: [commit], preHead })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("alpha")
    expect(result.error).toContain(".claude-plugin/marketplace.json")
  })

  test("a plugin missing a plugin manifest surface fails naming the missing surface", () => {
    const { repo, preHead, commit } = resolvedRepo({
      "plugins/alpha/.codex-plugin/plugin.json": pluginJson("alpha", "1.2.3"),
      ".agents/plugins/marketplace.json": marketplaceJson([["alpha", "1.2.3"]]),
      ".claude-plugin/marketplace.json": marketplaceJson([["alpha", "1.2.3"]]),
    })
    const result = completeResolvedFold({ target: repo, commits: [commit], preHead })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("alpha")
    expect(result.error).toContain("plugins/alpha/.claude-plugin/plugin.json")
  })

  test("a drifted resolved commit with an unstaged working-tree fix still fails on the committed drift", () => {
    const { repo, preHead, commit } = resolvedRepo({
      "plugins/alpha/.codex-plugin/plugin.json": pluginJson("alpha", "1.0.0"),
      "plugins/alpha/.claude-plugin/plugin.json": pluginJson("alpha", "1.0.1"),
      ".agents/plugins/marketplace.json": marketplaceJson([["alpha", "1.0.0"]]),
      ".claude-plugin/marketplace.json": marketplaceJson([["alpha", "1.0.0"]]),
    })
    // An unstaged worktree edit "repairs" the claude manifest version without
    // committing it, so a worktree read would hide the committed drift.
    writeFileSync(
      join(repo, "plugins/alpha/.claude-plugin/plugin.json"),
      pluginJson("alpha", "1.0.0"),
    )
    const result = completeResolvedFold({ target: repo, commits: [commit], preHead })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("alpha")
    expect(result.error).toContain("plugins/alpha/.claude-plugin/plugin.json")
  })
})
