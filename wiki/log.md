# Wiki Log

> Chronological record of wiki changes. Append-only for settled entries.
> Format: `## [YYYY-MM-DD HH:MM] action | subject`. The timestamp is local
> 24-hour wall-clock time, and it is what keeps every new heading unique.
> Actions: ingest, update, query, lint, create, archive, delete, audit, import, session-wrapup, rotate
> Entries: an entry settles at commit. A `## [` entry the last commit already
> contains is settled, and append-only protects it. An entry the working tree
> adds is open, and a later edit that corrects or refines the same work folds
> into that open entry instead of adding one of its own. One open entry covers
> one work unit, meaning one subject or change set, so unrelated work in the
> same uncommitted span keeps separate entries. Work that no commit ships, such
> as a block deleted and then restored, leaves no entry. An operation that
> changes no file appends none, and a lint run is logged only when it changed
> files. An audit run is the one zero-change exception, because its entry
> carries the baseline the next audit scopes from. An entry per edit or per
> clean check turns the log into a record of transitions instead of a record of
> what shipped. In a wiki outside version control, every entry written in the
> current session stays open until that session ends.
> Repair: append-only binds a settled entry's substance, so never reword, reorder, or delete what a settled entry records. An entry may still be edited to repair a structural or lint break it introduced, such as a heading that collides with an earlier one or malformed markdown, provided the repair keeps what the entry records and where it sits. Legacy date-only headings stay valid as written; a colliding one is disambiguated by suffixing the later heading, never by inventing a time the entry never recorded. An open entry takes folds under `Entries:`, and a repair to a settled entry is never a fold target.
> Scope: an entry records changes to this wiki, and only those. Name the files
> under the wiki and what changed on each. A change elsewhere in the repository
> that holds the wiki belongs to that change's own commit message, and
> knowledge worth keeping goes onto the wiki page that owns it, after which the
> entry names that page instead of restating it. This keeps the log an index
> into the wiki's own history rather than an entry that reads as a commit
> message with one wiki bullet attached, or a parking lot for findings no page
> carries.
> Body: list only files actually created or updated. Skip files that were
> inspected, considered, or deliberately left unchanged, and do not narrate
> decisions about what not to do. Leave out the session that produced the
> change: who asked for what, drafts that were replaced, and corrections made
> before the work was committed all stay out, because an entry describes what
> the wiki now holds and what changed in it. Redaction leaves no trace in the
> log: removing or anonymizing content writes no entry and appears in no entry,
> whether the redacted work is open or settled. Aim for roughly 20 lines per
> entry.
> When this file exceeds 500 entries, rotate: rename to log-YYYY.md — or to the first free log-YYYY-N.md when that name is taken — start fresh; the new log carries no baseline, so the next audit reads every page in the wiki in full and records a fresh baseline only when it does, otherwise writing `unavailable`.

## [2026-08-08] create | Wiki initialized

- Structure created with SCHEMA.md, index.md, log.md, raw/, entities/, concepts/, comparisons/, queries/, summaries/, procedures/

## [2026-08-08] update | Schema configured for the ai-modules domain

- SCHEMA.md: domain set to the repository's own knowledge plus the cross-harness research; tag taxonomy set to 21 tags across harnesses, artefacts, mechanisms, and meta

## [2026-08-08] create | Base repository knowledge

- summaries/ai-modules-repository.md
- concepts/plugin-packaging-and-versioning.md
- concepts/skill-family-architecture.md
- concepts/deployment-model.md
- index.md

## [2026-08-08] ingest | Harness research migrated out of the harness_portability skill

Facts moved from the shipped skill body into the wiki, leaving the rules in the
skill. Sources are provider documentation, loader source, and installed builds,
verified July and 7 August 2026 and cited per page.

- entities/anthropic-claude-code.md
- entities/openai-codex.md
- entities/sst-opencode.md
- entities/google-antigravity.md
- entities/cursor.md
- entities/github-copilot-vs-code.md
- concepts/claude-output-styles.md
- concepts/foreign-directory-adoption.md
- concepts/agent-definition-portability.md
- concepts/hook-surface-portability.md
- comparisons/system-prompt-substitution-across-harnesses.md
- index.md

## [2026-08-08] create | System prompt substitution experiment programme

- summaries/system-prompt-substitution-experiments.md
- index.md

## [2026-08-08] update | Antigravity gaps split out to keep the entity page scannable

- queries/antigravity-open-verification-gaps.md (created from the entity page's
  verification-gaps section, which now links to it)
- entities/google-antigravity.md
- entities/sst-opencode.md (bare-URL wording)
- index.md

## [2026-08-08] ingest | Output-style research read from the 7 and 8 August session transcripts

- concepts/output-style-delivery-design.md (source-directory decision, per-target
  delivery matrix, marked-block write, activation marker, scope rejections,
  Claude-first sequencing, and the superseded additive-semantics framing)
- concepts/hook-surface-portability.md (the concrete three-config plugin layout)
- entities/openai-codex.md (prompt subsections, off-path binary, matcher-group
  guidance, project-hook placement)
- entities/sst-opencode.md (no CLI on the machine checked)
- entities/cursor.md (the undocumented rules folder was empty when checked)
- summaries/system-prompt-substitution-experiments.md (reframed to whole-prompt
  rewrite, then before and after, then ablation)
- index.md

## [2026-08-08] session-wrapup | 2 new, 2 extended, 0 contested

- procedures/deciding-where-knowledge-belongs.md
- procedures/splitting-a-shipped-skill.md
- summaries/ai-modules-repository.md (guardrail-versus-wiki distinction sharpened
  to constrain versus inform, same audience)
- index.md (procedures section populated, total corrected to 20)

## [2026-08-08] update | Two inaccuracies in the repository description, plus the deploy script's status

- summaries/ai-modules-repository.md ("nothing here is an application" scoped to
  end-user applications; toolchain paragraph corrected against the charter's full
  dependency list rather than the instruction files' shorthand)
- concepts/deployment-model.md (what the script has become, the format-bridge
  test that keeps it a helper, and the install-path divergence risk)

## [2026-08-08] update | Audit pass: Codex delivery-route contradiction and four smaller repairs

Cross-checked every page against the task records, the deployment README, and the
code. The delivery-design table gave Codex a marked-block route the Codex task had
overruled in favour of the synthesized replacement; fixed against the task record
as the authoritative decision.

- concepts/output-style-delivery-design.md (Codex row corrected to the
  synthesized route, OpenCode row marked decision-open per its task, marked
  block rescoped to Antigravity with Codex named as the rejected taker)
- comparisons/system-prompt-substitution-across-harnesses.md (`.agents/rules/`
  removed from Antigravity's global-deploy cell; it is project scope)
- concepts/hook-surface-portability.md (harness coverage rescoped to worked-out
  contracts versus unfinished coverage)
- summaries/ai-modules-repository.md (Python-versus-shell claim scoped to the
  plugins tree with the deploy script named as the difference)
- entities/openai-codex.md (recovered the dropped fact that a relative path in
  a project configuration resolves against its own `.codex/` directory)

## [2026-08-09] update | Prior-value capture shipped, so five pages left the gap framing

The Claude output-style groundwork landed: a second discovery root at repo-root
`styles/`, a `style:<name>` configuration directive, and first-write prior capture
on the shared key-merge function with a restore on uninstall.

- concepts/deployment-model.md (discovery rewritten to two roots, `style:` added
  to the configuration directives, missing-prior section replaced by the
  recorded-prior restore with its legacy four-field and success-check provisions,
  and the Claude-only style type added to the open target-matrix holes)
- concepts/claude-output-styles.md (scope question settled for Claude at both
  scopes and left open for the three project-native harnesses; deployment-model
  link repointed at the shipped restore)
- concepts/output-style-delivery-design.md (Claude row marked as the only one
  built; why-Claude-went-first records that the shared-machinery bet paid out)
- summaries/system-prompt-substitution-experiments.md (experiment teardown now
  inherits the capture instead of waiting on it)
- summaries/ai-modules-repository.md (`styles/` added to the repo-root list)
- index.md (deployment-model summary line and date)

## [2026-08-09] lint | 0 blocking, 0 warn, 1 info

The one info is the over-threshold size of `entities/google-antigravity.md`.

## [2026-08-09] update | Pre-publish pass: one contradiction, one unsourced cap, two tag gaps, and the build fingerprints

Reviewed for publish safety and internal consistency. The activation
contradiction and the character cap were settled against
`antigravity.google/docs/rules-workflows`: the cap is stated for rules files
without exempting the global file, and the four activation modes are documented
for workspace rules only. Build numbers read off installed applications were
generalised to the date they were checked.

- comparisons/system-prompt-substitution-across-harnesses.md (Antigravity
  activation cell corrected from "Always On activation mode" to none, and the
  reach paragraph rewritten so the cap covers the global deposit)
- entities/google-antigravity.md (rules section rewritten so it sources the cap
  for both scopes and confines the activation modes to workspace rules)
- concepts/foreign-directory-adoption.md (`verification-gap` tag added)
- concepts/agent-definition-portability.md (`verification-gap` tag added)
- entities/anthropic-claude-code.md, concepts/claude-output-styles.md,
  entities/sst-opencode.md, entities/openai-codex.md (installed-build numbers
  replaced by the date checked)

## [2026-08-09] update | Antigravity page compacted rather than split

- entities/google-antigravity.md (overview scoped to what the repository deploys,
  the workspace-tree collision compacted onto the adoption page, sidecars reduced
  to the scope boundary)

## [2026-08-09] update | Single-owner pass on the duplicated harness facts

The rule applied throughout: the page that owns the subject keeps the perishable
detail, and a cross-cutting page keeps the consequence and links.

- entities/anthropic-claude-code.md (safe-mode annotation string and the
  style-collision rule handed to the styles page, consequences kept)
- summaries/system-prompt-substitution-experiments.md (Codex apparatus reduced to
  what the experiment needs, command and off-path caveat left to the entity page)
- procedures/deciding-where-knowledge-belongs.md (the duplication pitfall now
  covers page-to-page as well as home-to-home, and derivations get a filing type)

## [2026-08-09] session-wrapup | 1 new, 2 extended, 0 contested

A session applying the guardrail doc set to a Rust project produced the reasoning
behind a set of rules now filed against the `guardrail` family. The rules go to
the skill because they travel; the derivation lands here.

- concepts/guardrail-documents-as-rules.md (new: the lookup mechanism, optional
  adoption, the read-as-description misreading, the three paths by which a rule
  becomes true, why a rule carries nothing perishable, the guarding/describing
  split, and rule placement across the docs)
- summaries/ai-modules-repository.md (the harness-loads claim corrected to the
  lookup, and the contrast rewritten onto constrain-in-flight versus
  inform-on-research)
- index.md (new concept listed, total pages 20 to 21)

## [2026-08-09] audit | Pre-publish repair: framing, drifting numbers, confidence, hook state, and a log compaction

Repository going public, so the schema's purpose statement was rewritten and every
page re-read for content that decays or does not belong in a public repo. Line
counts, file sizes, token estimates, per-model prompt lengths, and version pins
restated away from their owning page were removed in favour of the property each
was standing in for. Confidence was re-rated against a new evidence rule and now
tracks each page's weakest load-bearing claim. Earlier log entries were compacted
in place, dropping narration of rejected alternatives and stale measurements.

- SCHEMA.md (domain rewritten as project memory for the agents working here, with
  the maintenance obligation, the division against guardrails and tasks, and the
  three exclusion classes; confidence given an evidence rule)
- concepts/hook-surface-portability.md (new section stating what ships and what
  the deploy actually routes per target, including Copilot's unfiltered deposit;
  open questions rewritten onto the three unsettled coverage decisions)
- concepts/deployment-model.md (hook-merge claim scoped to the targets a shipped
  file reaches, script size stated as a property)
- entities/openai-codex.md (per-model prompt lengths, model identifiers, and
  template filenames replaced by the read route and the re-derivation rule)
- entities/sst-opencode.md (vendor-prompt lengths and heading enumerations
  replaced by the two read routes and their costs; confidence raised to high)
- entities/cursor.md (confidence raised to high)
- concepts/foreign-directory-adoption.md (confidence lowered to medium, capping
  claim named; OpenCode version pin left to its owning page)
- concepts/agent-definition-portability.md (same, for the pending Antigravity
  tolerance classification)
- queries/antigravity-open-verification-gaps.md (confidence raised to high, with
  the caveat section splitting the report from the answers)
- comparisons/system-prompt-substitution-across-harnesses.md (Antigravity cap
  restatement replaced by consequence and link)
- concepts/output-style-delivery-design.md (cap number dropped from the table)
- concepts/claude-output-styles.md (loader byte limit dropped)
- concepts/skill-family-architecture.md (skill size stated as a property)
- concepts/plugin-packaging-and-versioning.md (open question rewritten onto the
  two distribution options)
- summaries/ai-modules-repository.md (line-count comparison stated as a property)
- summaries/system-prompt-substitution-experiments.md (prompt sizes dropped)
- log.md (entries compacted)
- raw/*/.gitkeep (five markers so the source tree survives a clone)
- index.md

## [2026-08-09] ingest | Copilot hook contract researched, which reclassified the deploy's foreign-file deposit

Read against `code.visualstudio.com/docs/agent-customization/hooks` and GitHub's
`/copilot/reference/hooks-reference` and `/copilot/concepts/agents/hooks`, plus a
type-scoped dry run of the deploy script. Three findings changed earlier pages
rather than only adding to them: Copilot has a worked hook contract, so it is no
longer unfinished coverage and Cursor is the last unworked target; `~/.copilot/`
is one root shared by the editor and the CLI, so a deploy named for the editor
reaches both; and Copilot reads `.claude/settings.json` and
`~/.claude/settings.json` for hooks, which makes every Claude hook deploy a
two-harness deploy.

- entities/github-copilot-vs-code.md (two-products-one-root section, full hook
  contract with roots, schema, eight events, stdin and stdout envelopes, exit
  codes and `permissionDecision`, the CLI superset and its loading rules, and the
  Claude-tree adoption extended to hooks; confidence raised to high)
- concepts/hook-surface-portability.md (four schemas and four signalling
  contracts, the matcher-group divergence named as near-miss compatibility, the
  Copilot deposit reclassified from clutter to two live parsers with the two
  failures that keep it inert, and the `~/.claude/settings.json` two-harness
  consequence added to open questions)
- concepts/foreign-directory-adoption.md (Copilot's adoption extended from prose
  to executable policy, with the line that distinction crosses)
- index.md

## [2026-08-09] update | Adoption is switched off, not just avoided, and VS Code turns out to have the switches

The user settled the delivery route: deploy natively into each harness's own root
and disable the foreign-read paths where the harness documents a switch, because a
harness reading another's artefacts implements them partially and silently, which
degrades the integration in the target rather than saving work. Checking whether
that position is implementable turned up two VS Code settings keys nothing here
had recorded, which also closed the open Copilot delivery question.

- concepts/foreign-directory-adoption.md (standing position extended from avoid to
  avoid-and-disable with the delivery-quality reasoning; the switch inventory
  rewritten, since "no other target documents an equivalent switch" was false —
  `chat.hookFilesLocations` and `chat.instructionsFilesLocations` disable a path
  at a time including documented defaults, which is finer-grained than OpenCode's
  broad environment variable)
- entities/github-copilot-vs-code.md (the two settings keys recorded beside the
  adoption paths they scope, with `github.copilot.chat.claudeAgent.enabled`
  distinguished as a different mechanism)
- concepts/hook-surface-portability.md (the two-harness consequence moved from
  forced-but-open to decided, and the Claude configuration-file question dropped
  from open questions since the decision settles it)

## [2026-08-09] update | Antigravity entity page split along its two self-contained mechanisms

An earlier pass compacted this page instead of splitting it, on the reading that
every section was per-harness reference the entity page should carry. Two sections
do not fit that reading: the global-root divergence and the tool vocabulary each
answer a question of their own, each is consumed by a cross-cutting page rather
than by a reader of the entity, and each carries its own open question. Both moved
out under a summary and a link, leaving the sections that keep the entity pages
parallel — workspace tree, skills, subagents, hooks, bundles, rules — in place.

- concepts/antigravity-global-roots.md (new: the two diverging artefact classes,
  what one global deploy does and does not reach, the `brain/` output tree that is
  not a configuration root, and the untested duplicate-registration question)
- concepts/antigravity-tool-vocabulary.md (new: both published name lists, the
  absent canonical registry, the runtime hang, the one-namespace assumption, and
  the undefined meaning of an empty array)
- entities/google-antigravity.md (both sections reduced to a summary paragraph
  and a link, bringing the page back under the split threshold)
- concepts/agent-definition-portability.md (the unmapped-name consequence now
  points at the vocabulary page for the lists behind it)
- concepts/deployment-model.md (the Antigravity generator and the per-class
  fan-out now link the two new pages)
- queries/antigravity-open-verification-gaps.md (the four-gap claim scoped to the
  ones that gate a decision, with a pointer to the two narrower questions the
  split promoted onto the vocabulary page)
- index.md (both pages listed, total 21 to 23, Antigravity entity summary
  rewritten around what it still carries)

## [2026-08-09] ingest | Per-harness isolation procedures recovered from two solved sessions

Two earlier sessions had solved the foreign-config problem empirically and the
answers lived only in transcripts. Recovered and filed as procedure pages, one per
adopting harness, because the published advice for each is wrong in a specific way
that cost real time. Both fixes were re-verified as still live on the machine
before filing: the OpenCode login agent sets its variable today, and Cursor's
internal flag reads false.

- procedures/isolating-opencode-from-foreign-config.md (new: narrow versus broad
  variable, the three escalating placements, the GUI-versus-shell environment trap
  that makes shell-profile advice fail on a desktop install, and the healthy
  `state = not running` a one-shot login agent reports, observed while confirming
  the live agent rather than taken from the source session)
- procedures/isolating-cursor-from-foreign-config.md (new: the single settings
  toggle, confirming it in the state database under the key name observed today
  rather than the one secondary sources still print, and what it removes along
  with the skills)
- procedures/isolating-vs-code-from-foreign-config.md (new: the two per-path
  location maps, the third-party agent switch, and the separate session-list
  lever, kept apart because operators conflate the first and second)
- concepts/foreign-directory-adoption.md (related-concepts list now routes to the
  three procedures, so the position links to its execution)
- index.md (three procedures listed, total 23 to 26)

## [2026-08-10] update | Output-style selection re-verified per fact against build 2.1.226

A session that lost a deployed output style to a project-local override re-checked
the settings mechanics on the current build. Three facts were re-verified and now
carry a 10 August stamp; two were not, and were held at their 7 August stamp
rather than allowed to inherit the newer date, which is the whole point of writing
the refresh per fact instead of bumping the page-wide paragraph.

Re-verified: the three-file settings precedence order, the `/config` picker's
write target and its lack of any scope choice, and the absence of a `config` CLI
subcommand. Held at 7 August: the `/output-style` deprecation and removal version
numbers, where only the command's absence from the current build was confirmed,
and the desktop-application route, which gained an operator report of the symptom
but no check of the mechanism.

- entities/anthropic-claude-code.md (precedence order stated as the three-file
  chain, `claude config` closure re-stamped, the no-interactive-route consequence
  recorded, the desktop claim marked as the page's weakest and owed a check, and
  `verification-gap` added to the tags)
- concepts/claude-output-styles.md (selection paragraph carrying the picker's
  write target, the missing scope choice against the permission-rules editor that
  has one, and the deployment consequence that only the user-level settings file
  reaches a machine-wide style)

## [2026-08-10] session-wrapup | 0 new, 1 extended, 0 contested

The page already held the override mechanism and framed it as usually desirable.
What the session established is that the same override is a silent-failure surface,
and that what a deploy may claim about it is bounded by the one repository root it
can resolve, so the scope section was rewritten around both.

- concepts/deployment-model.md (three-file order in place of the two-file
  statement, the shadowed-but-successful run named as a failure mode with the
  interactive-route asymmetry that makes it confusing, and the reachability bound
  that keeps a missing warning from reading as coverage)

## [2026-08-10] update | Wiki reconciled against the repo after skill_doctor shipped

Compared every repo-facing page against the current tree. Four commits had landed
since the last wiki write, and the largest was a new skill that mechanizes rules
this wiki already described, so most of the work was reconciling ownership rather
than adding facts. Two claims were stale in the ordinary way: a toolchain
divergence the instruction files had since closed, and a task-file pointer that
went stale when one of the six moved to the archive. One cell framed as an
accidental gap turned out to be a decision the charter had recorded since June.
The verification model had no page at all, which was the one real coverage hole.

- concepts/verification-surfaces.md (new: the two surfaces and why neither
  substitutes for the other, harnesses that exist without shipping and what that
  costs a claim of correctness, the two harness patterns, the pinned model under
  test against the inherited meta level, trigger coverage as a separate question,
  the ships-with-the-change scope rule, and the auditor checking presence rather
  than passage; confidence capped at medium by the model policy, which is
  recorded only in the uncommitted tree)
- concepts/skill-family-architecture.md (the checker section: what it covers, why
  it cites the authoring skills instead of copying them, and the block-versus-warn
  line with the reasoning that no heuristic separates absent trigger coverage from
  differently-phrased triggers; the authoring-and-checking coupling that shaped
  the YAML-scalar rule; the size open question corrected, since what the checker
  measures is description length among siblings and not body size)
- concepts/plugin-packaging-and-versioning.md (lockstep now machine-checked, and
  the ambiguity that encoding it settled: a skill version may differ from its
  plugin version, because the two count different edit histories)
- concepts/deployment-model.md (the command type recorded as retained-not-used
  under the charter's deprecation, with the term pinned down because two
  misreadings made it sound broader; the open question no longer counts the empty
  command row as a hole)
- concepts/output-style-delivery-design.md (the task-file pointer softened to name
  neither a count nor a status)
- summaries/ai-modules-repository.md (skill_doctor added to the ai_dev inventory,
  the toolchain stated as one agreed list, the authoring conventions pointed at
  their checker, and the test tree linked to its new page)
- index.md (new concept listed, total pages 26 to 27, skill-family summary
  extended)

## [2026-08-10] update | Repo state the repo already holds, swept off the pages and ruled out in the schema

The maintainer's correction on reading the pass above: a wiki page has no business
mirroring a task count, a lifecycle status, an own-artefact version, or the date a
change landed here, because git and the backlog answer all four on demand and the
copy is wrong by the next commit. Swept every instance, including several this
session had just written, and anchored the rule so the next pass does not
reintroduce them. Verification stamps against vendor products and against the
uncommitted test tree stay, since no clone can re-read either subject.

- SCHEMA.md (the third exclusion class widened from moving measurements to any
  state the repository already holds authoritatively, naming task counts and
  statuses, own-artefact versions, and in-repo change dates, with the two
  carve-outs that keep it from eating the verification stamp and the decision date)
- concepts/output-style-delivery-design.md (task-file count and archive location
  dropped from the derivation, the built row stated without a ship date, remaining
  targets no longer counted, and two task-ownership asides rewritten as the open
  decisions they stand for)
- concepts/deployment-model.md (three in-repo change dates dropped, and the open
  question's sibling-task count replaced by the unbuilt harnesses it meant)
- concepts/claude-output-styles.md (ship date dropped, open-elsewhere scope
  question no longer routed through backlog status)
- concepts/skill-family-architecture.md (checker introduced without a landing date)
- concepts/plugin-packaging-and-versioning.md (same, and the lockstep clarification
  rewritten to carry the reasoning rather than the commit that added it)
- summaries/ai-modules-repository.md (plugin and skill counts replaced by named
  families with a pointer at `plugins/` for current membership, and the toolchain
  archaeology cut in favour of why both documents name the dependencies)

## [2026-08-13] update | The Claude Code skill load path, read out of the build

Making `skill_doctor` portable across repository conventions needed one question
answered from the harness rather than from house style: which faults actually stop
a skill loading or routing. Reading the installed build's own skill load path
settled five mechanics and overturned two assumptions the wiki had recorded — that
a missing `version:` and a `name:` disagreeing with its directory are harness
faults. Neither is. The auditor's severity lines now follow the load path, and the
page that described the old lines was carrying a statement the code had left
behind.

- entities/anthropic-claude-code.md (new **Skill loading** section: the
  case-insensitive filename match and the multiple-files log line, the
  regular-file-and-byte-limit guard with its stat-follows-symlink behaviour and
  the skip warning it emits, the registered-name resolution that prefers
  frontmatter `name:` and falls back to the directory basename, and `version:`
  being optional in every schema that accepts it — each stamped to the build it
  was read from, with that read added to the derivation list)
- concepts/skill-family-architecture.md (severity passage rewritten in place from
  two tiers to three and re-anchored on the harness load path rather than on the
  house style, the mismatch and version findings moved to the tiers the harness
  supports, the portability shift stated, the auditor's scope widened past the
  plugin layout, and the description-length open question corrected to the two
  axes it now measures)
- index.md (both summaries widened to name what the pages gained)

## [2026-08-13] update | The Codex CLI found and read, closing its no-local-build gap

A maintainer correction overturned a wrong negative from the pass above: the
Codex CLI is installed after all, shipped inside the ChatGPT desktop application
bundle rather than on PATH — the trap the entity page's own instructions-slot
section already warned about. Reading the binary settled which harness owns the
skill load-path messages the portability task quoted (they are Claude's, absent
from Codex) and yielded Codex's own skill mechanics, previously resting on
documentation only.

- entities/openai-codex.md (verification preamble rewritten in place now that a
  local build exists; new **Skill loading** section: the bundle location that
  hides the binary from PATH lookups, the tooling's closed frontmatter allowlist
  rejecting `version` while the runtime loader tolerates it on copied-in skills,
  frontmatter-sourced skill names with no directory-equality rule, the
  listing-layer metadata budget and traversal cap, the recorded negative that
  Claude's `Skipping plugin skill` message family appears nowhere in this
  binary, and the unverified filename-case question; derivation list extended
  with the binary read)
- index.md (Codex summary widened to name the skill-loading split)

## [2026-08-15] update | Instruction-defect classes and grader-design lessons from the backlog-coherence session

Captured the generalizing knowledge from building the base `task` skill's
backlog-coherence assessment: a taxonomy of three defect classes in
AI-consumed instructions that pass human review and fail at runtime (reach,
disposition, intra-file contradiction), and the eval-grader lessons that a
grader testing surface form reports working behaviour as broken and a long
conjunction hides which behaviour broke. The through-line, that measurement
surfaces what review misses, connects both. The instruction-defect taxonomy is
new knowledge with no prior home; the grader lessons extend the existing
verification page because they advance its open question about what an eval
result means. Confidence medium: the underlying defects are observed, but the
taxonomy's reach beyond the one block is unvalidated, since the cross-artefact
pass never ran.

- concepts/instruction-defect-classes.md (new concept page: the three classes,
  why each evades review, the coordination-link versus reverse-duplicate-pointer
  contradiction as worked example, and open questions on distillation into a
  shipped rule, mechanization, and completeness)
- concepts/verification-surfaces.md (two new state-of-knowledge subsections on
  grader authoring: surface-form graders misreport, and a conjunction hides
  which behaviour broke; open question on eval weight sharpened with the
  distribution framing; cross-link to the new page added)
- index.md (new concept entry; verification-surfaces summary widened for the
  grader-honesty lessons)

## [2026-08-26 19:06] update | The limit of instruction repair, measured on the log-preamble fix

Captured while closing the wiki-only log-scope backlog task: removing three
genuine intra-file contradictions from the wiki agent's log-preamble drift fix
left the owner-line deletion rate unchanged (Layer 2 pass rate 92% before, 90%
after, runs of 2026-08-22). The lesson extends the instruction-defect taxonomy:
once no instruction misdirects, a residual judgement stays sampled, and a
must-always-hold property needs a mechanism the instruction merely invokes. The
task backlog carries the mechanism follow-up.

- concepts/instruction-defect-classes.md (new state-of-knowledge subsection on
  the repair limit and the measure-after-repair test, derivation extended with
  the measuring session, tags gain experiment)
- index.md (summary widened for the repair-limit lesson; last-updated bumped)

## [2026-08-29 19:37] update | Reconciled the wiki with the autonomous task family and the guardrail direction register

Three weeks of skill and agent work had landed since the last content pass with
no wiki reconciliation. Two meta-level gaps were filled from the shipped
artifacts. The autonomous task and wiki families share one delegation
architecture that had no page, and the guardrail direction register shipped
without its reasoning captured. The declared-direction material also reconciled
the guarding-versus-describing page, which had filed direction under describing.

- concepts/agent-delegated-automation.md (new: the front-end-to-agent delegation
  shape, read fan-out against a single serialized writer, refute-by-default
  verification with refutable gate citations, human-routed judgement calls,
  frozen intent, and the monolith-to-fan-out scaling)
- concepts/guardrail-documents-as-rules.md (new declared-direction subsection kept
  to the reasoning, with the mechanics left to the guardrail skill to avoid a
  drifting second copy; the guarding-and-describing section widened to three
  registers so an unreached target no longer reads as a false description; open
  question rewritten for the three-way distinction)
- concepts/skill-family-architecture.md (naming section points at the new runtime
  architecture page; related concepts extended)
- concepts/verification-surfaces.md (related concepts link to the run-time
  verification counterpart)
- concepts/instruction-defect-classes.md (related concepts link to the mechanism
  that carries a property the instruction only invokes)
- summaries/ai-modules-repository.md (inline pointer to the delegation pattern the
  spawned agents share)
- index.md (new concept listed, total pages 28 to 29, last-updated bumped)

## [2026-08-29 19:49] audit | 0 blocking, 1 warn, 1 info; 1 page updated, 0 pages split

Full end-to-end audit with a cold read of every page, since no prior audit
recorded a git baseline to scope against. The linter is clean at exit 0. The
session's new and extended pages hold: agent-delegated-automation and the
guardrail direction register carry correct concept anatomy, frontmatter, and
tags, and neither contradicts the pages they cross-link. Index membership is
exact at 29 of 29, and the index and SCHEMA section scaffolds match the canonical
templates. One genuine issue was fixed. The two standing lint findings were left
in place: the log preamble deviation is owned by the open template-deviation
tasks, and the openai-codex size is a pre-existing INFO whose split is out of
this pass's scope. Several confidence and cross-page items on pages this pass did
not otherwise touch are surfaced for human review rather than changed, because
re-rating evidence and reconciling a compatible-but-unclear path claim are
judgement calls, not deterministic repairs.

- procedures/splitting-a-shipped-skill.md (dropped the off-subject `portability`
  tag; the page's subject is intra-skill refactoring, not how one artefact
  behaves across harnesses, so the tag was a false entry point for cross-harness
  search; `authoring` and `skill` still cover it)
- Audit baseline: 7aac9722939b82981d71f38a70fdb64b239ee293
- Cold page reads: entities/anthropic-claude-code.md, entities/cursor.md, entities/github-copilot-vs-code.md, entities/google-antigravity.md, entities/openai-codex.md, entities/sst-opencode.md, concepts/agent-definition-portability.md, concepts/agent-delegated-automation.md, concepts/antigravity-global-roots.md, concepts/antigravity-tool-vocabulary.md, concepts/claude-output-styles.md, concepts/deployment-model.md, concepts/foreign-directory-adoption.md, concepts/guardrail-documents-as-rules.md, concepts/hook-surface-portability.md, concepts/instruction-defect-classes.md, concepts/output-style-delivery-design.md, concepts/plugin-packaging-and-versioning.md, concepts/skill-family-architecture.md, concepts/verification-surfaces.md, comparisons/system-prompt-substitution-across-harnesses.md, queries/antigravity-open-verification-gaps.md, summaries/ai-modules-repository.md, summaries/system-prompt-substitution-experiments.md, procedures/deciding-where-knowledge-belongs.md, procedures/isolating-cursor-from-foreign-config.md, procedures/isolating-opencode-from-foreign-config.md, procedures/isolating-vs-code-from-foreign-config.md, procedures/splitting-a-shipped-skill.md

## [2026-08-29 20:55] update | Claude Code file-edit read state verified

The installed Claude Code build confirms that `Edit` checks a session-local
file-read record. Bash inspection does not satisfy that precondition, so the
portable instruction scopes the `Read`-before-`Edit` rule to harnesses exposing
that capability while preserving Bash for locating offsets and oversized-file
narrowing.

- entities/anthropic-claude-code.md (new dated file-edit read-state section and
  installed-build derivation)
- index.md (Anthropic Claude Code summary widened for the new mechanism)

## [2026-08-29 20:58] lint | 0 blocking, 1 warn, 1 info

The narrow post-update lint exited 0. The live findings are the pre-existing
`boilerplate` warn on `log.md` and the size info on
`entities/openai-codex.md`; this update introduced neither.

## [2026-08-30 14:32] update | Tests harness now committed; verification-surfaces reconciled

The repository started tracking the `tests/` harness: the authored evals,
fixtures, scripts, and READMEs are committed and linted, while `tests/.gitignore`
keeps only run output out of git. The verification-surfaces concept page was
built on the opposite premise, so its current-state section, its confidence
caveat, and one open question were reconciled to the committed arrangement.

- concepts/verification-surfaces.md (retitled and rewrote the lead subsection for
  the committed-but-not-deployed apparatus; relieved the model-policy confidence
  caveat, since `tests/CLAUDE.md` and the runner defaults now travel with a clone;
  removed the resolved open question on whether the tree should stay uncommitted;
  refreshed the `## Derived from` provenance)
- concepts/instruction-defect-classes.md (a `## Derived from` bullet called the
  Layer 2 harness the "uncommitted local test tree"; the session it cites stayed
  ephemeral, but the tree is committed now, so the bullet says so)
- summaries/ai-modules-repository.md (the "local-only test tree" is now the
  "committed test tree")
- index.md (updated the verification-surfaces summary line and the Last updated
  stamp)

## [2026-09-01 13:23] update | Claude Code standing-instruction discovery verified

The Claude Code entity page never said which files carry project standing
instructions, a gap that surfaced while designing an eval sandbox that had to
plant one. Build 2.1.226 states on its Codex-import path that it hardcodes the
`CLAUDE.md` / `AGENTS.md` pair, which is also the point of contrast with Codex,
where the filename set and its size bound are configurable settings. Two worker
runs then honoured a rule written only in an `AGENTS.md`, confirming either
filename stands alone.

- entities/anthropic-claude-code.md (new dated standing-instruction-files
  section covering the hardcoded filename pair, the Codex contrast, and the
  observed either-filename-alone behaviour; `## Derived from` extended with the
  build read and the two worker runs)
- index.md (Anthropic Claude Code summary widened for the standing-instruction
  pair; last-updated bumped)

## [2026-09-01 13:26] lint | 0 blocking, 1 warn, 2 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is the
pre-existing preamble deviation the open template-deviation work owns. The size
info on `entities/openai-codex.md` is likewise pre-existing. The size info on
`entities/anthropic-claude-code.md` is new: the standing-instruction section
carried the page from 182 to 209 lines, past the ~200 soft threshold, and the
split is left for a human to weigh rather than taken here.

## [2026-09-05 21:26] update | punctuation sweep across the wiki's own pages

Applied the repo-wide em-dash and en-dash rewrite to the wiki pages, rewording
each dash into ordinary punctuation with no change of meaning, then bumped
`updated` on the eight content pages and refreshed the index stamp.

- SCHEMA.md (dash rewrites in the conventions, page-type, and provenance prose)
- index.md (dash rewrites in every entry summary; Last updated bumped)
- concepts/claude-output-styles.md
- concepts/deployment-model.md
- concepts/guardrail-documents-as-rules.md
- concepts/skill-family-architecture.md
- entities/anthropic-claude-code.md
- entities/cursor.md
- entities/openai-codex.md
- summaries/ai-modules-repository.md

## [2026-09-16 09:43] update | Agent-delegated automation records where the general rule now lives

The orchestration doctrine this page reasons about now also ships as a
standalone skill, so the page says so and marks the direction: the skill states
the general shape and the front-end families keep authority over their own
runs. The split is the wiki's own travel test, since a rule an agent needs in
another repository has to travel with the artefact.

- concepts/agent-delegated-automation.md (new subsection on the general rule
  living in a skill, the one-way advisory direction, and the inline floor the
  skill adds beyond this page; `## Derived from` extended with the skill and
  its references; `updated` bumped)
- index.md (Agent-delegated automation summary widened for the skill pointer;
  Last updated bumped)

## [2026-09-16 09:44] lint | 0 blocking, 1 warn, 2 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` and
both size infos are pre-existing; this update introduced none of them.

## [2026-10-01 22:26] update | Claude output styles re-checked against the docs, the changelog, and build 2.1.284

A question about whether Claude Code still supports custom output styles was
checked against the docs page, the full changelog, and the running build.
Support is current and still being extended. Two recorded claims did not
survive. The `/output-style` command is back since v2.1.269, and the loader
ignores an unknown frontmatter key instead of rejecting it. Two design pages
cited the second claim as a reason, so their premise was corrected while the
decisions keep their remaining reasons.

- concepts/claude-output-styles.md now lists Concise among the built-ins, adds
  the restored command and the VS Code menu as routes that write local scope,
  records next-message switching since v2.1.251, and replaces the fifth-key
  rejection with the shadow-only validation, all stamped 1 October 2026.
- entities/anthropic-claude-code.md renames its retired-surfaces section to
  cover the restored command, marks the v2.1.91 removal as unverified, records
  the documented desktop route, and narrows the verification gap to two open
  questions.
- concepts/output-style-delivery-design.md keeps the deploy-configuration
  placement and drops the loader-breakage reason it no longer has.
- concepts/deployment-model.md now points at the delivery design page for its
  reasons instead of restating the stale one.
- index.md widens two summaries and bumps the last-updated stamp.

## [2026-10-01 22:27] lint | 0 blocking, 1 warn, 3 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` and the
size infos on `entities/anthropic-claude-code.md` and `entities/openai-codex.md`
are pre-existing. The size info on `concepts/claude-output-styles.md` is new,
because this update carried the page from 185 to 211 lines. The split is left
for a human to weigh.

## [2026-10-01 22:45] update | Oversized pages split along their natural seams

Three pages had grown past the size threshold and a fourth sat exactly on it.
Each held a sub-topic an operator would look up on its own, so each was split
along that seam. The moved prose is verbatim apart from links and the sentences
that join it to its new page. Each new page carries a `checked:` date for the
oldest claim it holds.

- concepts/skill-load-paths.md is new and holds the Claude Code and Codex skill
  load paths from the two entity pages, with the unverified Codex filename-case
  question as its open question.
- concepts/claude-output-style-selection.md is new and merges the selection
  material the output-style concept page and the Claude entity page each held
  part of: the key, the routes and the scope they write, switching, the command
  history, and the desktop route.
- concepts/hook-delivery-design.md is new and holds the hook layout, the
  per-target deploy routing, the Copilot deposit finding, and the decision to
  deliver Copilot natively.
- entities/anthropic-claude-code.md now points at the two new Claude pages in
  place of its skill-loading and style-route sections, keeps the `claude config`
  closure, and drops the derivation bullets that moved with their facts.
- entities/openai-codex.md keeps the bundled-binary location under a renamed
  skill section that points at the skill load paths page.
- concepts/claude-output-styles.md keeps the file locations and points at the
  selection page for everything a route writes.
- concepts/hook-surface-portability.md keeps the harness contracts and points at
  the delivery page for the layout, the routing, and the Copilot decision.
- concepts/deployment-model.md links the delivery and selection pages, and now
  says every interactive route writes the winning file, since three routes exist.
- concepts/skill-family-architecture.md and
  procedures/isolating-vs-code-from-foreign-config.md now link the new pages
  their references moved to.
- index.md lists the three new pages, narrows four summaries, and counts 32
  pages.

## [2026-10-01 22:46] lint | 0 blocking, 1 warn, 0 info

The narrow post-split lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing. The split cleared all three size infos, and no page now runs past
200 lines.

## [2026-10-02 12:54] update | What a headless Claude Code worker loads, probed on build 2.1.226

Marker styles and marker instruction files in throwaway sandboxes showed which
styles, settings, and instruction files reach a `claude -p` worker.

- entities/anthropic-claude-code.md records that `--setting-sources
  project,local` keeps the user-level settings and their style out of a worker,
  that print mode drops a malformed settings file silently, and that the
  `CLAUDE.md` search runs past the repository root and reaches the user-level
  file from any working directory under the home directory.
- concepts/claude-output-style-selection.md records that a headless worker
  honours a project selection, nested in another repository and under the
  narrowed setting sources alike.
- concepts/claude-output-styles.md records that `--append-system-prompt-file`
  loads a style body beside the style layer rather than in it.
- concepts/verification-surfaces.md adds what an eval worker inherits from its
  host and the two moves that isolate it, with the unmeasured effect on the
  prose harness's recorded results as an open question.
- index.md refreshes those four one-liners.

## [2026-10-02 12:55] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0 after concepts/verification-surfaces.md was
tightened back to the size threshold. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-03] update | Test harness vendor switch (Claude sonnet alias / Cursor auto)

Probed and recorded the shared `--vendor {claude,cursor}` worker policy for the
local eval runners.

- concepts/verification-surfaces.md: worker pin is now vendor-scoped (`sonnet`
  latest alias on Claude, `auto` on Cursor); judges inherit on Claude; Claude-only
  surfaces reject `--vendor cursor`.
- tests/AGENTS.md (new) and tests/CLAUDE.md / tests/README.md carry the operator
  matrix, auth, and skill/agent staging rules beside the sandbox.

## [2026-10-03] create | Interpreter and tool-path portability

Recorded the dated evidence behind the bash 3.2 floor now carried by the
`harness_portability` skill.

- concepts/interpreter-and-tool-path-portability.md: stock `/bin/bash` 3.2.57,
  licence why, login-shell PATH trap, and per-construct diagnostics verified by
  execution under that build on 3 October 2026.
- procedures/deciding-where-knowledge-belongs.md: See Also link to the new page
  as the worked skill-versus-wiki split.
- index.md: Concepts entry for the new page; page count to 33.

## [2026-10-04 12:32] ingest | Agent spinner run evidence and agent delegation host observations, September 2026

Imported the two anonymized raw notes captured today from a private research
archive, `raw/notes/agent-spinner-run-evidence-2026-09.md` and
`raw/notes/agent-delegation-host-observations-2026-09.md`. The run evidence got
a page of its own, the Claude Code delegation observations got a concept page,
and each other dated host observation went to the page that owns its subject.

- concepts/orchestration-failure-families.md (new: run classes and a case
  register under neutral labels, the 23 failure families with their counts and
  doctrine values, the base rates, the mechanisms observed together, and a
  recipe table with the raw note's families column; it calls the recipes
  proposed, and its confidence paragraph names the claims that cap it)
- concepts/claude-delegation-surfaces.md (new: the Workflow and Agent tool
  delegation, shell-tool, and print-mode passages, each citing its raw note
  inline, with the analyst-only list flagged as partial)
- entities/anthropic-claude-code.md (points at the new delegation page)
- entities/cursor.md (dated delegation, delivery, isolation, context-load,
  continuation, hook-event, agent-shell, and print-mode CLI observations, the
  observed reach of `readonly`, the lint-gate limit as a dated workstation
  condition, and the planned probes in its verification gaps)
- concepts/interpreter-and-tool-path-portability.md (the stock bash and python3
  as the bundled-script floor, the absent timeout commands, an observed
  confirmation of the PATH trap, and two zsh constructs that misfire in commands
  an agent runs directly)
- concepts/agent-definition-portability.md (Cursor's `readonly` lever points at
  its observed reach)
- concepts/agent-delegated-automation.md (the read-only property as per-harness
  levers beside the gate's stamp write, an open question on how the relay capped
  the verifiers in three governed runs, and a link to the new evidence page)
- concepts/instruction-defect-classes.md (a link to the new evidence page)
- index.md (two new concept entries, adjusted summaries, 35 pages)

## [2026-10-04 13:12] lint | 0 blocking, 1 warn, 2 info

The narrow post-ingest lint exited 0. The `boilerplate` warn on `log.md` and the
size info on `concepts/verification-surfaces.md` are pre-existing. The size info
on `entities/cursor.md` came with the 12:32 import, and its split is left for a
human to weigh.

## [2026-10-04 15:12] ingest | Delegation probes of Claude Code, Cursor, and Codex, 4 October 2026

Imported today's live probe results as one raw note that keeps the sub-agent
facts agent_spinner relies on apart from the CLI facts that serve the test
runner, and placed each fact on the page that owns its subject.

- raw/notes/delegation-probes-2026-10-04.md (new: both fact groups with their
  builds, plus the probe flags read from the run metadata)
- concepts/agent-definition-portability.md (two dated tables, role-level levers
  by host and mode and session-level levers, replacing the superseded Codex
  approval caveat)
- concepts/claude-delegation-surfaces.md (the print-mode spawn surface, observed
  flag behaviour with resume and stream-json events, narrowed open questions)
- entities/cursor.md (print-mode roles, tools, Task record, delivery, goal tools,
  permission file, resume, and stream events; the builds comparison and the
  verification gaps rewritten, the deny-entry question settled)
- entities/anthropic-claude-code.md (deployed roles and skills reaching a
  sandboxed session, and the scratch configuration directory that kept them out)
- entities/openai-codex.md (binary path corrected to
  `Contents/Resources/codex-cli/bin/codex`, per-run project trust, role sources,
  sub-agent and goal tools, headless runs through `codex exec`)
- concepts/skill-load-paths.md (a Codex project skill found under `.agents/skills/`)
- concepts/verification-surfaces.md (deployed roles and skills among what a
  worker inherits)
- index.md (seven summaries refreshed)

## [2026-10-04 15:13] lint | 0 blocking, 1 warn, 3 info

The narrow post-ingest lint exited 0, and markdownlint passed on every file the
ingest touched. The `boilerplate` warn on `log.md` is pre-existing. The size info on
`concepts/verification-surfaces.md` is pre-existing, the one on
`entities/cursor.md` came with the 12:32 import and grew with this one, and the
one on `entities/openai-codex.md` is new with this ingest. Both entity splits
are left for a human to weigh.

## [2026-10-05 16:28] update | Claude-only surfaces now include natural_language

- concepts/verification-surfaces.md (`natural_language` added to the Claude-only
  surfaces parenthetical)

## [2026-10-05 20:07] update | Headless outputStyle selection re-checked on build 2.1.289

- concepts/claude-output-style-selection.md (build 2.1.289 still applies a
  project `outputStyle` on the same marker route the 2.1.226 probe used, observed
  on 5 October 2026 through the `natural_language` harness preflight)
- index.md (selection-page one-liner and Last updated)

## [2026-10-05 20:08] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-06 15:59] update | Toolchain floor owns remaining standing tools

- summaries/ai-modules-repository.md (toolchain passage now describes the
  charter's delegation to the `make install` floor, the instruction-file
  inventory, and the deploy script's `jq`, `perl`, and `rsync` startup gate)
- index.md (Last updated)

## [2026-10-06 16:01] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-06 17:20] ingest | Cursor style-rule injection probes

- raw/notes/cursor-style-injection-probes-2026-10-06.md (new)
- entities/cursor.md (project always-apply `.mdc` as the injecting deploy path;
  home `rules/` and local-plugin rules settled as print-mode negatives; account
  User Rules kept as the settings-only machine-wide slot)
- concepts/output-style-delivery-design.md (Cursor row and harness-split passage)
- comparisons/system-prompt-substitution-across-harnesses.md (Cursor global-write
  row and expense paragraph)
- index.md (Cursor, delivery-design, and comparison one-liners)

## [2026-10-06 17:21] lint | 0 blocking, 1 warn, 0 info

The narrow post-ingest lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-07 08:25] update | Cursor style row built

- concepts/output-style-delivery-design.md (Claude and Cursor as the built rows;
  the content-transform passage records the Cursor generator's
  `<engineering_behavior>` rewrite beside the `replace:` route the remaining
  append-only targets still plan; the deploy script added to Derived from)
- concepts/deployment-model.md (Cursor's generated style rule among the generated
  files, the generator clause made count-free, and the `style` open question)
- index.md (Last updated)

## [2026-10-07 08:25] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-08 11:05] ingest | Cursor skill-shadowing probes

- raw/notes/cursor-skill-shadowing-probes-2026-10-08.md (new)
- entities/cursor.md (a deployed user-level skill taking the place of a staged
  copy outside the workspace, and the project-skill staging that avoided it)
- concepts/verification-surfaces.md (the two isolated prose harnesses named in
  place of the backlog pointer, and a pointer to the Cursor skill swap)
- index.md (Cursor one-liner and Last updated)

## [2026-10-08 11:06] lint | 0 blocking, 1 warn, 0 info

The narrow post-ingest lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-08 11:50] ingest | Eval-worker dependency skill reads

- raw/notes/eval-worker-dependency-skill-reads-2026-10-08.md (new)
- entities/cursor.md (three-of-three frequency for the deployed-copy read, and
  unstaged dependency skills resolving to their deployed copies)
- concepts/verification-surfaces.md (unstaged dependency skills resolving to
  deployed copies or the checkout on both vendors, and the backlog pointer)

## [2026-10-08 11:51] lint | 0 blocking, 1 warn, 0 info

The narrow post-ingest lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-08 12:03] ingest | Micro-deployed worker home probes

- raw/notes/micro-deployed-worker-home-probes-2026-10-08.md (new)
- entities/cursor.md (a project copy does not displace a deployed copy without a
  path, `CURSOR_CONFIG_DIR` leaves skill discovery on the home directory, and a
  scratch home with its `Library` linked back loads the skill deployed into it)
- entities/anthropic-claude-code.md (a scratch config directory lists project
  skills and loads a skill deployed into its own `skills/` by name)
- concepts/verification-surfaces.md (scratch home and scratch config directory as
  the way to take deployed copies out of view)

## [2026-10-08 12:03] lint | 0 blocking, 1 warn, 0 info

The narrow post-ingest lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-09 14:32] update | Per-pass micro-deployment and read check

- concepts/verification-surfaces.md (the backlog pointer replaced by the shipped
  mechanism: per-pass deployment through the deploy script, the read check that
  fails on home and checkout copies, and why it expands shell paths against the
  worker's own environment on Claude)
- index.md (Last updated)

## [2026-10-09 14:33] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-09 16:52] update | Cursor as the default eval vendor

- concepts/verification-surfaces.md (Cursor as the default vendor because its
  runs are cheaper and faster, a Claude suite as an occasional sample the
  operator asks for, and the repo rules and `TESTING.md` among the places the
  practice is recorded)

## [2026-10-09 16:53] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-09 17:16] update | Per-harness default eval vendor

- concepts/verification-surfaces.md (evals run without `--vendor`; Claude-only
  surfaces default to Claude and stop with an error on an explicit
  `--vendor cursor`)

## [2026-10-09 17:17] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-09 17:53] update | Claude runs where a test needs a Claude-specific feature

- concepts/verification-surfaces.md (a test that exercises a Claude-specific
  feature names it and runs on Claude through the vendor flag or a Claude-only
  harness, and any other Claude run waits for the operator's explicit request)

## [2026-10-09 17:54] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-09 18:10] update | Claude runs name the vendor flag

- concepts/verification-surfaces.md (a Claude run's command carries
  `--vendor claude` even on a Claude-only harness whose default is already
  Claude, so every Claude run is visible in its command)

## [2026-10-09 18:11] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-09 21:05] ingest | Cursor helper transcript probes

- raw/notes/cursor-helper-transcript-probes-2026-10-09.md (new)
- entities/cursor.md (a helper's tool calls land in its own chat transcript;
  the print-mode transcript location per chat with the parent's `session_id`
  and the helper's `agentId` as chat ids; the extra keys on a stream
  `tool_call` object)
- concepts/verification-surfaces.md (a spawned helper's reads count as the
  worker's, from Claude's stream and from Cursor's chat transcripts)
- index.md (Cursor one-liner)

## [2026-10-09 21:06] lint | 0 blocking, 1 warn, 0 info

The narrow post-ingest lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-09 22:06] ingest | Cursor print-mode shell probes

- raw/notes/cursor-print-mode-shell-probes-2026-10-09.md (new)
- entities/cursor.md (the print-mode CLI builds a shell command's environment
  from a login shell under the worker's `HOME`, where a scratch home without a
  profile resolved the stock bash; the non-login observation scoped to the IDE)
- concepts/verification-surfaces.md (the login profiles in Cursor's scratch
  home that put back the worker's launch `PATH`)
- index.md (Cursor one-liner)

## [2026-10-09 22:06] lint | 0 blocking, 1 warn, 0 info

The narrow post-ingest lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-10 18:45] ingest | Owner statements on task status rules

- raw/notes/task-status-rules-owner-statements-2026-10-10.md (new)
- concepts/task-lifecycle-and-status-rules.md (new: the intended lifecycle,
  which skill writes each status, the substantive-rewrite trigger, forward-only
  status after implementation, final archived status, link-only archive
  rewrites, the repeated-link warning as a pre-implementation prompt, and how a
  divergence shows)
- concepts/skill-family-architecture.md (related link to the new page)
- index.md (new Concepts entry, Last updated, Total pages)

## [2026-10-10 18:45] lint | 0 blocking, 1 warn, 0 info

The narrow post-ingest lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-10 18:52] update | Owner confirmation of the task status restatements

- raw/notes/task-status-rules-owner-statements-2026-10-10.md (re-ingest with
  drift: the owner's confirmation of the size test and of the follow-up-task
  routing for gaps in audited or archived work, hash refreshed)
- concepts/task-lifecycle-and-status-rules.md (confidence raised to high, the
  routing rule moved into the forward-only section, open questions settled)

## [2026-10-10 18:52] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-11 13:13] update | Readiness-loop relay and delta audit

- concepts/agent-delegated-automation.md (helper inputs now travel by path
  through exact relay files, each applied edit group receives a delta audit,
  and the remaining deletion-routing work points to its backlog owner)

## [2026-10-11 14:03] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-12 12:12] update | Frozen commitments and isolated readiness gates

- concepts/agent-delegated-automation.md (deletion and narrowing of frozen
  commitments route to the user with proof and disposition options; isolated
  gate evidence and citation refutation on the last permitted ready verdict)

## [2026-10-12 12:12] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-13 16:31] update | Bash 3.2 empty-array and EXIT-trap behaviours

- concepts/interpreter-and-tool-path-portability.md (the empty-array `set -u`
  abort with its portable copy form, and the EXIT trap that hides a `set -u`
  abort's status on the stock build with the completion-flag remedy, both
  verified under `/bin/bash` 3.2.57 and bash 5.3.9; the skill's substitute list
  noted as lacking both)
- index.md (summary of that page, Last updated)

## [2026-10-13 16:32] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-13 17:59] update | Re-audit re-open and the bash 3.2 substitutes in the skill

- raw/notes/task-status-rules-owner-statements-2026-10-13.md (new: the owner's
  statements that a re-audit re-opens an audited task and that follow-up tasks
  are kept for stalled loops and unrelated issues)
- concepts/task-lifecycle-and-status-rules.md (the re-audit re-open, the
  follow-up rule, the implemented row's writers, divergence signs, and the
  revised routing recorded under open questions)
- concepts/interpreter-and-tool-path-portability.md (the skill's substitute
  list now carries both `set -u` behaviours, so the gap note is gone)
- index.md (summary of the lifecycle page)

## [2026-10-13 17:59] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-14 19:17] update | task_implement ready-before-build admission

- concepts/task-lifecycle-and-status-rules.md (before-building admission for
  `task_implement`: admits `ready`, and `implemented` for audit-gap repair;
  default verification gate is Acceptance-named plus cheap surfaces;
  divergence signs for building on `open`/`checked` or requiring the full
  behavioral suite by default)
- index.md (summary of the lifecycle page)

## [2026-10-18 22:12] update | zsh special parameters that break agent-run snippets

- concepts/interpreter-and-tool-path-portability.md (zsh's read-only `status`
  and `PATH`-tied `path` break bash snippets that reuse those names, verified
  under zsh 5.9 and `/bin/bash`; section heading and definition widened from
  two constructs to constructs and special parameters)
- index.md (summary of that page, Last updated)

## [2026-10-18 22:13] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing.

## [2026-10-22 23:09] update | harness-prefix-only sandbox root names

- concepts/verification-surfaces.md (sandbox root names carry only the harness
  prefix; cites the 2026-10-20 guardrail-bound-surface worker observation)
- index.md (Last updated)

## [2026-10-26 08:13] update | script-default vs opt-in behavioral coverage

- concepts/verification-surfaces.md (default "run the tests" is script
  surface; full behavioral suite is opt-in measurement; dated 2026-10-25/26
  dry-run campaign evidence; open question narrowed)
- index.md (summary of that page, Last updated)

## [2026-10-26 08:14] lint | 0 blocking, 1 warn, 0 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing. The `size` info on `concepts/verification-surfaces.md` rose
with this update and stays advisory.

## [2026-10-27 11:37] update | helper returns, compaction trace, and effort levers per harness

- raw/notes/auto-check-open-weight-run-observations-2026-10-27.md (new: Cursor
  final-message returns and compaction re-delivery, OpenCode variant
  inheritance and the 32,000-token `length` finishes, Copilot's global effort
  settings)
- entities/cursor.md (a helper's final message is its whole return in the IDE;
  a compaction re-delivers the original user turn)
- entities/sst-opencode.md (subagents inherit the session's model and variant;
  a definition's `variant` needs a `model`; the empty `length` returns)
- entities/github-copilot-vs-code.md (no per-agent effort field; the two global
  settings)
- concepts/agent-definition-portability.md (the effort union reaches only Claude
  and Codex; the session or user setting is the lever elsewhere)
- index.md (summaries of the four pages, Last updated)

## [2026-10-27 11:38] lint | 0 blocking, 1 warn, 7 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing, and the `size` infos on the grown entity pages stay advisory.

## [2026-10-27 11:49] update | corrected retry count and OpenCode variant scope

- raw/notes/auto-check-open-weight-run-observations-2026-10-27.md (six
  summarized returns retried, five accepted on the closing note's summary;
  hash refreshed)
- entities/cursor.md (the same retry split)
- entities/sst-opencode.md (the ignored unknown variant is the desktop
  client's resolver behaviour)

## [2026-10-27 11:50] lint | 0 blocking, 1 warn, 8 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing, and the new `size` info on `entities/sst-opencode.md` stays
advisory.

## [2026-10-27 13:18] ingest | Cursor keychain login probes 2026-10-26

- raw/notes/cursor-keychain-login-probes-2026-10-26.md (new: the keychain
  credential store, the empty-home and linked-`Library/Keychains` probe pair,
  the optional AgentStores and IDE-state reads, and the live
  `micro_deploy(..., preflight=True)` measurement with its open-handle
  `Library` shape)
- entities/cursor.md (the scratch-home passage states that a scratch `HOME`
  authenticates with only Library/Keychains linked; the 2026-10-08 whole-
  `Library` login claim is recorded as superseded, keeping that note's citation
  for the scratch-home-state fact)
- index.md (Last updated)

## [2026-10-27 15:51] update | scope-limited uninstall on the deployment model page

- concepts/deployment-model.md (overview and the uninstall section now state
  that a scope flag limits uninstall to the scope it names while a scopeless
  run covers every scope)

## [2026-10-28 12:05] update | OpenCode rejects a flow-mapping permission value

- entities/sst-opencode.md (the `permission` value has to be a block mapping;
  a one-line flow mapping reaches the configuration schema as a plain string,
  fails its action-or-object union, and rejects the whole configuration with
  `ConfigInvalidError`; read off the desktop bundle's own agent documentation
  and configuration schema on 28 October 2026 against desktop 1.19.5)
- concepts/agent-definition-portability.md (the read-only-lever paragraph now
  says a generator writes OpenCode's `permission` object as a block mapping,
  and links the entity page that owns the fact)
- index.md (OpenCode one-liner, Last updated)

## [2026-10-28 12:06] lint | 0 blocking, 1 warn, 9 info

The narrow post-update lint exited 0. The `boilerplate` warn on `log.md` is
pre-existing, and the size infos stay advisory; the one on
`entities/sst-opencode.md` grew with this update.

## [2026-10-29 05:54] update | restore the canonical log preamble

- log.md (the preamble above the first entry restored verbatim from
  `references/template_log.md` under the classify-as-extension contract: the
  `Format:` group now carries the timestamped `## [YYYY-MM-DD HH:MM] action |
  subject` form, `rotate` joins the `Actions:` enum, the `Entries:` group gains
  its zero-change process-record clause, and the `Repair:`, `Scope:`, and
  rotation-rule groups are present at current template text, clearing the
  `boilerplate` warn; the entries below are untouched)

## [2026-10-29 20:15] update | restate hook delivery as an entry-grain merge

- concepts/deployment-model.md (the whole-key hook-merge claims replaced with
  the entry-grain merge, and Antigravity's named-key merge kept distinct from it)
- concepts/hook-delivery-design.md (the Codex hook configuration stated as an
  entry-grain merge)
- concepts/hook-surface-portability.md (the deployment model merges hook
  configuration entry by entry rather than replacing a whole key)
- concepts/output-style-delivery-design.md (the hook merge restated as the entry
  merge carrying its own `@entries:` manifest)
- index.md (hook-merge summaries refreshed, Last updated)

## [2026-10-30 21:50] update | name the branch target in agent-delegated automation

- concepts/agent-delegated-automation.md (the `git_auto_review` sentence now
  names a checked-out branch's change since the default branch beside a
  finished uncommitted change, and the page's `updated` date moves to
  2026-10-30)

## [2026-11-03 23:56] update | name the log-driven update on the deployment model page

- concepts/deployment-model.md (the overview now names update beside uninstall
  as a reader of the deploy log, the script-capability sentence gains an update
  path, and the page's `updated` date moves to 2026-11-03)
- index.md (the deployment-model summary names the log-driven update replay,
  Last updated)

## [2026-11-04 14:33] update | trigger evals on both vendors and the Cursor load record

- concepts/verification-surfaces.md (the Claude-only surfaces sentence now
  says trigger evals run on Claude and Cursor, and the page's `updated` date
  moves to 2026-11-04)
- entities/cursor.md (the print-mode passage gains the trust requirement, the
  skill-load `readToolCall.args.path` record, the shell and write
  `tool_call` record, and the documented user-level and compatibility skill
  roots, each dated with its CLI version and source kind; the page's `updated`
  date moves to 2026-11-04)

## [2026-11-05 15:45] update | OpenCode V2 agent frontmatter and plugin contract

- entities/sst-opencode.md (a Version boundary section splits the V1 and V2 generations; the agent-definitions section is rewritten for the V2 schema, the one-file-one-generation rule, the ordered `permissions` rule list, the `shell`/`subagent`/`edit` action renames, the deprecated `temperature` and `name` fields, and the reasoning-variant `provider/model#variant` form; the hooks section is rewritten for V2's setup-context hook domains and the `permission.evaluate` skip on configured denies; the page's `updated` date moves to 2026-11-05)
- concepts/agent-definition-portability.md (the tolerance taxonomy becomes two categories plus a third held open, with OpenCode moved from pass-through to ignore-unknown and the category kept defined rather than collapsed; the tool-vocabulary, read-only-lever, and variant paragraphs take the V2 names; the open-questions section records both empty categories as dated observations; the page's `updated` date moves to 2026-11-05)
- concepts/hook-surface-portability.md (OpenCode's V1 plugin contract is marked as replaced in V2, the signalling-contract paragraph drops the throw-based block, the guarantee paragraph gains `permission.evaluate`'s asymmetry and its subagent caveat, and the open questions name the V2 plugin contract as the dependency; the page's `updated` date moves to 2026-11-05)
- concepts/deployment-model.md (the generated-formats passage names OpenCode's `permissions` rule list instead of its former permission object)
- index.md (the SST OpenCode summary line names the V1-to-V2 frontmatter boundary and the ordered rule list instead of pass-through frontmatter)

## [2026-11-05 17:42] update | count three tolerance categories in the portability heading

- concepts/agent-definition-portability.md (the tolerance section's heading now
  reads three categories with occupancy marked separately, matching the three
  categories and the "third category" prose the body already defines)

## [2026-11-05 20:14] import | OpenCode 2 plugin knowledge

- concepts/opencode-plugin-loading.md (new page: the two discovery roots and
  the `plugins` array beside them, the server part as the shared surface across
  TUI and desktop, options arriving only through the `plugins` array, the
  directory-resolution failure mode under Bun, and why a deployed plugin
  directory needs no `node_modules`)
- concepts/request-concurrency-queue.md (new page: one FIFO semaphore per
  provider, request-level rather than session-level counting, the
  `http.request` / `http.response` bracket with its retry and idle fallbacks,
  the no-timeout rule, and the per-provider config precedence)
- procedures/install-a-local-opencode-plugin.md (new page: deploying a plugin
  package into the OpenCode plugin discovery root, the config-file channel a
  deployed directory needs, the restart requirement, and the manual `.ts`
  entry fallback)
- concepts/deployment-model.md (the discovery section becomes three roots and
  gains the `harness-plugins/<harness>/` plugin package root with its
  one-unit-per-package rule and its OpenCode-only target; the page's `updated`
  date moves to 2026-11-05)
- index.md (the two concept pages and the procedure page are listed, and Last
  updated moves to 2026-11-05)

## [2026-11-05 20:58] update | Name the restart command in the plugin install procedure

- procedures/install-a-local-opencode-plugin.md (the restart step and its
  pitfall now name `opencode service restart`, and the confirmation step names
  `opencode plugin list` and states that it reports the service's in-memory
  plugin set rather than rescanning the disk, so a plugin missing from it after
  a deploy reads as an unrestarted service first)
- concepts/deployment-model.md (the plugin root's membership test is the
  package manifest, so a vendor tree beside the packages is not discovered)

## [2026-11-06 11:02] update | Record the shipped status RPC and GUI panel on the concurrency queue page

- concepts/request-concurrency-queue.md (the `log` flag passage now points to a
  structured read-only status RPC with its per-provider snapshot and `changed`
  events; the panel passage moves from proposed to shipped, naming the
  `./gui-experimental` bundle, the pinned session-side tab, and the
  green/amber/red row rules; the `updated` date moves to 2026-11-06)

## [2026-11-06 14:47] update | Make the concurrency queue process-wide across locations

- concepts/request-concurrency-queue.md (the definition now says one FIFO
  semaphore per provider is shared by the whole server process and every open
  location, so a maximum caps requests process-wide; new passages describe the
  versioned `globalThis` registry, the first-instance-wins mismatch rule, the
  per-instance `changed` forwarding, and the refcounted dispose; the status
  snapshot is the same from every location; the panel now names the session
  directory as the RPC location, the slow refetch interval, and the `Status
  unavailable` failure state; dated 2026-11-06 verified facts record the
  per-location plugin instantiation and the location-routed RPC route)
- index.md (the concurrency queue summary names the process-wide shared queue
  and the registry, and Last updated moves to 2026-11-06)

## [2026-11-06 16:53] update | Replace the concurrency panel's row colours with the load scale on the concept page

- concepts/request-concurrency-queue.md (the panel passage's three-state
  green/amber/red row sentence becomes the green-yellow-orange-red load scale,
  naming the `active / max` load the active count and utilization follow and the
  `(active + queued) / max` load the queued count and demand follow)

## [2026-11-06 20:08] update | Add the window-bottom status bar to the concurrency concept page

- concepts/request-concurrency-queue.md (the desktop GUI passage now names the
  window-bottom status bar beside the side tab, its global placement including
  Home, its built-in-server read, its hidden-until-loaded and no-provider
  behaviour, and the dialog it opens; the open-questions paragraph names the
  `window.bottom` slot contribution beside the tab's `Panel` API)
- index.md (the concurrency queue summary names the desktop side tab and
  window-bottom status bar over a shared status RPC)

## [2026-11-07 16:45] update | Name the bundled run ledger on the agent-delegated automation page

- concepts/agent-delegated-automation.md (the section on where the general rule
  ships now names the bundled `scripts/run_ledger.py`, a standard-library
  program that keeps a run's records on disk and launches no helper; the
  Derived from entry carries the same description)
- index.md (the agent-delegated automation summary names the bundled run
  ledger, and Last updated moves to 2026-11-07)

## [2026-11-09 13:57] update | State the two routing cases on the agent-delegated automation page

- concepts/agent-delegated-automation.md (the advisory-direction paragraph now
  names the two routing cases: a request naming a family without naming the
  skill goes to that family, whose contract wins inside its run; and a
  family-owned job the user names the skill for keeps the family's writer as the
  only writer, with the looks at the orchestrator's level and every repair
  returning to that writer as a scope the user approves; the one-way citation
  direction and the per-harness facts sentence stay)

## [2026-11-12 05:15] update | Make the concurrency bar the only desktop surface with a combined load count

- concepts/request-concurrency-queue.md (the observability sentence names the
  bar and its dialog feed instead of the Concurrency tab; the desktop paragraph
  describes the window-bottom bar as the only persistent surface with its
  combined `X/Y` count and the six-anchor dark-green-to-dark-red scale; the
  `Slot`/`Style` paragraph drops the side `Panel` contribution)
- index.md (the concurrency queue summary names the window-bottom bar with its
  combined load count, and Last updated moves to 2026-11-12)

## [2026-11-13 23:53] update | Pin Claude eval workers to Opus at high effort on the verification surfaces page

- concepts/verification-surfaces.md (the model-pinning section now states the
  Claude worker on the latest `opus` alias at high effort, the Claude judge on
  `opus` at `xhigh`, Cursor on `auto` with no effort setting, and effort as part
  of the pinned subject in the verdict cache key, the run records, and the
  trigger-eval baseline check; it gives the reason the default left `sonnet`,
  points at the 2026-11-13 probe record for the measurements, and records that
  the CLI names no effective effort level in its init event or debug output)
- index.md (Last updated moves to 2026-11-13)

## [2026-11-14 02:39] update | Scope the effort claims on the verification surfaces page to the runners that carry effort

- concepts/verification-surfaces.md (the model-pinning heading now says that
  deterministic graders stay model-free; the claim that effort reaches the
  Claude worker and judge commands names the trigger evals' `--force-uuid`
  path, which hands skill-creator's runner the model alone, as its exception;
  the claim that run records name the worker model and effort names
  `natural_language`, whose summary and console header name neither, as its
  exception; the sentence pointing at the 2026-11-13 probe record drops the
  per-eval cost figures; the `updated` date moves to 2026-11-14)

## [2026-11-14 13:55] update | Extend the cross-setting comparison refusal on the verification surfaces page

- concepts/verification-surfaces.md (the model-pinning section now states that
  the two judge harnesses name the judge model and effort in every record, and
  that every comparison against a prior run refuses one recorded on another
  vendor, model, or effort, with the trigger-eval baseline, the wiki layer 2
  benchmark and its matching automatic baseline, and the `language_humanizer`
  re-grade as its instances)
- index.md (Last updated moves to 2026-11-14)

## [2026-11-14 16:23] update | Record the full Opus suite run and the effort variable drop on the verification surfaces page

- concepts/verification-surfaces.md (the model-pinning section now summarizes
  the 14 November 2026 full `agent_spinner` suite on Opus at high effort, 48 of
  72 graded evals passed, 16 passes and 7 failures against `sonnet`, and 20
  evals unstaged on the missing `objections` key until a later fixture fix; it
  now also states that the runners drop a host `CLAUDE_CODE_EFFORT_LEVEL` from
  every Claude worker and judge environment, because the 2.1.289 bundle's
  flag-settings path says the variable overrides effort, read from the bundle
  and not exercised by a run)

## [2026-11-14 17:39] update | Record the near-miss rule of the micro-deployment read check

- concepts/verification-surfaces.md (the micro-deployment passage now states
  that a resolved read path naming no file stays out of the artefact check only
  when it climbs with `..` or lies under the system temporary roots, and that a
  missing path anywhere else still fails closed)

## [2026-11-15 00:47] update | Record that an active goal keeps a Cursor print-mode turn going

- entities/cursor.md (the continuation passage now records that a goal armed in
  print mode kept one `agent -p` call working after its run had stopped, as an
  agent_spinner eval run of 14 November 2026 showed, and the open question
  narrows to whether a goal carries work into a separate later invocation)

## [2026-11-21 09:25] update | Source-fidelity sweep over every wiki page, with index compaction

- Baseline revision `72f2128`. Scope: all 39 content pages read in full, every
  cited raw sidecar (13 notes) and the repo files the unsourced pages rest on
  (plugins/, harness-plugins/, deployment/, tasks/, AGENTS.md, SCHEMA.md, CHARTER.md),
  by four read-only finder agents and four refute-by-default verifier agents,
  with one writer applying every edit.
- 23 pages and `index.md` changed. Defect classes fixed, with examples:
  - false superlative and stale measurement: "largest single executable file in
    the repository" and "outweighs every bundled skill script" removed from
    `concepts/deployment-model.md`; `deployment/deployment.sh` is 3,662 lines
    while `tests/wiki/layer1/run.sh` is 6,545 and bundled skill scripts total
    16,613.
  - stale mechanism: `concepts/request-concurrency-queue.md` described a FIFO
    semaphore; the shipped scheduler admits the first waiter that fits the
    concurrency, token-budget, and context gates, and also carries a circuit
    breaker, adaptive width, a subagent gate, `queueDeadlineMs`, and a reload
    grace period. `max` is the effective maximum, not the configured one.
  - wrong counts: Copilot hook locations "four" to five; the task status rule
    now includes removed steps and dropped work; the repository summary now
    names `harness-plugins/` as the second artefact source outside `plugins/`.
  - dropped conditions: the width-160 condition on the writer/verifier queue, the
    scratch-config condition on deployed roles, and the five-helper retraction in
    the Cursor compaction passage restored.
  - superseded vendor facts: Antigravity global rules are a cumulative modular
    `~/.gemini/config/rules/` directory with a 24,000-byte per-file cap, not a
    single 12,000-character `GEMINI.md`; the retired consumer Gemini CLI surface
    is distinguished from paid and enterprise access.
  - cross-page contradictions: Copilot hook sources, the Cursor isolation
    toggle, and the OpenCode hook bridge now agree across the pages that state
    them.
- Index: 39 entries before and after; entries over 220 characters 16 to 0;
  total summary characters 9,231 to 6,272; longest entry 828 to 219. Every
  rewritten entry starts lowercase to match the section register.
- Rejected after re-check: the claim that the 4 October 2026 note left
  standard-output capture unsettled (the note records the stream-json event
  shapes); the claim that the family table's "later" column sums to 23 (a
  recount of all 23 rows gives user 43, later 22, in-run 30, never 137, total
  232); and the claim that the case register's 967 helpers contradicts its rows
  (the cited note states 967, so the page reports its source faithfully; the
  row sum of 979 is an unresolved source discrepancy).
- Deliberately not done: no page was split. The 10 size advisories are accepted
  because each page carries one subject and one evidence base; `checked:` was
  left unchanged on pages whose whole claim set was not re-read by the writer,
  except `concepts/request-concurrency-queue.md`, whose claims were re-read
  against the shipped README and source on this date.
- Lint: `make lint` clean (574 markdown, 46 JSON, 407 shell, 433 frontmatter
  files). Wiki lint: 0 blocking, 0 warn, 10 size info.

## [2026-11-21 11:03] update | Remove drift-prone inventory counts and add a counting rule

- Scope: README.md, TESTING.md, AGENTS.md, CLAUDE.md, deployment/README.md,
  the discovery comment in deployment/deployment.sh, wiki/SCHEMA.md, the
  affected wiki pages, and wiki/index.md.
- Counts that had already drifted: deployment discovery "two roots" (now three,
  and the prose now names them without a number); Copilot hook locations "four"
  (now five, and the sentence now reads "these places"); version rules "five"
  (now six, and the page now says "These rules").
- Inventory counts removed where the enumeration already carries them: "six
  agent harnesses" (README), "the same two plugins", "those four directories",
  "its two siblings", "the two patterns in use" (TESTING), "four rules"
  (TESTING), "four configuration schemas plus one that is code, four signalling
  contracts" (hook surface), "five harnesses",
  "four-harness plugin ... four hook configurations", "five places" and "Eight
  events" (Copilot), "Four questions are open" and "four open verification
  gaps", "most recent 50 transitions", "eight-anchor", "newest 20" (request
  queue), "Five mechanics" (skill load), "six harnesses" (output styles),
  "Three environment variables" (OpenCode), "three escalating placements"
  (OpenCode isolation).
- Kept deliberately: the `Total pages: N` header in `index.md`, because
  `lint.py` already recomputes it against the page walk and reports a mismatch,
  which is the counting rule the header needs. The deployment root count, by
  contrast, had no such check and had already drifted.
- Counting rule added: AGENTS.md and CLAUDE.md carry "State enumerations, not
  inventory counts", with the command to run when a count is load-bearing;
  SCHEMA.md adds inventory counts of pages, skills, harnesses, and roots to the
  moving-measurement exclusion.
- Lint: `make lint` clean (574 markdown, 46 JSON, 407 shell, 433 frontmatter
  files).

## [2026-11-23 16:45] update | Bound the status utilization field and map token colour onto the load scale

- concepts/request-concurrency-queue.md: the snapshot field list now describes
  utilization as `min(1, active / max)`; the colour passages state that the slot
  count and the Util cell's colour follow the raw `active / max` ratio while the
  Util cell shows the bounded value, and the load-scale sentence gains the
  `(1 - available / capacity) * 300` token-colour mapping.

## [2026-11-23 22:49] update | Record the live dialog, counted-byte sizing, and post-compaction charge

- concepts/request-concurrency-queue.md: the config paragraph now states that the
  dialog reports the running store, that a saved maximum becomes the ceiling
  with the adaptive clamp rule, that a provider-set change defers with
  `restartRequired`, and that plugin options owning the set hide add and remove.
  The scheduler paragraph gains the counted-UTF-8-byte sizing with its raw-byte
  prefilter and declared-length branch, and the compaction cursor reset with its
  reset generation. Both carry the 2026-11-23 test source.
- index.md: the page summary names the counted-byte sizing, the post-compaction
  accounting, and the live dialog; the header date moves to 2026-11-23.
- Later the same day the review loop added that an options-owned set also
  discards a maximum edited in the dialog at the next start, so the page now
  says where a lasting maximum belongs.

## [2026-11-24 10:15] update | Record Claude Code's persisted tool-output store

- entities/anthropic-claude-code.md: a new **Oversized tool output** subsection
  states that a tool output too large to show inline is written to a file under
  the session's `tool-results/` directory, observed on 2026-11-15, and that a
  workflow reading a large file in full pages it from its own path instead; the
  `## Derived from` section carries that run's harness record as lineage.
- index.md: the header date moves to 2026-11-24.

## [2026-11-25 10:38] update | VS Code's hook location map does not close the Copilot route

Re-read `code.visualstudio.com/docs/agent-customization/hooks` and recorded what
it says about the settings switches: `chat.hookFilesLocations` is documented under
"Existing Local hooks", "Local editor settings such as `chat.hookFilesLocations` do
not configure Copilot discovery", the Copilot harness reads inline hook settings in
`.github/copilot/settings.json`, `.github/copilot/settings.local.json`, and
`~/.copilot/settings.json` plus the repository `.claude/settings.json` and
`.claude/settings.local.json`; that section also deprecates the Local harness for
February 2027 and says the location maps do not configure the shared Copilot
runtime. The page records `chat.useHooks` as a repository-and-custom-agent switch
rather than a global one, so it does not stop the harness loading a configuration.
GitHub's hooks reference was re-read the same day for the `version` field, the
PascalCase `PreToolUse` alias and its snake_case payload, and `timeout` as an
alias for `timeoutSec`.

- entities/github-copilot-vs-code.md: the adoption section replaces the
  per-path switch-off claim with the three verified statements and their source
  date, the hook roots gain the Copilot inline settings files, and `## Derived
  from` carries the re-read.
- concepts/foreign-directory-adoption.md: the isolation-switch section states that
  VS Code's maps scope the Local harness only, and the standing position gains the
  rule to read which harness a switch scopes before treating a path as closed.
- concepts/hook-delivery-design.md: the native-delivery decision keeps the native
  half and records that the switch-off half does not hold for the Copilot harness,
  with the idempotent-deny trade stated.
- procedures/isolating-vs-code-from-foreign-config.md: the rule scopes the maps to
  the Local harness, states that no documented setting stops the Copilot harness
  reading the repository `.claude` hook settings, and the two-harness pitfall now
  recommends a native config over the location map.
- index.md: the header date moves to 2026-11-25.

## [2026-11-25 13:56] update | Ship the OpenCode guardrail bridge and retire the Copilot deposit

Two passes landed after the 10:38 entry. The first shipped the OpenCode bridge
and the native VS Code Copilot hook file; the second retired the Copilot deposit
section as a state this repository no longer creates.

- entities/sst-opencode.md: records the `charter-guardrail` bridge package, its
  `permission.evaluate` hook, and the V2 `resources` shapes the envelope mapping
  reads (a shell action carries command text, an edit action carries a path
  relative to the session directory).
- concepts/hook-surface-portability.md: the bridge is recorded as shipped, the
  subagent reach stays unverified, and the OpenCode question is closed.
- concepts/hook-delivery-design.md: the ships paragraph names each configuration
  file including VS Code Copilot's `vscode-hooks.json` and the bridge package
  instead of a frozen harness count, and the `### Copilot receives every file`
  section is rewritten as retired state under `### Copilot takes only its own
  file`, closing with the filename filter, the copy-route rewrite, and the
  log-based retraction for a tree deployed before the filter.

## [2026-11-25 16:38] update | Record that harness plugin packages version themselves

The versioning contract described plugins only, leaving a package under
`harness-plugins/<harness>/<name>/` with no stated bump rule even though the
concurrency queue has been patch-bumped on nearly every commit that touched it.

- concepts/plugin-packaging-and-versioning.md: `### The versioning contract`
  gains the harness plugin package paragraph — its `version` lives in its own
  `package.json`, no manifest or marketplace repeats it, so the lockstep rule
  has no partner; a new package ships at 1.0.0 and every editing commit raises
  it. The page's `updated` date moves and `opencode` joins its tags.
- index.md: the page's summary names the self-versioned harness packages.

## [2026-11-25 17:02] update | Write the major/minor/patch ladder into the versioning contract

The contract stated that maintenance takes a patch and that a new skill advances
a plugin's minor, which left major undefined and made patch the only increment an
agent ever had a reason to choose.

- concepts/plugin-packaging-and-versioning.md: `### The versioning contract`
  gains the caller-facing ladder — major for a broken reference, deployment, or
  caller; minor for a pure addition; patch for unchanged contracts — with the
  `0.15.x` history named as the case the distinction exists for. The harness
  package paragraph defers to that ladder instead of naming its own increments.

## [2026-11-26 00:20] update | Move deploy state into the home directory and ship the Antigravity style rule

The deployment script's per-machine state left the checkout: the tracked conf
became a committed template, the uninstall manifest moved to
`~/.ai_asset_deploy/deployed.log`, and Antigravity gained a generated style rule.

- concepts/deployment-model.md: the definition and per-tool configuration
  sections name `~/.ai_asset_deploy/config` and `~/.ai_asset_deploy/deployed.log`
  with the template fallback, and `## Derived from` points at the template.
- concepts/output-style-delivery-design.md: the Antigravity row records the rule
  file at both scopes and the 24,000-byte cap, the built-rows paragraph names
  Claude, Cursor, and Antigravity, and the marked-block section is retitled as
  the unshipped alternative.
- entities/google-antigravity.md: the four current surfaces, the modular rules
  directory beside the four standalone global files, and the discard rule.
- concepts/antigravity-global-roots.md: `### Everything else converges` names
  the modular directory beside the four standalone files.

## [2026-11-26 00:35] update | Report the shadowed output style and caveat the global merge

The Claude style deploy reported its `outputStyle` merge as success even when a
project settings file outranked it, so a style that never took effect looked
delivered. The deploy now reports what it can read and states the override for
everything it cannot.

- concepts/deployment-model.md: `### Per-tool configuration` describes
  `style:<name>` as the style a Claude deploy merges at its scope, with the
  three-file precedence chain and the project-level override; `### Global scope
  is a default, not a guarantee` names the project-dir shadow check, the global
  check of this checkout, and the unconditional user-level caveat.
- concepts/output-style-delivery-design.md: the Claude row of `### What the
  deploy writes per target` names the merge target, the three-file chain, and
  the project-level override.
- comparisons/system-prompt-substitution-across-harnesses.md: the Claude row of
  `### What a global deploy has to write` names the user-level key and the
  project-level override.

## [2026-11-26 02:54] update | Deploy the output style to Copilot in VS Code

The deploy script gained a VS Code style arm: a generated instructions file at
Copilot's own user-profile and project roots, plus a `--global` settings-map
merge that keeps the Claude rules folder out of what the editor forwards.

- entities/github-copilot-vs-code.md: `### Instruction roots` records the
  `*.instructions.md` forms at both scopes, the `chat.instructionsFilesLocations`
  default map, and the user root's cross-workspace reach with no general
  precedence order across instruction files; `### Adoption of the Claude tree`
  states that the instructions setting forwards to Agent Host harnesses
  including Copilot while the hook setting does not configure Copilot discovery,
  and that setting `~/.claude/rules` to `false` closes that route; the
  verification dates and `## Derived from` name the 26 November 2026 sources.
- concepts/output-style-delivery-design.md: the Copilot in VS Code row records
  both destinations, the settled filename, and the `--global` settings write;
  the built-rows paragraph names it among the shipped rows; the content-transform
  section and `## Derived from` name its generator.

## [2026-11-26 04:05] update | Correct the VS Code instructions-map reach on two pages

The VS Code output-style change proved that `chat.instructionsFilesLocations`
reaches Copilot through the editor's forwarding, so two pages that stated the
reverse are corrected.

- concepts/foreign-directory-adoption.md: the two maps now part company at the
  harness boundary — the hooks key scopes the Local harness only, while the
  instructions key is forwarded to Agent Host harnesses including Copilot — with
  the cost of disabling a documented default named.
- procedures/isolating-vs-code-from-foreign-config.md: the rule and its paragraph
  are split the same way, and the unverified sentence is replaced with the
  forwarding statement from the migration page.

## [2026-11-26 04:48] update | Correct the Codex instructions-slot and personality account

The Codex output-style deploy re-derived the model catalog from an installed
build, which settled three stale passages on the entity page.

- entities/openai-codex.md: `### The single instructions slot` records
  `model_messages.instructions_template` as the cache field carrying each
  model's instructions text, stamped with its fetching client version, while
  `codex debug models` remains the authoritative render (verified 26 November
  2026); the heading inventory records `# Destructive actions` as a heading some
  models carry rather than a universal member; `### Personality, verbosity, and
  profiles` records `personality` as a deprecated compatibility setting whose
  `friendly` and `pragmatic` values no longer select a style, sourced from the
  configuration reference's `personality` entry (25 November 2026).

## [2026-11-26 10:55] update | Record prompt independence as a verification rule

The `agent_spinner` eval-prompt rewrite produced one durable test-design rule:
a prompt that states the rule its eval is graded on makes the eval vacuous,
because the run complies with the prompt whether or not the skill carries the
rule.

- concepts/verification-surfaces.md: `### A prompt that states the rule
  measures the prompt, not the skill` records the two-question selector, the
  two worked boundaries, the requirement that an exact graded label live in the
  skill, and the measure-before-and-after method that keeps a post-rewrite fail
  attributable.

## [2026-11-27 07:54] update | Settle log entries at commit and keep session detail out

The log preamble and the schema now scope append-only to settled entries, fold
a correction into the open entry for its work unit, log a lint run only when it
changed files, and keep the session and any redaction out of the record.

- log.md: preamble rewritten to the settled-entry, folding, lint-only-on-change, session-detail, and redaction rules
- SCHEMA.md: `## Conventions` log bullet rewritten to the settled-entry trigger, and a session-detail bullet added beside it

## [2026-12-01 17:45] update | Densify the concurrency activity feed and name each queue reason

The concurrency page now records the seven-cell feed row, the session cell as
title plus project with the agent in its own column, the recorded queue gate with
its five labels, and the retained and rendered windows by constant name rather
than frozen counts.

- concepts/request-concurrency-queue.md: feed field list, session-cell wording, seven-cell row order, gate labels, and constant-named windows rewritten in place; `updated` bumped

## [2026-12-01 18:27] update | Split the concurrency bar's summary from the dialog's snapshot

The concurrency page now records the bar's compact `summary` subscription, the
dialog's full `status` subscription, the coalesced refetch window, and session
details bounded to the rendered transition window.

- concepts/request-concurrency-queue.md: status-path, bar-subscription, and session-detail passages rewritten in place; `updated` kept at the ship date

## [2026-12-03 09:40] update | Record the per-session usage read on the OpenCode page

The OpenCode entity page now records the verified per-session token read: the
`session.get` call and its `TokenUsageInfo` categories, the plugin context's
`ctx.session.get`, and the schema `total` that sums the five categories, dated
and sourced to a live 2.2.5 probe and the client's generated types.

- entities/sst-opencode.md: a `### Session usage` subsection added under Key facts and dates; `updated` bumped

## [2026-12-03 11:25] update | Cursor print-mode workspace trust across builds

The hard `Workspace Trust Required` block recorded for build 2026.10.01 did not
reproduce on 2026.11.22-e9042b2, which completed print-mode runs without
`--trust` in never-used plain and git workspaces while still printing the
prompt once on a session's first invocation. The harness now pins `--trust` on
the Cursor print command so a headless verdict does not depend on machine trust
state.

- raw/notes/cursor-print-mode-trust-probes-2026-12-03.md: the probe record, its facts, and the consequence
- entities/cursor.md: the print-mode trust passage updated with the 2026-11-22 observation; `updated` and `checked` bumped
- concepts/verification-surfaces.md: a passage on the pinned `--trust` flag and the trust-versus-auth distinction; source added, `updated` bumped
- index.md: the Cursor and verification-surfaces entries widened to name workspace trust

## [2026-12-03 15:46] create | Macro-loop step bounds and retry budget

A macro step's wall-clock bound and its `on_error retry(n)` cap draw on one
per-step retry counter: the runtime re-dispatches once at the bound and
increments `retries`, so `retry(1)` leaves no policy retry and `retry(2)` leaves
exactly one. The page records that mechanism, the skip/escalate/stop postures,
and the rule that a bound is measured rather than guessed.

- concepts/macro-loop-bounds-and-retry-budget.md: new concept page
- index.md: the new page listed under Concepts
- concepts/opencode-plugin-loading.md: related-concept link added; `updated` bumped

## [2026-12-03 17:16] update | Macro-loop bound page source references corrected

The bound page's `DEFAULT_BOUND` citation points at the modules that actually
define it and give it to a step, instead of the expander that does not carry
the constant.

- concepts/macro-loop-bounds-and-retry-budget.md: `DEFAULT_BOUND` reference moved to `language/ast.ts` and `language/parser.ts` in the Definition passage and the Derived-from list

## [2026-12-03 19:16] create | Macro-loop lane isolation

The runtime gives each parallel lane its own worktree and branch and folds its
commits back deepest-first, so concurrent children never share an index. The
page records the hierarchical lane key, the seed commit that makes a dirty run
tree part of the run's history, the fold and push retry, and the worktree
retention cases.

- concepts/macro-loop-lane-isolation.md: new concept page
- concepts/macro-loop-bounds-and-retry-budget.md: Related-concepts link to `concepts/macro-loop-lane-isolation.md` added
- index.md: the new page listed under Concepts; page total bumped

## [2026-12-04 16:59] session-wrapup | 3 new, 1 extended, 0 contested

The wiki now records the harness-presets research, the measured answer to the
OpenCode context-plugin question, and the read-only measurement procedure, plus
the OpenCode step-timing and hook surfaces they rely on.

- raw/papers/freehand-bitter-lesson-agent-harnesses.md: the paper's thesis, design, ablation numbers, and verbatim excerpts
- raw/notes/opencode-session-latency-2026-12-04.md: the dated read-only measurement and its aggregation pitfall
- concepts/harness-presets-and-model-agency.md: new concept page
- queries/opencode-context-metrics-plugin.md: new query page
- procedures/measure-opencode-session-latency.md: new procedure page
- entities/sst-opencode.md: session step timing and the context, HTTP, and tool-transform hook surfaces added; `updated` bumped
- index.md: three pages listed; page total and last-updated bumped

## [2026-12-04 23:36] update | Auxiliary requests hold slots and are admitted first

The queue page now records that title, compaction, and generate requests take a
concurrency slot, are admitted ahead of a waiting primary, stay exempt from the
context-in-flight cap, and are freed before their headers by the
`scheduler.auxiliaryLeaseMs` admission lease. The retry passage states that a
retry never releases an auxiliary slot.

- concepts/request-concurrency-queue.md: the auxiliary-request definition passage and the retry-attribution passage rewritten; `updated` and `checked` bumped

## [2026-12-05 08:40] update | Auxiliary lease is default-only

The queue page now records that `scheduler.auxiliaryLeaseMs` must be at least the
client's 300000 ms header timeout; the settings save rejects a shorter value, so
the lease never frees a request the client still considers alive.

- concepts/request-concurrency-queue.md: the admission-lease passage states the minimum and the save rejection; `updated` and `checked` bumped

## [2026-12-05 21:01] update | An idle child is a lost return

The bounds page now records that the step bound is the last resort rather than the
first test: a dispatched child that goes idle with no return fails at a 60-second
grace period, through the spawner's `state` liveness seam and the
`experimental.idle` background record, while a busy child, a retrying one, and one
with background work still running keep waiting. It also states the restart
behaviour: the tick persists the background flag, and a background child whose
idle event was missed across plugin downtime is failed at the grace period.

- concepts/macro-loop-bounds-and-retry-budget.md: the reconcile passage, the new idle-without-return section, and the derived-from list updated; `updated` bumped
- index.md: the page summary widened; `updated` bumped

## [2026-12-05 22:39] update | git_auto_review states its inline run mode

The agent-delegated-automation page now records that `git_auto_review` keeps
its one-gate, one-writer, refute-by-default shape on a host with no spawn
surface: the run composes the same gate, verifier, and fixer prompts in its own
context, writes each role's record to its relay file, and records
`gate-mode inline`, while a helper that fails to spawn on a spawn-capable host
still stops under `spawn-failure` rather than falling back to inline.

- concepts/agent-delegated-automation.md: the `git_auto_review` paragraph carries the inline-mode and spawn-failure distinction; `updated` bumped

## [2026-12-06 15:12] create | Macro-loop hot swap

Records how a running macro adopts an edited spec at the next tick: the
hash trigger and its reload point between reconcile and answer consumption,
the frozen definition that refuses any rewrite of executed or in-flight work
(node id included, because a renumber is the signal that work was inserted
before executed work), the merge and re-index of carried `do` iterations, the
re-deciding of repeat rounds from `decidedRounds` alone, the budget copy that
lifts a budget pause without re-arming the counters, and the three refusals
that are retried every tick. It also records why the trigger is the spec text
rather than the resolved work set, and which surfaces stay out of scope.

- concepts/macro-loop-hot-swap.md
- concepts/macro-loop-lane-isolation.md: inbound link to the new page; `updated` bumped
- index.md: the page listed; `Last updated` bumped

## [2026-12-06 17:23] update | Breaker recovery on a cancelled 2xx body

The queue page now records what closes a half-open circuit: a probe's `2xx`
closes it, and a `2xx` body counts as a success whether it is read to the end or
cancelled by the client after it delivered a chunk, because the runtime cancels
a completed provider stream instead of reading it to `done`, while a body
cancelled before any chunk is not a success. The retry-attribution passage now
states that a completed `2xx` auxiliary body prunes its own attempt record, so
the retry that follows it releases the primary record instead of nothing, and
scopes the shadowing case to an auxiliary request that keeps its record: while
it is in flight, on a response error, on a cancel before any chunk, and on a
non-`2xx` body completion. The same re-check corrected the breaker's opening
rule: the page said two consecutive stalled attempts, where the shipped default
`threshold` is 3.

- concepts/request-concurrency-queue.md: the breaker passage names what counts as recovery evidence and the shipped `scheduler.breaker.threshold` default, and the retry-attribution passage names the completed-`2xx` record prune and the narrowed shadowing cases; `updated` and `checked` bumped

## [2026-12-06 19:15] update | Hot swap states what the spec file is

The out-of-scope paragraph now separates the two mechanisms that duplicate the
file edit from the two that would change a run's identity, and states that the
spec file is the run's plan source, so every live run reading that path adopts
the edit or refuses it and a shared spec file changes every run of it.

- concepts/macro-loop-hot-swap.md: the out-of-scope paragraph rewritten

## [2026-12-06 20:16] update | The package root entry needs its own gate

The loading page now records why a package root `index.ts` needs explicit
coverage: it is the `exports["."]` target the loader evaluates, yet a `tsconfig`
`include` that names only `src`, `test`, and the build config leaves it
untypechecked, and an existence-only test lets a drifted re-export ship. Listing
the root entry in `include` plus a strict-equality test against `src/index.ts`
closes both gaps.

- concepts/opencode-plugin-loading.md: new **Package entry coverage** paragraph with the verified packaging rule; `updated` and `checked` bumped

## [2026-12-06 20:58] update | Lane cleanup records its failures

The push-and-cleanup section now states what a lane cleanup logs on each
outcome: `lane_removed` for a successful removal, `lane_remove_failed` with the
lane, worktree path, and git error for a failed one, `lane_branch_delete_failed`
with the lane and branch for a failed local deletion, and
`lane_remote_delete_failed` for a failed remote deletion. It also records that a
completed run with a surviving worktree appends one `lane_cleanup_pending` line
per lane with a `reason` of `removal_failed` or `retained`, so a failed cleanup
no longer outlives the run silently.

- concepts/macro-loop-lane-isolation.md: the push-and-cleanup section names the cleanup events and the completed-run leftover line

## [2026-12-06 21:48] update | The request queue's reload and dispose lifecycle

The queue concept page now records the hardened reload lifecycle: the
per-session entry bookkeeping and one attempt counter live on the shared store,
each instance tags its entries with an identity token, and a dispose releases
only entries whose token is no longer live. It also records that a failed
adoption keeps one limiter set and that a genuine reload applies the config
file's budgets and scheduler settings.

- concepts/request-concurrency-queue.md: the shared-store paragraph rewritten with the live-token, one-limiter-set, and genuine-reload rules, plus a 2026-12-06 verification line

## [2026-12-07 11:26] create | Macro runs publish to a cross-repository registry

The new page records the registry that makes run discovery cross-repository:
one JSON file per run under a store outside any checkout, published by
`startRun` and by every tick through an error-swallowing helper, pruned per
ticker cycle after seven days for terminal runs. Liveness is computed at read
time from the tickable flag and the heartbeat age, with a two-minute stale
threshold and a `unregistered` label for disk-discovered runs. The page also
carries the worktree-to-main-repository match, the disk fallback, the filter
and mode rules, and the tool, command, CLI, and RPC over one service query.

- concepts/macro-loop-run-registry.md
- concepts/macro-loop-lane-isolation.md: related-concepts link to the registry page
- index.md

## [2026-12-07 13:07] update | A step's bound excludes operator-wait time

The bound page now records that the bound measures active work rather than raw
dispatch-to-now time: the runtime excludes every stretch the run is paused or
awaiting an operator answer and every stretch a dispatched child spends waiting
on a host question prompt. The `## Definition` passage no longer describes a hard
kill measured from the dispatch instant or a raw `dispatchedAt + boundMs` check;
it names `boundElapsedMs` as the paused-excluded read, the per-dispatch
`boundPausedAt`/`boundPausedMs` interval, the transition sites that open it, the
first-observed-question opening at `run.lastTickAt`, and the shared read
`macro status` prints.

- concepts/macro-loop-bounds-and-retry-budget.md: the definition, the reconcile, and a new excluded-interval passage rewritten; derived-from names `state.ts` and the `questionPending` poll

## [2026-12-07 13:50] update | The bound page marks child-question detection as unverified

The excluded-interval passage no longer asserts that the host surfaces a child
blocked on its question prompt as a permission request whose `action` is
`question`. It now names that mapping as a verification gap: the only evidence in
the repository is the stub host in `deps.test.ts`, and no provider documentation
was checked, while the read fails safe because an absent or unmatched request
leaves the wait inside the bound clock.

- concepts/macro-loop-bounds-and-retry-budget.md: the excluded-interval passage qualifies how a child question is detected

## [2026-12-07 16:55] update | The queue page records the runtime and load-path edges

A new passage states the edges the package now pins: a `wait`-mode open arms the
cooldown timer through `schedule`, `agingMs: 0` disables the aging window in both
gates, a straggler stall leaves the reported consecutive-stall count unchanged,
a `contextCeiling` below a positive `contextCapacity` is rejected on the load path
and clamped in a direct construction, a `429` body is read under a 250 ms bound,
a malformed config file leaves the plugin on its defaults, and
`subagents.max: 0` loads as no gate.

- concepts/request-concurrency-queue.md: the runtime-edge passage added after the breaker and subagent paragraphs; verified against the scheduler, config, budget, store, and plugin tests

## [2026-12-07 18:26] update | The queue page covers a 429 body another consumer holds

The `429` passage now says a body another consumer already holds is classified
as capacity pressure on the same path as a body that never emits, because its
clone cannot be read either.

- concepts/request-concurrency-queue.md: the `429` body sentence extended with the held-body case; verified against the package's plugin test

## [2026-12-07 19:03] update | The queue page covers bounded session lookups and tab persistence

The `sessionDetails` passage now says each session has at most one lookup in
flight and each lookup is bounded to 2 s, below the 5 s refetch interval, so a
hung lookup renders the bare ID for that round and the next round retries it.
The dialog passage says both tab panels stay mounted behind an inline `display`,
so a tab switch keeps unsaved config edits, and a failed config load offers a
Retry control.

- concepts/request-concurrency-queue.md: the `sessionDetails` paragraph extended with the single-flight and timeout bound; the config-tab sentence extended with tab persistence and the retry control; verified against the package's sessions and panel tests

## [2026-12-07 20:21] update | The queue page states what a bounded session lookup does when it times out

The `sessionDetails` passage now describes the single-flight lookup by what it
does rather than by an in-flight counter: overlapping refreshes share the one
lookup while it runs, a lookup that exceeds the 2 s bound is abandoned, its
result is discarded, it renders the bare ID for that round, and the next round
starts a fresh `get`.

- concepts/request-concurrency-queue.md: the `sessionDetails` paragraph restated around the abandoned-lookup and fresh-retry behaviour; verified against the package's sessions describer and its comment on the lookup bound

## [2026-12-07 21:05] update | The queue page states the fan-out ceiling in live permits

The `subagents` sentence now says the plugin caps how many live child-session
permits exist at once and that `hostAware` lowers that permit ceiling from the
host's load average, so the ceiling's unit matches the package's corrected help
text and JSDoc, which count permits rather than child sessions. The paragraph
also records the gate's permit accounting and lifecycle: two permits bound to
one child occupy two slots while the panel counts one child, dropping the
`subagents` section cancels every queued launch, and the early-idle set is
capped at 256 entries whose eviction leaves the session holding its permit
until its next idle event.

- concepts/request-concurrency-queue.md: the `subagents` sentence restated in live permits, and the gate's permit accounting, cancellation, and early-idle bound recorded beside it; verified against the package's subagent gate, its panel tests, and its README

## [2026-12-07 22:34] update | Background work crosses the plugin-location boundary

The liveness account now names the location boundary: the idle hook runs in the
plugin instance for the child's own worktree, so a lane child's background work
is invisible to the instance ticking the run. A marker under the run directory
keyed by the child session carries the observation across that boundary, the
reader ignores a marker from another process by pid and start time, a dispatch
clears it, and the session tree remains the fallback for subagents. The
persisted background flag survives between ticks but not a server restart for a
shell: the new process ignores the old marker and its first definite observation
clears the flag, while a still-running subagent is held by the session tree. A
new passage records the retry dispatch adopting a valid late return for a
lost-return failure instead of re-dispatching.

- concepts/macro-loop-bounds-and-retry-budget.md: the liveness paragraph and a late-return passage rewritten; derived-from names `background.ts` and the new record flags

## [2026-12-07 22:52] update | The queue page narrows its forgiving load to a file that fails to parse or whose root is not a JSON object

The load-path sentence now limits the forgiving load to a config file that fails
to parse or whose root is not a JSON object, which leaves the plugin on its
defaults and reports the failure, while a file whose values fail validation still
rejects setup with the validator's message. That matches the guarded
`loadConfigFile()` call and the resolvers that run outside it.

- concepts/request-concurrency-queue.md: the forgiving-load sentence narrowed to a file that fails to parse or whose root is not a JSON object, with value-invalid files recorded as still fatal; verified against the package's load path and plugin test

## [2026-12-07 23:58] create | Macro runs are owned by the process that started them

The wiki now records why the macro ticker visits only the runs a server process
started or resumed, and why a run discovered after a restart waits for
`macro resume` instead of being adopted on boot. The new page states the
process-local tickable set, the removed boot tick, the collision between the
host resuming a busy child and a boot tick dispatching a second one, and the
`resume` adoption path that also accepts a run left `running`. It links the
registry's stale-heartbeat label and the bounds retry to the same ownership
rule.

- concepts/macro-loop-run-ownership.md: new concept page
- index.md: link the new page beside the other macro-loop concepts

## [2026-12-08 16:35] update | The plugin packages have their own gate

`TESTING.md` and the standing repo rules now say which gate a change runs, not
just what the default gate is: a change under `harness-plugins/**` runs
`make plugin-test` because `make test` never reaches the Bun suites, and a
change that also moves a harness, a script, or repo tooling runs both. The
verification-surfaces page records the plugin-package surface and names the
failure it prevents, a review that runs `make test` on a plugin-only diff and
reports a clean gate without compiling or executing the changed code.

- TESTING.md: the harness-plugin section states the required gate, the coverage section chooses the gate from the change's surface, and the running-tests block adds `make plugin-test`
- AGENTS.md: the "tests" rule and the Bun-inside-plugins bullet require `make plugin-test` for a plugin change
- concepts/verification-surfaces.md: new "plugin-package surface" section

## [2026-12-08 17:03] update | An idle macro child is nudged once before the lost-return failure

The liveness account now records the one-shot nudge that precedes a
`return_missing` failure. A definite idle child with no live work and no return
gets one prompt after the first grace window, naming the step, the session, and
the canonical mailbox path and asking for its return without redoing work. The
failure is measured from that nudge one grace window later, so a child that
answers the nudge settles without a retry. The page records the nudge's
evidence boundary: it is sent only when the session tree reads definitely empty
and no background work is held, while an unreadable tree holds the step, and a
child blocked on the host question prompt or a paused run is never nudged. It
also records the one-nudge-per-dispatch marker and its reset on re-dispatch, and
the `nudge_failed` path for a session that cannot be woken. The background
decision is described as ORing the hook set and the cross-location marker only,
with the session-tree result reported separately as `liveDescendant`.

- concepts/macro-loop-bounds-and-retry-budget.md: the idle-child section rewritten for the nudge, the background decision separated from the session-tree result

## [2026-12-08 21:19] update | The ownership page names the live symbols and marks its resume claim unverified

The ownership page now names the symbols that actually run: `activeRunsIn(root)`
serves `findReturnTarget`, and `isActiveRun(state)` is the registry's disk
discovery behind `discoverRepoRuns`, in place of the `activeRuns(repo)` name the
ticker no longer calls. It also states the host-resume mechanism as a
verification gap rather than an established fact, since the incident the page
records is the repository's only evidence and neither provider documentation
nor the OpenCode source has been checked for it, and the page's `confidence`
drops to `medium` because the duplicate-dispatch argument depends on that
unverified resume.

- concepts/macro-loop-run-ownership.md: the disk-discovery passage names `activeRunsIn`, `isActiveRun`, and `discoverRepoRuns`; a verification-gap paragraph caps `confidence` at `medium`

## [2026-12-08 22:39] update | The ownership page cites only what the plugin-loading page records

The host's half of the restart collision is stated as the page's own unverified
premise rather than as a contract the plugin-loading page records. That page
supports only that plugin `setup` runs at every server start, so the
cross-reference is narrowed to that fact, and the Related-concepts entry describes
the page the same way.

- concepts/macro-loop-run-ownership.md: the host-recovery cross-reference narrowed to the `setup`-at-startup fact, with session recovery left as the unverified premise; the Related-concepts line matches

## [2026-12-08 23:37] update | The hot-swap page records the bounds-only exception to the frozen boundary

A `bound=` edit now applies to frozen work: the frozen key excludes every bound,
so a bounds-only swap reaches an in-flight child, a pending record, and a carried
`do` iteration while every other frozen rewrite stays refused. The page states
the exception and no longer lists `bound` among the frozen fields, and the
Related-concepts entry no longer calls the bound a value a reload refuses to
change.

- concepts/macro-loop-hot-swap.md: the intro, `## The frozen boundary`, and the Related-concepts line state the bounds-only exception; `updated:` bumped to 2026-12-08

## [2026-12-08 23:57] update | A stopped macro run is inert until resume

A stopped run no longer stays active. `isActiveRun` returns true only for
`running`, `paused`, and `awaiting_operator`, so the stop tick is the last tick a
stopped run receives: its heartbeat stops, it writes no further log line, and it
adopts no spec edit. The stop tick also skips the hot-swap reload, so a
`hot_swap_rejected` can no longer land after the `stop` record. A stopped
resume applies a pending spec edit before `resumeStopped` re-exits the repeat
that stopped the run, so a widened `max_rounds` still re-opens the rounds.

- concepts/macro-loop-run-ownership.md: the tickable-set passage states that a stopped run is not active, and the resume passage records the early reload
- concepts/macro-loop-hot-swap.md: the reload-point and refusal passages state that a stopped run is inert and receives its reload from `resume`

## [2026-12-09 09:51] update | A stopped macro run's abandoned child is archived and re-interrupted

A child a stop, a policy stop, a bound overrun, or a lost return left behind is
now recorded in the run's `abandonedSessions` set and archived at the host, and
the `prompt` hook re-interrupts it and logs `post_stop_resume` if the host
resumes it anyway. The ownership page's consequence sentence states the plugin's
half, keeps the host's resume policy as the unverified premise, and names the
archive as the guard that prevents the resume.

- concepts/macro-loop-run-ownership.md: `## Consequences for the harness` states the abandoned-child record, archive, and re-interrupt; `## Derived from` adds the terminal sites and the guard module; `updated:` bumped to 2026-12-09

## [2026-12-09 11:17] update | A bound overrun is its own event and hands a checkpoint to its retry

A child killed at its bound now logs `bound_overrun` with its step, verb,
attempt, retries, tokens, and duration, and the killed attempt's work is
checkpointed under the run directory. The retry's brief carries a prior-attempt
block naming that checkpoint, the verb, duration, and tokens, so the new child
continues from what the previous attempt established instead of repeating it. A
failed checkpoint write logs `checkpoint_failed` and still retries.

- concepts/macro-loop-bounds-and-retry-budget.md: `## Definition` states the `bound_overrun` event, the checkpoint hand-off, the `priorAttempt` gate, and the `checkpoint_failed` fallback; `## Choosing a bound` names `bound_overrun`; `## Derived from` adds `checkpoint.ts` and the `priorAttempt` field; `updated:` bumped to 2026-12-09
- concepts/macro-loop-bounds-and-retry-budget.md: `## Definition` states the event carries tokens with their source (`measured` or `unreadable`)

## [2026-12-09 15:23] update | A bound warning asks a child to return before its bound kills it

A dispatched macro child that reaches 75% of its bound with no return now emits
one `bound_warning` line and receives one prompt asking it to checkpoint and
return. The warning fires regardless of the liveness read, so a busy child
burning its bound on a sleep or a stalled wait is warned; it never fails,
interrupts, or re-dispatches the step, and the bound stays the only kill. The
child brief now forbids sleeping, polling, or waiting for a clock time inside a
step, and the README states that rule and separates the unconditional
`bound_warning` prompt from the idle-gated lost-return nudge.

- concepts/macro-loop-bounds-and-retry-budget.md: `## Definition` states the `bound_warning` event, its 75% fraction, its one-shot `boundWarned` flag, and that the bound stays the kill; `## An idle child is a lost return` separates the unconditional `bound_warning` from the liveness-gated lost-return nudge; `## Derived from` names the warning branch and the `boundWarned` field; `updated:` bumped to 2026-12-09

## [2026-12-09 16:41] update | A bound warning is suppressed while an excluded interval is open

The `bound_warning` prompt at 75% of a step's bound is now gated on the record
carrying no open excluded interval, so no warning is sent while the run is
paused or awaiting an operator answer or the child is blocked on a host
question prompt, and it fires on the first tick after the interval closes whose
consumed time has reached the fraction, with the paused stretch banked out of
the consumed time. The warning is still independent of the liveness read; the
open interval, not liveness, is what suppresses it. The earlier entry that
called the prompt unconditional recorded the state before this gate, and the
concept page now states the gate.

- concepts/macro-loop-bounds-and-retry-budget.md: `## Definition` states the open-interval gate on the `bound_warning` branch and the first-tick observation condition (the first tick that observes the consumed time at or past the fraction); `## An idle child is a lost return` replaces "unconditional" with "independent of the liveness read" and names the open-interval suppression and the between-tick step-over (a bound whose last quarter falls entirely between two ticks steps past the window and sends no warning)

## [2026-12-09 23:53] create | A repeat carries its audit findings into the next round

A repeat's next round now receives the prior round's deciding return in its
brief: the audit's return for `audit_stamped` or `findings_zero`, the review's
for `review_clean` or `no_bugs`, and the round's last step for a
`status_is(...)` token. The return contract gained an optional `findings`
string beside the one-line `summary`, the step record persists it, and the brief
renders it under `Carried findings from that return`, so a fixer works the
audit's own verdict instead of re-deriving the gaps from the task text. The
predicate still reads `summary` alone, so a findings value can never satisfy the
repeat.

- concepts/macro-loop-findings-relay.md: created; states the missing channel, the `findings` return field, the deciding-step selection, the brief's prior-round block, why a separate field keeps the verdict line apart from the work list, and the related repeat concepts
- concepts/macro-loop-hot-swap.md: `## Re-deciding repeats` links the carried-findings channel and notes that a reload which changes the deciding step changes the return the next round receives; `updated:` bumped to 2026-12-09
- index.md: added the page under Concepts

## [2026-12-10 04:56] update | Every repository-scoped run tool takes a repo

Each run tool in `macroTools` now takes an optional `repo` resolved against the
server's `baseDir`, so an agent reaches a run in another checkout or worktree
from the tool surface instead of falling back to the shell. `macro_run` resolves
the macro name against the target repository's `.opencode/macros` store as well.
The empty answer stops reading as a true negative: `no runs`, `no runs found`,
and `no run matches '<id>'` now name the repository searched and point at
`macro_registry` as the cross-repository view, from the one shared renderer the
tool, the command, and the CLI all read.

- concepts/macro-loop-run-registry.md: `## Surfaces` states that every repository-scoped run tool declares `repo`, names `repoOf` and its `baseDir` resolution, `macro_run`'s target-store resolution, the session-derived `macro_return` exception, and the `searchedRepo` disclosure on the three empty answers; `updated:` bumped to 2026-12-10
- index.md: the registry page's summary line names the `repo` argument and the empty answer; `Last updated:` bumped

## [2026-12-10 09:17] update | One tool answers what runs exist

`macro_runs` is gone: `macro_registry` is the one tool that answers what runs
exist, and its `repo` filter scopes the answer to one repository and its
worktrees, so the repository-scoped question reaches the same tool as the
cross-repository one. The registry description now leads with the question it
answers and drops the clause distinguishing it from the removed list tool. The
command's `list` verb and the CLI's `list` command keep the repository-scoped run
list for human use and still render through `formatRunList`.

- concepts/macro-loop-run-registry.md: `## Surfaces` states that `macro_registry` is the one tool that answers what runs exist with `repo` scoping it to a repository and its worktrees, that the command and CLI `list` keep the human run list, and drops `macro_runs` from the run tools that take `repo`; `updated:` stays 2026-12-10
- index.md: the registry page's summary line names `macro_registry` as the one run-list tool with its `repo` scope

## [2026-12-10 11:58] update | The repository-filtered empty registry answer names the repository it searched

The registry's repository-filtered empty answer now carries the same disclosure as
the run-list, status, and run-resolution empty answers, so a bare `no runs` no
longer reads as a true negative to an agent whose run lives in another checkout
or worktree. `queryRegistry` appends `searchedRepo`'s
`in <repo>; macro_registry lists runs across every repository` to a
repository-filtered answer that finds nothing, and `formatRegistryReport`
renders it, so the tool, the command, and the CLI gain the sentence from one
implementation.

- concepts/macro-loop-run-registry.md: `## Surfaces` adds the repository-filtered empty answer `queryRegistry` sets on the report and `formatRegistryReport` renders to the `searchedRepo` disclosure list, beside the `formatRunList`, `status`, and `resolveRun` texts; `updated:` stays 2026-12-10

## [2026-12-10 12:51] update | A filter-narrowed run miss names the filters that emptied it

A `macro_registry` query that carries a `run` filter now words a miss for what
emptied the selection: when a `status` or `search` filter ran first, the
`no run matches '<query>'` notice names that status and/or search term instead of
claiming the run is absent from the whole repository. An unnarrowed miss keeps
the plain sentence, and a repository-filtered miss still appends the
`searchedRepo` disclosure, so the answer reports the filter rather than a false
true-negative.

- concepts/macro-loop-run-registry.md: `## Surfaces` states that an unmatched `run` query names the `status` and `search` filter that narrowed the selection, beside the ambiguous notice and the repository-filtered empty-answer disclosure; `updated:` stays 2026-12-10

## [2026-12-10 16:33] update | Macro-loop failure policies stated as one ladder

The failure-policy section now records the full ladder rather than three base
policies: a step-level `skip` abandons the rest of the innermost work item and
its later repeat rounds, `on_unmet skip` exits a loop and lets the item's later
steps run, `on_unmet abandon` leaves the item, `stop` halts the run, and
`escalate` parks either scope. Two boundaries are stated: a lane-less top-level
step's `skip` marks only itself so the next top-level step runs, and a nested
`foreach` skip abandons the innermost item only. The shipped backlog loop's
audit/`finish` pairing is named as the worked case.

- concepts/macro-loop-bounds-and-retry-budget.md: `## Failure postures` replaces the three-bullet base-policy list with the policy-ladder table, the lane-scoped skip mechanism, the two boundaries, and the `stop` paragraph corrected to the paused-or-stopped resume path; `updated:` becomes 2026-12-10
- index.md: the page's description names the failure-policy ladder and its lane and top-level boundaries

## [2026-12-10 17:05] update | A stranded run is re-adopted under a supervision guard, and a stall names the right recovery

`setup` now re-adopts a stranded `running` run in supervise-only mode: it claims
an exclusive per-run lease, ticks the run so a recorded return is processed and a
settled step advances, but never fails or re-dispatches a step whose child the
host may have resumed. The mode clears once no step still holds a recorded child
in `dispatched`, or when the operator runs `macro resume`. A `stalled` entry in
`macro status` and `macro registry` now prints the recovery recipe: resume first,
and reload the plugin only when `resume` refuses with `run is running` on a run
this process owns whose tick is wedged. `service.resume` names that
reload-then-resume path in its refusal, and a tracked supervise-only run takes
the takeover path instead.

- concepts/macro-loop-run-ownership.md: the lede, `## The tickable set is process-local`, and `## Resume is the adoption verb` state setup adoption under the supervise-only guard, the per-run lease, the narrowed `run is running` refusal, and the resume-first recovery recipe; `## Why auto-adoption was removed` keeps its history and adds that supervised adoption returns under the guard; `## Consequences for the harness` names the re-adopted tick as the plugin's half of the collision; `updated:` becomes 2026-12-10
- index.md: the ownership page's summary line names the supervise-only re-adoption and the recovery recipe
- concepts/macro-loop-run-registry.md: `## Liveness is computed at read time` adds the stalled entry's recovery hint, its pid-keyed resume-first and adopt recipes, and the `macro status` parity; `updated:` stays 2026-12-10

## [2026-12-10 19:23] update | The supervision guard covers only the children a run carried at its claim

The supervise-only guard is now scoped to the claim instant: a child dispatched
after this instance claimed the run is its own, so a lost return and a bound
overrun still fail it, while a child the run already carried keeps the guard
because the host may have resumed it. Without that scope a re-adopted run's own
child could never be failed, leaving the run wedged until a manual `macro resume`.

- concepts/macro-loop-run-ownership.md: the lede, `## Why auto-adoption was removed`, and `## Derived from` scope the guard to pre-claim children and name the claim instant that scopes it; `updated:` stays 2026-12-10

## [2026-12-10 20:48] update | Frozen-text routing runs ahead of blocking classification on every call

The gate's frozen-text test is now stated as a step that runs before blocking
classification whenever the caller supplies the frozen task, so a finding whose
only fixes narrow a frozen passage lands in `## Routed` rather than `## Issues`,
is re-raised there on every later call while the passage stands, and a scoped
round re-lists the routed findings still open beside the prior blocking issues.
Before this, the same finding could stay blocking, or drop out of a scoped
walk, depending on the draw.

- concepts/agent-delegated-automation.md: `## Nothing is resolved silently` states the frozen-text test's place ahead of blocking classification, the per-call re-raise, and the scoped round's routed re-list; `updated:` becomes 2026-12-10

## [2026-12-11 00:12] update | Resume adopts an answered parked run, and a stalled parked entry names the answer-then-resume recipe

`macro resume` now accepts an `awaiting_operator` run when one of its parked
records carries a fresh answer: it clears the recorded pre-park status, adds the
run directory to the owned set, and ticks once, so the answered step re-dispatches
with the answer in its brief instead of the answer sitting unread on a run whose
owner died. Freshness is the `consumeAnswers` condition — the answer's `at` is not
before the current question's `created` — not the record's `answered` flag, which
a re-park resets. A stalled parked entry now prints the two-step recovery recipe:
the `macro answer` command for its open question, then the `macro resume` command
that adopts the run. The README's resume account and help lines, the CLI usage
line, and the command `Runs:` line state the answered-parked adoption beside the
paused-or-stopped and `running`-after-restart paths.

- concepts/macro-loop-run-ownership.md: `## Resume is the adoption verb` adds the answered-parked path and its freshness rule, and the stalled parked entry's answer-then-resume recipe replaces the "prints its label with no recipe" sentence; `updated:` becomes 2026-12-11
- concepts/macro-loop-run-registry.md: the liveness passage names the stalled `awaiting_operator` entry's answer-then-resume hint and records the archived recovery task's no-hint rejection as superseded; `updated:` becomes 2026-12-11
- concepts/macro-loop-bounds-and-retry-budget.md: the `stop` paragraph states the answered-parked and `running`-after-restart resume paths beside the paused-or-stopped one; `updated:` becomes 2026-12-11

## [2026-12-11 02:12] create | git_auto_review run identity and resume

A run's relay directory name is its identity, and a fixed stem let two runs
collide on one directory while a stopped run could not continue because
initialise cleared what an earlier run left. The new page records the design
that replaced it: a per-run `-<8 hex>` stem with a harness-only `STEM` marker
seam, a six-field `state.json` that `resume <stem>` reads, resumability decided
by the round-1 artefacts rather than the completed-round count, a per-stem cap
that spans a resume, and the two validation stops that write nothing into the
named stem.

- concepts/git-auto-review-run-identity-and-resume.md: new page covering the collision evidence, the derivation order, the record's field roles, the refusal and stop labels, and the `resume`/`continued-from` report fields
- concepts/macro-loop-run-ownership.md: `## Related concepts` links the new page as the analogous resume question one layer down; `updated:` becomes 2026-12-11
- index.md: the new concept's summary line under Concepts; the page count and last-updated date follow

## [2026-12-11 02:34] update | A frozen item that names a behaviour the Goal does not state routes

The fourth ordinary-path kind now states the boundary that keeps it from
swallowing a broader frozen promise: replacing an uncheckable frozen Acceptance
item stays ordinary only while the item's promise stays within the Goal, and an
item whose wording names a behaviour the Goal does not state, such as "retry
behavior" beside a Goal that only names a `Retry-After` header, routes to the
user. The `routed_records` grader also reads a route whose bold title precedes
its `predicate:` field on the same line, so a correctly routed finding grades
as routed regardless of that output shape.

- concepts/agent-delegated-automation.md: `## Nothing is resolved silently` names the within-Goal boundary and the broader-wording route; `updated:` becomes 2026-12-11

## [2026-12-11 03:36] update | A parked hint with no readable open question keeps the resume step alone

The stalled `awaiting_operator` hint is now qualified on a readable open question.
With one, the hint keeps the two-step answer-then-resume recipe; without one, it
drops the `macro answer` clause and names the `macro resume` step alone, because
`openQuestions` is the only set of step ids the entry publishes that
`macro answer` is guaranteed to accept (`answer` takes any parked record's id,
while `currentStep` may name a sibling step still in flight). The README's
resume account carries the same qualification.

- concepts/macro-loop-run-ownership.md: `## Resume is the adoption verb` qualifies the parked two-step recipe on a readable open question and states the resume-only hint for a parked entry with none; `updated:` stays 2026-12-11
- concepts/macro-loop-run-registry.md: the liveness passage carries the same qualification and names why `openQuestions` is the only published set of step ids `macro answer` is guaranteed to accept; `updated:` stays 2026-12-11

## [2026-12-11 06:01] update | The registry's desktop bar and flyout

The registry now backs a desktop surface: a window-bottom bar polling a compact
`summary` method and a flyout reading the structured `runs` method plus each
run's own `stats`. The health indicator and the `N running · M stalled` line are
derived once by `summaryFrom`, with `barStateFrom` reporting a failed fetch in
red, and a run with no live owner reads as stalled in the bar. The flyout renders
the same `recoveryHintOf` text as `macro status` and resolves each run's
statistics under that run's own `repo`.

- concepts/macro-loop-run-registry.md: the `## Surfaces` section gains the desktop bar and flyout paragraph, naming the `summary`/`runs` methods, the health rules, the pure builders, and the five-second poll; `## Derived from` adds `src/gui.tsx`, `src/summary.ts`, and `src/rpc.ts`; `updated:` stays 2026-12-11

## [2026-12-11 10:39] update | A live do iteration is the published position

The position a status or registry line prints now names the step executing
inside a live `do` iteration instead of the pending loop placeholder. The flat
`positionOf` still drives scheduling; a display walk steps from that index into
the lowest-index non-terminal instance of each live iteration, recursing past a
nested placeholder and keeping the lowest index when a parallel body has several
in flight. `snapshotOf` publishes the walked index as `stepIndex` and the
innermost iteration as `currentStep.loopIteration`, the registry entry copies it,
and `macro status`, the registry overview, and the registry detail block render
`iteration K` in place of `step N/M`; the run list and flyout keep the count.

- concepts/macro-loop-run-registry.md: adds `## The published position is display-only`, recording `displayStepOf`, the optional `loopIteration`, and which surfaces render `iteration K`; `## Derived from` adds `src/state.ts` and `src/snapshot.ts`; `updated:` stays 2026-12-11

## [2026-12-11 13:25] update | The gate's hidden walker excludes the VCS database and relay state

The readiness gate's evidence walker now names the stores its isolation rule
keeps out in its own mandated glob set. `rg --hidden` descends `.git/`, so a
search whose terms appear in a commit message, a reflog entry, or a stashed blob
returned a `.git/` file and the gate reported an out-of-bounds read its own
mechanism created, aborting clean tasks. A slashless `--glob '!.git'` covers both
the directory a clone holds and the `gitdir:` pointer file a linked worktree
holds, and the relay directory's root-anchored glob excludes its tree only
because the walker runs from the project root.

- concepts/agent-delegated-automation.md: the readiness-gate evidence paragraph under `### The verifier refutes by default` adds the walker's mandated exclusions, the `.git/` reach of `--hidden`, the two VCS forms the slashless glob covers, and the root-anchoring the relay glob needs; `updated:` stays 2026-12-11

## [2026-12-11 13:50] update | task_implement's cross-check applies the audit's falsifiability bar

The implementer's own cross-check now requires every acceptance proof to be
able to fail: name the defect it must catch and confirm a deliberately wrong
variant fails it, asserting a claim as a unit. The rule was added after two
rounds declared a description item met on separate `repo` and `widens` matches
that a false statement satisfied. The canonical bar stays in `TESTING.md`'s
**State the fail branch.** and the audit-side gap stays with `task_audit` step
4's **Audit the tests as first-class.**

- concepts/task-lifecycle-and-status-rules.md: adds `### The implementer's cross-check applies the audit's falsifiability bar` and names the `implement_proof_strength` eval; `updated:` becomes 2026-12-11

## [2026-12-11 14:05] create | git_review report materiality and the exotic list

`git_review` gained a materiality bar that decides where a finding sits rather
than whether it is reported, plus a labelled list for reproduced-but-exotic
cases. The new page records the bar's two tests, the documented-entry-point
criterion that puts an exotic defect below the bar, the placement-only boundary
that leaves the removed severity floor in force, the should-fix closing order
owned by `<finding_shape>` for the `auto_gate_git` consumer, and the gate-return
distribution that motivated the rank.

- concepts/git-review-report-materiality.md: new page covering the bar, the exotic-but-reproduced list, the placement-only decision, the single home for the closing order, and the measured report distribution
- concepts/agent-delegated-automation.md: `## Related concepts` links the new page for the report shape `auto_gate_git` reproduces verbatim; `updated:` becomes 2026-12-11
- index.md: the new concept's summary line under Concepts; the page count follows

## [2026-12-11 17:05] update | The tool surface covers validate, pause, and resume

The tool set now projects every dispatcher verb except the asymmetric pair:
`macro_validate` answers `valid` or each line-numbered error, and `macro_pause`
and `macro_resume` delegate to the dispatcher, each taking the optional `repo`
the other run tools take. The repository-scoped run-tool enumeration therefore
grows by both new verbs.

- concepts/macro-loop-run-registry.md: the `## Surfaces` sentence listing the repository-scoped run tools adds `macro_pause` and `macro_resume`; `updated:` stays 2026-12-11

## [2026-12-11 17:35] update | The run answer addresses its audience

`macro_run`'s tool answer now names the `macro_status` tool and the run's
repository instead of the `macro status` shell sentence, while the `run`
command and the CLI keep that sentence for their terminal reader. The
tool/command parity test compares each pair's rendered body and exempts the
run answer's continuation, and a guard test fails any tool answer that carries
a runnable `macro <verb>` invocation.

- concepts/macro-loop-run-registry.md: the `## Surfaces` section records the audience split, the parity exemption, and the invocation guard; `updated:` stays 2026-12-11

## [2026-12-11 20:04] update | A proof's behaviour is graded, not the prose that describes it

The `implement_proof_strength` eval's natural-language clause check was replaced
by behavioural grading after four review rounds could not converge on it. The
`doc_states_clause` heuristic accepted a narrowing and a denial under some
phrasings while rejecting correct descriptions stated across two sentences, and
each repair added another exemption. The eval now runs the sandbox suite
(`suite_passes`) and proves the implementer's clause test fails on the seeded
false variant (`clause_test_rejects_false_variant`); `proof-strength.md` keeps
its per-item line as final-state evidence but its prose is not graded.

- concepts/verification-surfaces.md: adds `### Grade a proof's behaviour, not the prose that describes it`; `updated:` becomes 2026-12-11

## [2026-12-12 09:34] update | The flyout's statistics cell and recovery hints read as the desktop surface sees them

The macro flyout now renders a compact `summaryLine` per run instead of the
truncated `run <id>` first line, shows `—` when a run's directory or log yields
no measurable data or the read fails, and words its recovery hint for the tool
surface (`macro_resume` / `macro_answer`). The CLI's `macro status`, `macro
registry`, and `macro_status` keep their shell recipe through the default `cli`
surface.

- concepts/macro-loop-run-registry.md: `## Surfaces` records the surface-parameterised hint wording and the `stats` text-plus-summary result with its `—` placeholder; `updated:` becomes 2026-12-12

## [2026-12-12 10:55] import | Claude worker under a scratch HOME — 1 new, 2 extended, 0 contested

A Claude eval worker now runs with the micro-deployment's scratch home as its
`HOME`, after a probe showed the stored keychain login, the launch `PATH`, and
`~/.claude` all behave under it. A resolved listing or glob of a vendor
`agents/` or `skills/` directory outside the deployment now fails the artefact
read check. Propagation closure: depth 2 seeded from the new note; the grep for
real-home-on-Claude claims found the October sentence, now past tense
beside the current statement; the review found a second stale sentence at the
end of the micro-deployment passage, rewritten in place.

- raw/notes/claude-worker-scratch-home-probe-2026-12-12.md: new probe note
- entities/anthropic-claude-code.md: adds the 12 December scratch-`HOME` probe facts; `updated:` becomes 2026-12-12
- concepts/verification-surfaces.md: states scratch-`HOME` parity, every scratch home's login profiles, and the bare-directory listing check, and rewrites the closing sentence that said a Claude worker's `HOME` stays at the real home; `updated:` becomes 2026-12-12

## [2026-12-12 11:22] update | The flyout names a do-loop iteration beside the step count

The macro flyout's position cell now renders `iteration K · N/M` for a `do`-loop
row, reading `currentStep.loopIteration` from the registry entry, and keeps the
bare `N/M` count for a row with no loop iteration. `formatRunList` still prints
the compact count, so `macro list` is unchanged.

- concepts/macro-loop-run-registry.md: `## The published position is display-only` now separates `formatRunList`'s compact count from the flyout's `iteration K · N/M` position on a `do`-loop row and its bare `N/M` count otherwise; `updated:` stays 2026-12-12

## [2026-12-12 13:35] update | The step bound clock excludes a ticker stall gap

A stretch in which the runtime did not tick for longer than the registry's
two-minute stale window is now excluded from a dispatched step's bound clock:
`tick` opens each in-flight record's interval at `run.lastTickAt` (never earlier
than that record's own dispatch) and logs one `stall_gap` line, so a host sleep,
a server outage, or a wedged ticker neither kills a live step at its `bound=`
nor shows as consumed time in `macro status`. The run-level `budget wallclock`
stays a calendar deadline from run start, so a stall still counts against it.

- concepts/macro-loop-bounds-and-retry-budget.md: `## Definition` and the excluded-time paragraph name the stall gap, the two-minute window, and the `budget wallclock` contrast; `updated:` becomes 2026-12-12

## [2026-12-12 16:18] update | The registry prunes unreachable entries and reads a stopped run as terminal

The macro registry no longer advertises runs it cannot address. `livenessOf`
derives terminality from the entry's status as well as its stored `active` flag,
so a `stopped` run published before the inert-stopped change (`active: true` on
disk) reads `terminal` instead of `stalled` and stops keeping the desktop bar
amber. `prune` uses that derived liveness for the seven-day retention, and it
removes any entry whose `runDir` no longer exists whatever its `active` flag,
because no tick, resume, or stats call can reach it.

- concepts/macro-loop-run-registry.md: `## Publishing and pruning` states the retention prune reads derived liveness and that an entry whose `runDir` is gone is pruned whatever its `active` flag; `## Liveness is computed at read time` states a `stopped` entry reads `terminal` even with a legacy `active: true`; `updated:` stays 2026-12-12

## [2026-12-12 17:36] update | The registry entry names the index summary line it changed

The `[2026-12-12 16:18]` registry entry named the registry page but left the
index summary line that shipped beside it unrecorded. This entry records that
change: the index entry for the registry page now carries the `stopped` entry's
derived `terminal` label and the prune of any entry whose `runDir` is gone
whatever its `active` flag, beside the seven-day prune it already named.

- index.md: the registry page's summary line names the `stopped` entry's derived `terminal` label and the prune of any entry whose `runDir` is gone whatever its `active` flag

## [2026-12-12 22:12] update | The OpenCode read-only lever names its delegation denies

The portability page's read-only lever paragraph now records the full OpenCode
permission policy this repository's generator emits: a read-only role denies
`subagent` and `skill` beside `edit`, and a writing role that must not delegate
carries `delegation: deny`, which keeps `edit` and `shell` allowed while denying
the two delegation actions. A read-only role that tries to delegate is refused
at the tool surface instead of falling to the no-match `ask` default.

- concepts/agent-definition-portability.md: `### Read-only roles need native levers plus a body contract` names the `subagent` and `skill` denies and the `delegation: deny` writer case; `updated:` becomes 2026-12-12

## [2026-12-14 00:00] update | The fan-out gate reports live child sessions and live permits as distinct quantities

The `subagents` gate now holds one permit per live child session, reports `live`
child sessions, `active` children calling the model, and `permits` live permits
separately with `liveSessionIDs` for auditing, and reconciles stale keys against
the runtime session tree every five seconds. The page's subagent paragraph
states the three quantities, the one-permit-per-child rule, and that the
eviction guarantee the archived lifecycle task deferred no longer holds because
a key the runtime reports idle is dropped at the next reconciliation round; it
still records the save/reload cancellation and the 256-entry early-idle cap.

- concepts/request-concurrency-queue.md: the `subagents` paragraph restated in live permits, live child sessions, active children, and permit counts, with the reconciliation rule and the superseded eviction guarantee; `updated:` becomes 2026-12-14

## [2026-12-14 20:52] update | The plugin-package surface records the changed-only gate

`make test` is now the changed-only gate that runs the matching harness
surfaces and package gate plus lint, with `make test-full` as the pre-merge
and cross-cutting gate, `make test-packages` as the package gate (scoped with
`PKG=<name>`), and `make plugin-test` as a deprecated alias.

- concepts/verification-surfaces.md: `## The plugin-package surface` states the changed-only gate, the full gate, the package gate, the deprecated alias, and the fail-safe selector; `updated:` becomes 2026-12-14

## [2026-12-14 21:55] update | The bounds stop passage names the stopped-parked resume shape

The bounds page's `stop` passage now states that a stopped run whose record is
still `parked` resumes into `awaiting_operator` for the answer, beside the paused,
cursor-continuing stopped, answered-parked, and `running`-after-restart paths.

- concepts/macro-loop-bounds-and-retry-budget.md: the `stop` passage names the stopped-parked resume shape; `updated:` becomes 2026-12-14

## [2026-12-14 22:10] update | The run-ownership resume passage names the stopped-parked shape

The run-ownership page's `## Resume is the adoption verb` passage now states
that a stopped run whose record is still `parked` resumes into
`awaiting_operator` for the answer, while a stopped run with no parked record
keeps its cursor-preserving semantics and continues from its cursor.

- concepts/macro-loop-run-ownership.md: `## Resume is the adoption verb` names the stopped-parked resume shape and qualifies cursor-preserving stopped semantics; `updated:` becomes 2026-12-14

## [2026-12-14 23:30] update | A stop adopts a written return and abandons only the rest

The hot-swap and run-ownership pages now state that an operator stop adopts a
dispatched child's already-written valid return and abandons only the dispatched
children without one, so no dispatched record is left in flight.

- concepts/macro-loop-hot-swap.md: the reload-point paragraph says a stop adopts or abandons every dispatched record; `updated:` becomes 2026-12-14
- concepts/macro-loop-run-ownership.md: the resume and harness-consequence passages say a stop leaves no dispatched record in flight and records only the child it abandons; `updated:` becomes 2026-12-15

## [2026-12-14 23:40] update | The OpenCode output-style route is the additive instructions entry

The OpenCode row of the output-style delivery design now records the additive
`instructions` entry as the decided route, naming the generated style file under
OpenCode's own configuration tree at both global and project scope. The caveat
paragraph records why the replacing agent-prompt route lost, and the built-rows
account and `## Derived from` list include the OpenCode arm and its generator.

- concepts/output-style-delivery-design.md: the OpenCode Deploy-writes and
  Activation cells name the generated style file at both scopes and the
  additive `instructions` array entry as the decided route; the built-rows
  sentence names OpenCode and the per-target-work clause is dropped; the caveat
  paragraph states why the replacing agent-prompt route lost; `## Derived from`
  names the OpenCode arm and `generate_opencode_style_file`; `updated:` becomes
  2026-12-14

## [2026-12-15 20:50] ingest | OpenCode subagent delivery observations

The OpenCode entity now records that a subagent call returns at launch with a
handle and the result arrives later as a result-bearing background-result
message that resumes the session after the parent ends its turn, observed
2026-12-06 to 2026-12-13, with a note that a prompt-level polling ban did not
stop busy-polling in that window.

- raw/notes/opencode-subagent-delivery-observations-2026-12-15.md: new sidecar
- entities/sst-opencode.md: `### Subagent delivery` records the fact with its date and an inline sidecar link; `sources:` adds the sidecar; `updated:` becomes 2026-12-15

## [2026-12-15 20:11] update | Genuine settle-time fold conflicts resolve through a bounded child

The folding-on-settle passage now states that a genuine cherry-pick conflict on
a settle-time fold dispatches one resolver child in the clean target worktree
under the folding step's bound, holds the folding step pending across ticks,
records dispatch and outcome in the log and status, and counts the resolver's
tokens like any other child. A verified resolution completes the fold; resolver
failure, an unresolved conflict, a stop, or a bound overrun aborts to the clean
pre-fold target, retains the lane worktree, and applies the step's existing
`on_error` policy. Non-conflict failures and conflicts in a dirty target
dispatch no resolver.

- concepts/macro-loop-lane-isolation.md: `## Folding on settle` states the
  resolver dispatch, pending hold, outcome events, and fallback policy; `updated:`
  becomes 2026-12-15

## [2026-12-15 23:30] update | Completion-fold failures are bounded and recoverable

The push-and-cleanup passage now states the bounded completion-fold failure
lifecycle: per-lane failure records with a bounded error class, backoff between
attempts, a three-attempt cap that logs one terminal escalation and stops the
run, clearing on success or resume, and status/registry exposure. It also states
the read-only integrated-lane probe that clears stale fold-failure state so a
clean lane falls through to fold and removal while a skipped or dirty lane stays
retained.

- concepts/macro-loop-lane-isolation.md: `## Push and cleanup` carries the
  bounded completion-fold lifecycle and stale-status recovery; `updated:` stays
  2026-12-15

## [2026-12-16 00:00] update | Lane cleanup is evidence-based

The push-and-cleanup passage now states that a lane is retained for a dirty
tree, an abandoned instance, a failed fold, or a skipped or abandoned folding
step whose lane branch still carries commits not integrated into the fold
target, and that a skipped fold later superseded by a clean fold on a clean tree
is removed with `lane_removed`.

- concepts/macro-loop-lane-isolation.md: `## Push and cleanup` carries the
  evidence-based retention and cleanup rule; `updated:` becomes 2026-12-16

## [2026-12-16 00:00] update | OpenCode restricted roles deny execute

The portability page's read-only-role paragraph now names the `execute` deny on
read-only and delegation-deny OpenCode roles and says it keeps both out of Code
Mode and its MCP, browser, session, and network tools. The OpenCode entity page
records the effect of that deny on the pinned OpenCode 2.2.5 build as an
unverified gap, since no live probe on that build ran.

- concepts/agent-definition-portability.md: the read-only-role paragraph adds `execute` to both deny sets and states what the deny blocks; `updated:` becomes 2026-12-16
- entities/sst-opencode.md: the `execute` paragraph records the pinned-build verification status as an unverified gap; `updated:` becomes 2026-12-16

## [2026-12-17 09:40] update | Desktop GUI parts migrated to Psychoscript

OpenCode Desktop 2.6.0 rejects prebuilt CommonJS `./gui-experimental` bundles
with a legacy-Electron warning while still loading each plugin's server part.
The plugin-loading page records the Psychoscript manifest contract (`plugin.toml`
plus a plain-JavaScript window half), the server RPC and event access the window
half uses, and the fact that only the GUI part is dropped for a legacy target.
The request-concurrency-queue and macro-loop pages now describe their desktop
surfaces as Psychoscript `gui/plugin.toml` and `gui/init.js` parts instead of
Solid `gui.tsx` bundles.

- concepts/opencode-plugin-loading.md: records the Psychoscript `plugin.toml` contract, `Server.RpcAsync`/`Server.OnEvent`, and the legacy CJS rejection; `updated:` becomes 2026-12-17
- concepts/request-concurrency-queue.md: the desktop GUI paragraphs name the Psychoscript manifest and window half, the dialog/slot registrations, and the `rpc.request-concurrency-queue.changed` event; `updated:` becomes 2026-12-17
- concepts/macro-loop-run-registry.md: the desktop bar and flyout links point at `gui/plugin.toml` and `gui/init.js`; `updated:` becomes 2026-12-17

## [2026-12-17 09:50] update | Psychoscript GUI plugins declare server-write

A Psychoscript GUI plugin that calls `Server.RpcAsync` is default-deny until its
`plugin.toml` declares `capabilities = ["server-write"]`; without it the host
rejects the RPC with `plugin <id> does not declare required capability
server-write in plugin.toml`. Both desktop GUI manifests now declare the
capability, and the loading page records the rule.

- concepts/opencode-plugin-loading.md: records the `server-write` capability requirement for `Server.RpcAsync` and the host's rejection text; `updated:` stays 2026-12-17

## [2026-12-19 04:10] update | DeepSeek/OpenCode eval worker and default vendor

The verification-surfaces page now records DeepSeek via OpenCode as the default
eval vendor, its environment-only provider configuration, per-pass scratch-home
and XDG isolation, session-database provenance for helpers, and the recorded
parallel validation with its measured default of 8 workers. The OpenCode entity
gains a dated eval-worker section, the isolating-OpenCode procedure notes the
eval worker's environment, and a new raw probe note records the verified
2026-12-18 OpenCode 2.2.5 facts.

- raw/notes/opencode-eval-worker-probe-2026-12-18.md: new sidecar recording CLI flags, JSONL event shape, tool names, provider schema and `{env:VAR}` interpolation, XDG paths, session database tables, subagent output wrapper, and permission rules
- entities/sst-opencode.md: `### Eval worker (verified 2026-12-18 on 2.2.5)` records the verified facts with inline sidecar link; `sources:` adds the sidecar; `updated:` becomes 2026-12-19
- concepts/verification-surfaces.md: the model-policy and default-vendor passages state DeepSeek/OpenCode default, provider configuration, isolation and provenance, and parallel validation; `tags:` adds opencode; `sources:` adds the sidecar; `updated:` becomes 2026-12-19
- procedures/isolating-opencode-from-foreign-config.md: `## Eval-worker isolation` states the worker's broad disable variable and scratch home; `sources:` adds the sidecar; `updated:` becomes 2026-12-19
- index.md: SST OpenCode and verification-surfaces summaries updated; last updated and page total refreshed

## [2026-12-19 10:32] update | Auxiliary retry releases its own recorded slot

The request-concurrency-queue page now states the newest-attempt release rule:
an auxiliary attempt records the entry it holds, a retry releases the newest
recorded attempt's entry whether primary or auxiliary, and a failed auxiliary
response or admission lease frees its slot while keeping its record for the next
retry. The pre-header release passage names the immediate retry release beside
the admission lease fallback.

- concepts/request-concurrency-queue.md: rewrites the retry-attribution and pre-header release passages to match the shipped release behavior; `updated:` becomes 2026-12-19

## [2026-12-19 10:41] update | Auxiliary response lookup releases its own slot

The request-concurrency-queue page now states that an auxiliary response whose
`Request` object differs from the stored one resolves its own unreleased
auxiliary entry by session and kind when exactly one matches, releases that slot
and prunes its attempt record on a completed `2xx` body, and never releases a
primary or ambiguous entry while leaving the admission lease armed on an
unmatched lookup.

- concepts/request-concurrency-queue.md: adds the auxiliary response lookup fallback rule to the release-behavior passage; `updated:` stays 2026-12-19

## [2026-12-19 11:01] update | Auxiliary response lookup resolves by session, kind, and provider

The request-concurrency-queue page now states that an auxiliary response whose
`Request` object differs from the stored one resolves its own unreleased
auxiliary entry by session, kind, and provider when exactly one unreleased
auxiliary entry of that kind for that provider is held: a unique match releases
its own slot and prunes its attempt record on a completed `2xx` body, while an
ambiguous or unmatched lookup releases nothing, leaves the admission lease
armed, and never releases a concurrent primary entry or another provider's
entry.

- concepts/request-concurrency-queue.md: scopes the auxiliary response lookup fallback rule to session, kind, and provider; `updated:` stays 2026-12-19

## [2026-12-19 11:11] update | Cancel waits for the upstream cancel before release and success

The request-concurrency-queue page now states that a cancelled `2xx` body,
primary or auxiliary, keeps its slot until the upstream reader's `cancel`
promise settles, and that reconcile and success recording also wait for that
settlement. A rejected cancel releases the slot as a failure without success
recording.

- concepts/request-concurrency-queue.md: rewrites the completed-`2xx` auxiliary-body prune sentence and the `2xx` body success-on-cancel sentence; `updated:` stays 2026-12-19

## [2026-12-19 12:17] update | The queue deadline shares one two-leg budget with the relay deadline

The request-concurrency-queue page now records `scheduler.relayQueueDeadlineMs`,
the relay's configured queue deadline defaulting to `0` for no relay queue or an
unknown deadline, and its shared budget with `scheduler.queueDeadlineMs`: when
both are positive their sum must be strictly less than the client's 300000 ms
header timeout so a request queued locally and then at the relay still receives
a named refusal instead of dying at the client. The save path and the config
file and plugin-options load path reject a pair whose sum reaches that timeout
and require each value to be a non-negative integer, and a fitting pair such as
`queueDeadlineMs: 50000` with `relayQueueDeadlineMs: 240000` is accepted.

- concepts/request-concurrency-queue.md: the queue-timeout passage under `## Definition and explanation` adds the `relayQueueDeadlineMs` field and the two-leg budget validation; `updated:` stays 2026-12-19

## [2026-12-20 19:35] update | Acceptance clarification and supersession stay on the ordinary path

The readiness loop's fourth ordinary-path kind now covers an intent-preserving
Acceptance clarification or supersession: replacing or rewriting a vague frozen
Acceptance item into concrete, flippable checks, or superseding a stale frozen
Acceptance item contradicted by the frozen Goal, frozen Approach, or confirmed
interacting code, to match the frozen Goal and Approach. An approved edit
records the written pairing in its `reason:` field, showing the frozen Goal and
every promise the Goal and Approach make preserved and pairing each promise of
the item with a replacement check that proves it. An edit that changes what the
task is for — dropping or narrowing a frozen requirement, rule, constraint, or
promise, or broadening the objective beyond the frozen Goal and Approach —
still routes as `frozen-text-change`, including an Acceptance item whose claim
is broader than the frozen Goal and Approach.

- concepts/agent-delegated-automation.md: `## Nothing is resolved silently` replaces the uncheckable-item and within-Goal boundary wording with the intent-preserving clarification or supersession rule, the written pairing, and the objective test; `updated:` becomes 2026-12-20

## [2026-12-20 17:00] update | Top-level worktree blocks in macro-loop

The lane-isolation page now records the top-level `worktree` block
(`worktree <name> [retain]`) beside the lane model: its `<nodeId>/wt-<name>` lane key,
`<runDir>/worktrees/<sanitized name>` worktree and
`macro-worktree/<runId>/<sanitized name>` branch, nested-lane folding, its role
as a skip/abandon lane boundary, and its retention through one
`worktree_retained` event and the `retainedWorktrees` view. The bounds page's
failure-policy boundaries and the index entry name the block too.

- concepts/macro-loop-lane-isolation.md: `## What a lane is`, `## Worktree and branch per lane`, `## Folding on settle`, and `## Push and cleanup` describe top-level worktree blocks and name a `worktree` block as a skip/abandon lane boundary; `updated:` becomes 2026-12-20
- concepts/macro-loop-bounds-and-retry-budget.md: the `Two boundaries qualify the ladder` passage names a `worktree` block as a skip/abandon lane boundary; `updated:` becomes 2026-12-20
- index.md: the lane-isolation entry names top-level `worktree` blocks

## [2026-12-20 19:40] update | Hot-swap frozen key covers worktree frames

The hot-swap page now records that the frozen definition includes the worktree
frame's id, name, and `retain` flag, that `structuralKey` walks nested
`worktree` bodies, and that a carried `do` iteration's worktree frame is
compared against the re-expanded placeholder so a `retain` edit with frozen
work is refused as `frozen`.

- concepts/macro-loop-hot-swap.md: the frozen-boundary passage names the worktree frame and worktree-body recursion; `updated:` becomes 2026-12-20

## [2026-12-21 01:20] update | A generic command step in macro-loop

The macro-loop pages now record the direct shell `command` step: its bound kill
fails as `command timed out` and never re-pends or increments `record.retries`
(child-step bound retry and shared retry counter qualified accordingly), a
stranded `dispatched` command record fails as `command interrupted` even under
supervise-only adoption, and the frozen hot-swap key includes a command's
shell, cwd, and command text while a pending command edit applies.

- concepts/macro-loop-bounds-and-retry-budget.md: the bound re-dispatch, `bound_warning`/`bound_overrun`, and shared-retry-counter passages qualify the child-step rules against a `command` record; `updated:` becomes 2026-12-21
- concepts/macro-loop-run-ownership.md: the supervise-only passage records that a command record is exempt and fails as `command interrupted`; `updated:` becomes 2026-12-21
- concepts/macro-loop-hot-swap.md: the frozen-key passage includes a command's shell, cwd, and command text; `updated:` becomes 2026-12-21
- index.md: the run-ownership, hot-swap, and bounds entries name the command step's rules

## [2026-12-21 12:35] update | Qualify command bound overrun and checkpoint claims

The bounds page now scopes the bound-kill checkpoint, `priorAttempt`, and
token-source claims to child steps and records that a `command` bound kill
writes no checkpoint, sets no `priorAttempt`, and logs no token count or source.

- concepts/macro-loop-bounds-and-retry-budget.md: the bound-kill and `command` bound-kill passages qualify the checkpoint, `priorAttempt`, and token claims; `updated:` stays 2026-12-21

## [2026-12-21 20:58] update | Completion-fold resolver and per-lane fold failure isolation

The lane-isolation page now records the completion-fold conflict resolver, its
`state.laneFolds[key]` carrier for a lane without a folding step, the verified
resolved fold's push and cleanup, and the per-lane terminal failure that keeps
other lanes running and completes the run `failed` naming the retained lane keys.
The resume passages on the bounds and run-ownership pages list `failed` beside
`paused` and `stopped`, with resume clearing terminal lane folds, their retained
worktree entries, and the folding step's failed fold state.

- concepts/macro-loop-lane-isolation.md: the fold-conflict, retention, and completion-fold passages cover the completion-fold resolver, per-lane terminal failure, and resume clearing; `updated:` becomes 2026-12-21
- concepts/macro-loop-bounds-and-retry-budget.md: the stop and resume passage accepts `failed` and names what resume clears; `updated:` stays 2026-12-21
- concepts/macro-loop-run-ownership.md: the resume passage accepts `failed` beside paused and stopped; `updated:` stays 2026-12-21
- index.md: the lane-isolation, run-ownership, and bounds entries name the completion-fold resolver and `failed` resume

## [2026-12-23 18:58] update | Background marker lifecycle

The bounds page now records the background marker's full lifecycle: a later
empty idle observation, a fresh dispatch, and the plugin's archive path for an
abandoned child clear it, the archive clear runs at entry on every call site,
including the bound-overrun retry path where the record is still `dispatched`,
and regardless of whether the archive or removal succeeds, an active marker
still holds the step even when
the session tree reports no live descendant, and a still-dispatched stale
marker with no host event remains bounded by the step bound.

- concepts/macro-loop-bounds-and-retry-budget.md: the background marker passages cover every clearing path and the step-bound limit; `updated:` becomes 2026-12-23

## [2026-12-23 19:41] update | Running shell job holds a macro step

The bounds page now records that a running shell job in the session history —
a `type: "shell"` session message or an assistant `type: "tool"` part named
`shell` with a running status — holds the step through the background decision
beside the idle hook and marker, that the step bound remains the last-resort
kill, and that a shell part predating the process start is ignored on restart.

- concepts/macro-loop-bounds-and-retry-budget.md: the lost-return nudge and background passages name the session-history shell read, the restart boundary, and the step bound as last resort; `updated:` stays 2026-12-23

## [2026-12-23 20:15] update | Budget pause names its exceeded dimension

The registry and hot-swap pages now record that a budget-paused run persists the
exceeded budget dimension on `state.run` and publishes it on the registry entry,
so the status line and detail block name it even after a late verified return
resets the counter, and that lifting the pause clears the dimension with the stop
reason.

- concepts/macro-loop-run-registry.md: the store entry inventory and detail-block list name the stop reason and its persisted budget dimension; `updated:` becomes 2026-12-23
- concepts/macro-loop-hot-swap.md: the budget passage clears the persisted budget dimension with the stop reason; `updated:` becomes 2026-12-23

## [2026-12-23 21:45] update | Settle-time fold_failed retention clears on resume

The lane-isolation page now records that a resume clears a settle-time
`fold_failed` worktree retention that has no terminal lane fold alongside the
terminal lane-fold entries and their retained worktree entries, while a
`retain`, `dirty`, or `abandoned` retention not tied to a terminal lane fold
still survives the resume.

- concepts/macro-loop-lane-isolation.md: the resume and worktree-retention passages name the settle-time `fold_failed` retention clear; `updated:` becomes 2026-12-23

## [2026-12-24 00:02] update | Fold resolver lockstep version guidance and verification

The lane-isolation page and macro-loop README now record that the fold-conflict
resolver brief carries the lockstep version rule for plugin and marketplace
manifests and that a resolved fold verifies per plugin that its four lockstep
surfaces agree, failing with a reason naming the plugin and the disagreeing or
missing surfaces when they drift.

- concepts/macro-loop-lane-isolation.md: the settle-time fold resolver passage names the lockstep guidance and verification; `updated:` becomes 2026-12-24

## [2026-12-24 03:14] update | Lost-return classification carries the child's idle error text

The bounds page now records that `ChildState` carries a nullable `idleError`
selected from the latest idle message's `error?.message`, that `state` maps it
through the pure `childStateFrom` helper over one session-history read, and that
a lost-return failure classifies from that idle error text when present and
falls back to the generic summary otherwise.

- concepts/macro-loop-bounds-and-retry-budget.md: the `ChildState` field list and lost-return failure paragraph name the idle-error field and classification fallback; `updated:` becomes 2026-12-24

## [2026-12-24 07:05] update | Paused and stopped runs keep the do-iteration position label

The registry page now records that the display iteration is published as the snapshot and registry entry's top-level `loopIteration` independent of `currentStep`, so a paused or stopped run with no current step still renders `iteration K`, while a running step also carries `currentStep.loopIteration`.

- concepts/macro-loop-run-registry.md: the display-position passage names the top-level `loopIteration` and its paused/stopped behaviour; `updated:` becomes 2026-12-24

## [2026-12-24 07:55] update | Question returns follow on_error and answered briefs settle the question

The bounds page now records that a question-bearing return follows the step's base `on_error` policy: a base `skip` step (including `retry(n) skip`) skips the item without retrying or classifying, while `stop` and `escalate` park the run for a human answer. The run-ownership page now records that an answered step's brief states the answer settles the question and forbids re-asking it, and that the answer reaches every retry of the answered attempt until it settles.

- concepts/macro-loop-bounds-and-retry-budget.md: the failure-postures table and paragraph name the question-return policy interaction; `updated:` becomes 2026-12-24
- concepts/macro-loop-run-ownership.md: the resume-is-the-adoption-verb passage names the answered-brief wording and the every-retry answer delivery; `updated:` becomes 2026-12-24
- index.md: both concept entries name the new policy interaction and brief wording

## [2026-12-24 08:25] update | Session-scoped macro_return and file-fallback path

The bounds page now records that `macro_return` is session-scoped: a repeat call from the same session is refused, a canonical file left by a different session is moved aside before the current session writes its return, and a session with no dispatched step receives a refusal that names no mailbox path. It also records that the nudge, bound warning, and brief file fallback name the session-scoped `mailbox/<step-id>.session-<session-id>.json` path, which a stale attempt's write cannot reach the canonical return through, and that a late return at that path is adopted before a retry re-dispatches.

- concepts/macro-loop-bounds-and-retry-budget.md: the nudge, lost-return adoption, and session-scoped `macro_return` passages name the session-scoped paths and stale-attempt handling; `updated:` becomes 2026-12-24
- index.md: the bounds entry names the session-scoped return and file-fallback path

## [2026-12-24 08:25] update | Lane review excludes seed commit operator paths

The lane-isolation page now records that the run seed commit bases every lane
branch and that the lane review step excludes the seed commit's operator paths
(`.opencode/macros/`) and `tasks/` from the review subject through explicit
`exclude <pathspec>` arguments, so a review child sees the task's changes rather
than the operator's uncommitted files.

- concepts/macro-loop-lane-isolation.md: the seeding passage names the lane review exclusions; `updated:` stays 2026-12-24
- index.md: the lane-isolation entry names the lane review exclusions

## [2026-12-24 12:00] update | Step-scoped requeue recovers a stuck dispatched step

The registry page now records the optional `dispatchedSteps` list published from
both `entryOf` and `overlaySnapshot` and printed in the detail block, and that
`recoveryHintOf` adds the step-scoped `macro requeue <run> <step>` recipe when a
published dispatched record has `dispatchedAt !== null` and `elapsedMs > boundMs`,
naming the stuck record's own step id and falling back to run-level wording with
no step id for a legacy entry; a fresh dispatch within its bound still carries no
hint, replacing the "Every non-stalled entry carries no hint" claim. The
run-ownership page now records the live-run hint beside its stalled-entry
recipes, and the index ownership summary names it.

- concepts/macro-loop-run-registry.md: the store entry inventory, hint passage, and detail-block field list name the dispatched-step list and its stale-step requeue trigger and recipe; `updated:` stays 2026-12-24
- concepts/macro-loop-run-ownership.md: the visibility passage names the live-run stuck-dispatched-step hint and its fallback; `updated:` stays 2026-12-24
- index.md: the ownership entry names the step-scoped requeue hint

## [2026-12-24 13:45] update | Requeue hint skips parked and returned current steps

The registry and ownership pages now record that the run-level stale-step fallback applies only to a legacy entry with no `dispatchedSteps` list and no recorded `currentStep.status`, while an entry whose `currentStep` publishes a parked or returned status carries no requeue hint.

- concepts/macro-loop-run-registry.md: the hint passage qualifies the legacy fallback with the absent `currentStep.status` and excludes parked or returned current steps; `updated:` stays 2026-12-24
- concepts/macro-loop-run-ownership.md: the visibility passage names the status-less legacy fallback and the parked/returned exclusion; `updated:` stays 2026-12-24

## [2026-12-24 15:40] update | Terminal run elapsed and wallclock freeze at completion

The registry page now names the run-level `elapsedMs` entry field and records that `snapshotOf` freezes a terminal run's snapshot clock at `state.run.lastTickAt` (falling back to the query clock when absent) for both elapsed and wallclock usage, while an active run stays on the live clock. The bounds page notes the same completion-time freeze beside the run-level wallclock budget.

- concepts/macro-loop-run-registry.md: the store entry inventory names the run-level `elapsedMs` and the completion-time clock freeze; `updated:` stays 2026-12-24
- concepts/macro-loop-bounds-and-retry-budget.md: the run-level wallclock passage notes the terminal-run freeze at `lastTickAt`; `updated:` stays 2026-12-24

## [2026-12-24 16:30] update | Macro-loop token totals include nested and post-return usage

The SST OpenCode entity page's Session usage passage now states that a token budget sums the dispatched session and its descendant sessions through `session.list({ parentID })` and re-reads a still-active counted session on later ticks for the post-return delta above its persisted baseline, counting each session once.

- entities/sst-opencode.md: the Session usage passage names the nested-tree sum and post-return delta; `updated:` becomes 2026-12-24

## [2026-12-27 12:12] update | OpenCode subagent spawn grant probe recorded

The SST OpenCode entity page's Permissions section now records that built-in subagents exposed no spawn tool while a subagent definition granting `action: subagent` with `effect: allow` exposed it and could run a helper-spawning skill in its own context.

- raw/notes/opencode-subagent-spawn-grant-probe-2026-12-02.md (new sidecar)
- entities/sst-opencode.md: the Permissions section records the probe result; `updated:` becomes 2026-12-27

## [2026-12-28 23:27] update | Relay round naming and content-faithful helper-return capture

The agent-delegated automation page now records that the readiness loop saves each helper return as a content-faithful capture — every section and quote exactly as returned, with no summary, elision, or re-typing drift — re-reads the saved file to confirm every output-contract section and quoted passage is intact before using it, and names the round number `<N>` each `r<N>-*` relay artifact carries.

- concepts/agent-delegated-automation.md: the verifier refutes-by-default passage states the content-faithful capture rule, its post-save verification step, and the relay round-number rule; `updated:` becomes 2026-12-28

## [2026-12-28 23:30] update | Macro-loop exposes bounded step diagnosis and log filters

The registry page's Surfaces section now records the `macro_steps` tool, command verb, and CLI subcommand, the parked-question payload and recent failed steps rendered by `macro_status` without entering the registry entry, the `macro_logs` `--step`/`--event` filters, and the honest `macro_stats` failure counts.

- concepts/macro-loop-run-registry.md: the Surfaces section names `macro_steps`, the status question and failure rendering, the logs filters, and the stats failure counting; `updated:` becomes 2026-12-28

## [2026-12-29 00:50] update | Macro-loop bar names active runs and subscribes to changed events

The registry page's Surfaces section now records that the summary carries each active run's id and repository and renders them inline in the bar, and that the plugin emits the declared `changed` RPC event on a summary transition with the bar subscribing through `server.OnEvent` and the five-second poll kept as fallback.

- concepts/macro-loop-run-registry.md: the desktop bar passage names the active run identities, the summary-change emission from tick, mutator, tool, and command paths, and the event subscription with poll fallback; `updated:` becomes 2026-12-29

## [2026-12-29 02:05] update | Macro-loop read surfaces expose existing fields and JSON reports

The registry page now records status and stop-reason search, the current step status in the detail block, and the `json` tool input on `macro_status` and `macro_registry`; the lane-isolation page records the resolver session id and one-line summary rendered by status.

- concepts/macro-loop-run-registry.md: search fields, detail current-step status, and the tool JSON reports are recorded; `updated:` becomes 2026-12-29
- concepts/macro-loop-lane-isolation.md: the resolver status line names session id and the collapsed, capped summary; `updated:` becomes 2026-12-29

## [2026-12-29 06:48] update | git_auto_review early-close wording matches Close and the per-round record

The git_auto_review run-identity page now states that a round-1 early close skips Snapshot and writes no `authored.txt` at Close while still reaching Close, so it keeps its per-round record line and leaves the baseline pair and `authored.txt` absent.

- concepts/git-auto-review-run-identity-and-resume.md: the resume record states that an early close skips Snapshot and the authored.txt rewrite at Close, leaving the baseline pair and authored.txt absent and the stem not resumable; `updated:` becomes 2026-12-29

## [2026-12-29 07:10] update | Macro-loop progress semantics report honest counts and loop-aware position

The registry page now records the loop-aware `iteration K · step N/M` position label over each iteration or round's `loopRange` (with the legacy `loopIteration`-only fallback), the `progress` block of completed, skipped, and failed step records with the current verb's elapsed and bound and the last failure's bounded response class or summary, and the explicit `null` work-item field.

- concepts/macro-loop-run-registry.md: the store and display-position sections name the progress block, `loopRange`, and the loop-aware label; `updated:` stays 2026-12-29

## [2026-12-29 09:00] update | Macro-loop validates hot swaps before applying them

The hot-swap page now records the `validate <ref> [--run <run>]` and `macro_validate` preflight, which shares `hotSwap`'s frozen set and `structuralKey` comparison and answers one `frozen step <id> <verb>` line per violating frozen step while keeping `line N: message` for parse errors; the derived-from list names the shared handler module.

- concepts/macro-loop-hot-swap.md: the Preflight validation section names the shared frozen comparison, active-run selection, and refusal text; `updated:` becomes 2026-12-29

## [2026-12-29 09:15] update | Repository orientation names the task linter in make lint

The repository orientation page now names the task linter (`plugins/ai_dev/skills/task/scripts/lint.py --quiet`) beside markdownlint, jq, shellcheck, and the Python 3 frontmatter gate, matching the fifth surface `make lint` runs after `lint-tasks` joined the aggregate target.

- summaries/ai-modules-repository.md: the `make lint` passage names the task linter; `updated:` becomes 2026-12-29

## [2026-12-29 10:22] update | OpenCode read-only roles deny network actions

The agent definition portability page's read-only role passage now names the `webfetch`, `websearch`, and `experimental_image_generate` denies emitted for an OpenCode read-only role beside the `edit`, `execute`, `subagent`, and `skill` denies.

- concepts/agent-definition-portability.md: the read-only role rule list names the network denies; `updated:` becomes 2026-12-29

## [2026-12-29 11:48] create | Macro-loop state scales with executed work

The new state-scaling page records the compact persisted state with lazily materialized defaults, prompt args pinned to immutable spec snapshots and resolved in `structuralKey`, long return text referenced through per-attempt payload files outside `mailbox/`, and the per-run `sessions.json` index with per-run fallback for session, return-target, and abandoned-session lookups.

- concepts/macro-loop-state-scaling.md: created
- concepts/macro-loop-hot-swap.md: related-concepts link to the state-scaling page
- concepts/macro-loop-lane-isolation.md: related-concepts link to the state-scaling page
- index.md: listed the new page and updated the page count

## [2026-12-29 12:26] update | Macro-loop liveness reads backgrounded shell tool parts

The bounds page's lost-return passage now names the backgrounded shell tool part shape, whose `state.metadata.status` stays `running` for its `state.metadata.shellID` until a `type: "shell"` message with that `shellID` and a terminal top-level status appears anywhere in the history, beside the running shell message and running tool part shapes.

- concepts/macro-loop-bounds-and-retry-budget.md: the background-work passage names the backgrounded shell metadata shape and its completion match; `updated:` becomes 2026-12-29

## [2026-12-29 13:44] update | Macro-loop mailbox names carry the writing attempt

The bounds page now records the attempt-scoped canonical, aside, and session-fallback mailbox paths and the current-attempt pointer, replacing the session-only fallback path statement.

- concepts/macro-loop-bounds-and-retry-budget.md: nudge, bound warning, retry adoption, and `macro_return` passages name the attempt-scoped paths and current pointer; `updated:` becomes 2026-12-29

## [2026-12-29 13:50] update | Idle-failed macro-loop children skip the lost-return nudge

The bounds page now records that a dispatched child already idle with `outcome: "failed"` whose idle error classifies to a non-policy response such as `run_backoff` gets no lost-return nudge and takes the missing-return failure path on that tick, while a child with no idle error or a policy-classified failure still gets its single nudge.

- concepts/macro-loop-bounds-and-retry-budget.md: the last-resort paragraph, the idle-child section, and the first-grace nudge passage name the idle-failed non-policy exception; `updated:` stays 2026-12-29

## [2026-12-29 15:57] update | Macro-loop persists and renders a compact child activity summary

The bounds page now records the `activity` summary `childStateFrom` derives from the session history, its 200-character excerpt and 1024-byte serialized cap, the reconcile write onto `StepRecord.activity`, its clearing at fresh dispatch and `resetStoppedRecord`, and its rendering through `RunSnapshot.currentStep`. The registry page notes that `macro_status` renders the activity line while the registry entry omits the summary.

- concepts/macro-loop-bounds-and-retry-budget.md: the idle-child liveness passage names the activity summary, its derivation, persistence, clearing, and rendering; `## Derived from` adds `child-state.ts` and the `activity` field; `updated:` stays 2026-12-29
- concepts/macro-loop-run-registry.md: the Surfaces diagnosis paragraph names the `macro_status` activity line and the registry omission; `updated:` stays 2026-12-29

## [2026-12-29 16:55] update | Macro-loop on-demand child message verb

The bounds page now records the on-demand `message` control verb beside the tick-owned nudge and bound warning: its `macro message` CLI, `macro_message` tool, and `message` RPC surfaces; its dispatched-step or pending-resolver target set; its refusal of unknown, foreign, non-dispatched, and pending-control cases; and its `child_message`, `child_message_failed`, and `child_message_ignored` log events.

- concepts/macro-loop-bounds-and-retry-budget.md: the On-demand child message section records the verb, target set, refusals, and log events; `updated:` stays 2026-12-29

## [2026-12-29 18:46] update | Macro-loop registry surface list includes requeue and message

The registry page's repository-scoped run-tool list now names `macro_requeue` and the new `macro_message` tool beside the other `repo`-carrying tools.

- concepts/macro-loop-run-registry.md: the Surfaces paragraph adds `macro_requeue` and `macro_message` to the `repo`-carrying tool list; `updated:` stays 2026-12-29

## [2026-12-29 20:30] update | Macro-loop run control widens to step-scoped and mid-run actions

The registry and ownership pages now record the widened control surface: `requeue` retries `dispatched`, `failed`, `abandoned`, and `parked` records and adopts a stopped, failed, or untracked paused run so the written control is consumed on its own tick; `stop` accepts an optional step target that abandons only that dispatched record while keeping the run `running`; `answer` validates against stored question `options` while `default` stays a suggestion; and a `budget` control patches `Budget` fields on the next tick while refusing `params` and `agent` as immutable. The registry page's `repo`-carrying tool list also names `macro_budget`.

- concepts/macro-loop-run-registry.md: the control passage names the widened verbs, the step-scoped `stop`, validated answers, and the immutable-field budget top-up; the tool list adds `macro_budget`; `updated:` stays 2026-12-29
- concepts/macro-loop-run-ownership.md: the control adoption passage records requeue's stopped, failed, and paused adoption, parked restoration, step-targeted stop, answer validation, and budget top-up; `updated:` becomes 2026-12-29
- index.md: the ownership summary names the widened requeue, step-targeted stop, validated answer, and budget top-up

## [2026-12-29 20:45] update | Macro-loop review closes untracked control adoption gaps

The registry and ownership pages now record that requeue adopts an untracked `awaiting_operator` run as well as a paused one, clears a stale stop reason when a parked requeue restores `running`, and that a budget top-up adopts an untracked paused run so its control is consumed.

- concepts/macro-loop-run-registry.md: the control passage adds untracked `awaiting_operator` requeue adoption and untracked paused budget adoption; `updated:` stays 2026-12-29
- concepts/macro-loop-run-ownership.md: the control adoption passage adds the same adoption cases and stale stop-reason clearing; `updated:` stays 2026-12-29
- index.md: the ownership summary names the untracked `awaiting_operator` requeue and untracked paused budget adoption

## [2027-01-01 14:40] update | Macro-loop fold resolver bound falls back to a wrapper lane's first instance

The lane-isolation page now records that a completion fold with no own `commit`/`finish` step uses the bound of the lane's first member instance for its conflict resolver, so a wrapper lane opening with a short `command` guard caps the resolver at that guard's bound.

- concepts/macro-loop-lane-isolation.md: the settle-time fold passage names the completion-fold bound fallback (`folding[0] ?? sample` in `finalizeLanes`); `updated:` becomes 2027-01-01

## [2027-01-01 13:53] create | Smart-compacting keep-or-remove open question

A query page records the open question of whether smart-compacting still earns its place after substitution instrumentation, including the 14-day re-measurement shape, the first window's baseline and cost envelope, and the generic-413 `unknown-size` classification caveat.

- queries/smart-compacting-keep-or-remove.md: created
- concepts/opencode-plugin-loading.md: related-concepts link to the new query page
- index.md: listed the new query page and updated the page count

## [2027-01-01 16:39] update | Macro-loop holds a work item's later steps while its failure policy is owed

The bounds page records that a terminal record with an unapplied `owedAction: "failure"` gates every later instance of its own work item until the ordered-action gate opens and the policy applies, while the global blocker keeps covering only `stop`, `fail_fast`, and `escalate`.

- concepts/macro-loop-bounds-and-retry-budget.md: the failure-postures section adds the lane-scoped scheduler gate, its scope matching `markLaneSkipped`, the policy applying in `settleAll` phase 3 once the gate opens, and the split from `firstOwedBlockingIndex`; `updated:` becomes 2027-01-01
- index.md: the bounds summary names the lane-scoped scheduler gate

## [2027-01-01 22:57] update | Macro-loop recognizes the synthetic shell completion in liveness

The bounds page now records that a backgrounded shell tool part reads as completed from either a terminal `type: "shell"` message or a `type: "synthetic"` background-result message carrying `metadata.source: "shell"`, the `shellID`, and a terminal `state` such as `completed`.

- concepts/macro-loop-bounds-and-retry-budget.md: the liveness paragraph names both shell completion shapes; `updated:` stays 2027-01-01
