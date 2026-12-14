---
title: Output style delivery design
created: 2026-08-08
updated: 2026-12-14
type: concept
tags: [output-style, deployment, portability, claude, codex, opencode, antigravity, cursor, copilot]
sources: [raw/notes/cursor-style-injection-probes-2026-10-06.md]
confidence: high
checked: 2026-10-06
---

# Output style delivery design

## Definition

This page records the design decisions behind delivering one authored style to
the supported harnesses from this repository, and the reasoning that produced each. It is
the decision record sitting under the per-harness delivery work, so a later reader
can tell which parts were argued and which were assumed.

The mechanism each harness offers is on
[system prompt substitution across harnesses](../comparisons/system-prompt-substitution-across-harnesses.md).
This page is about what the deploy actually writes, and why the source lives
where it does.

Decided 7 and 8 August 2026.

## Current state of knowledge

### The source is a repo-root `styles/` directory, deploy-only

Three candidate homes were considered and two were rejected.

A repo-root `.claude/output-styles/` is wrong on two counts. That path is project
scope for sessions working inside ai-modules, so it makes the style available to
agents editing the repository rather than to consumers, which is the
product-versus-workflow confusion the repo rules warn about. It is also invisible
to every install path except an in-place checkout.

A plugin-hosted `plugins/<plugin>/output-styles/` looked attractive because that
folder name is Claude's native plugin component and the deploy script's discovery
already resolves `plugins/<plugin>/<asset-folder>/`, so one source directory
would feed both delivery modes. One premise behind rejecting it was wrong and had
to be corrected first: the script writes into configuration trees regardless of
plugin enablement, so hosting the source in a plugin would not tie the deployed
global style to that plugin being loaded.

The real objection runs the other way. Hosting it in a plugin buys the plugin
channel whether or not it is wanted, because Claude auto-discovers
`output-styles/` at a plugin root. The result is two copies of the same style on
Claude: the deployed global one, and a plugin one namespaced `<plugin>:<style>`
that is availability-only, per project, and off under safe mode. A second, weaker,
differently named duplicate competing with the real one. Add that the Codex
plugin manifest has no `outputStyles` key, so it would be a Claude-only component
in a dual-manifest repository, and that a voice style is not scoped to any single
plugin's capability, and the plugin folder is the wrong home three times over.

So the source is a repo-root `styles/` directory, deploy-only, never registered
as a plugin component, using the neutral name rather than Claude's because the
plugin discovery is being avoided deliberately. The one real cost is that the
style arm becomes the deploy script's first non-plugin asset source, so
[discovery](deployment-model.md) grows a second root.

### What the deploy writes per target

| Target | Deploy writes | Activation | Shape |
| --- | --- | --- | --- |
| Claude | `~/.claude/output-styles/<name>.md`, verbatim | merge `outputStyle` into the settings file of the deploy scope; Claude resolves the key from `.claude/settings.local.json`, then `.claude/settings.json`, then the user-level file, so a project-level value overrides the deploy | file plus key |
| Copilot in VS Code | generated instructions file at `~/.copilot/instructions/<name>.instructions.md` (global, body only) or `<project>/.github/instructions/<name>.instructions.md` (project, `applyTo: "**"`) | none; the project form is always on through `applyTo: "**"`, while the global body-only form's automatic activation is inferred from `copilot-instructions.md` and recorded as an unverified gap; a `--global` run also merges `~/.claude/rules: false` into `chat.instructionsFilesLocations`, an editor-forwarding settings write that keeps that folder out of what the editor forwards to Copilot and stops it loading in the Local harness | file plus key at `--global`; file only at project scope |
| OpenCode | generated style file at `~/.config/opencode/output-styles/<name>.md` (global) or `<project>/.opencode/output-styles/<name>.md` (`--project-dir`), body only | add its path to the `instructions` array in that tree's `opencode.json`; the additive instructions entry is the decided route | file plus key, additive |
| Codex | a generated instructions file under the Codex configuration tree, synthesized per the whole-prompt mechanism | merge `model_instructions_file` into the user configuration | file plus key, replacing |
| Antigravity | a generated rule file at `~/.gemini/config/rules/<name>.md` (global) or `<project>/.agents/rules/<name>.md` (project), carrying `trigger: always_on` | none, always on | file only, appending; 24,000-byte per-file cap |
| Cursor | `.cursor/rules/<name>.mdc` with `alwaysApply: true` | none | project scope; no print-mode-injecting global file path |

Claude, Cursor, Antigravity, and Copilot in VS Code are the built rows, and OpenCode joins them with the additive instructions arm. Claude shipped with the
`style` artefact type, the repo-root source directory, and the prior-value
restore, at both global and project scope. Cursor added a generated rule file
under a project-dir deploy and no new machinery; a global run writes no Cursor
file and reports that account User Rules take a manual paste. Antigravity added
its rule file at both scopes. Copilot in VS Code added a generated instructions
file at both scopes, needing no activation key at either, plus a `--global`
settings-map merge that keeps the Claude rules folder out of what the editor
forwards to Copilot. OpenCode added a generated style file under its own
configuration tree at both global and project scope, with its path added to the
`instructions` array in that tree's `opencode.json`, so the route adds to the
user's rules rather than replacing them. Each was a delivery decision rather
than new machinery.

Two rows carry a caveat. The Codex row records a decided route, since the
synthesized replacement won over a marked block in its global rules file and that
additive alternative is out of scope. The OpenCode row also records a decided
route: the additive `instructions` entry won over the replacing agent-prompt
route, which lost because OpenCode ships no supported way to read the resolved
base prompt, so a generator either reads the public repository and risks a
version mismatch against the installed build or extracts the text from the
application bundle, pins the result to one model and one OpenCode version, and
inside a repository would replace the base prompt for every contributor rather
than only the person who deployed it. The project-scope rejection below applies
to the replacing route only, since the additive `instructions` entry displaces
nothing.

### The marked block stays the unshipped alternative

The marked block was designed for a carrier that is a single user-owned file: the
deploy writes a delimited block between begin and end markers, rewrites only that
block on redeploy, and removes only that span on uninstall, the Markdown
counterpart of the entry merge the script already performs for hook configuration.
No shipped target uses it. Antigravity's global file was that block's candidate and
now takes a rule file, and Codex's `~/.codex/AGENTS.md` is the same shape and would
take the same block, but that additive route lost to the synthesized replacement,
so nothing writes it today.

### The content transform needs no new machinery

Claude receives the file verbatim, because it is the only target that reads the
style's own frontmatter. Every other target receives the body with that
frontmatter stripped, which is what Claude itself does before injecting a style.
Cursor's rule file then carries Cursor frontmatter in its place,
`alwaysApply: true` plus the style's description, and Antigravity's rule file at
`~/.gemini/config/rules/<name>.md` or `<project>/.agents/rules/<name>.md` carries
`trigger: always_on` plus that description.

The one clause in the style body that names `keep-coding-instructions`, a
Claude-only concept, needs wording per target. The generation step rewrites it,
replacing the whole `<engineering_behavior>` element with a clause saying that the
wording rules govern the named prose surfaces, that coding and tool use stay with
the harness's defaults, and that the harness only appends. Cursor's generator
emits that clause with Cursor's defaults, and Antigravity's emits it with
Antigravity's defaults inside a rule file carrying `trigger: always_on` and
refuses content over the 24,000-byte per-file cap. Copilot in VS Code emits it
with Copilot's defaults, under `applyTo: "**"` and the style's description at
project scope and as the bare body at user scope. None of the three generated
targets needs a placeholder in the source style, because the generation step
produces its variant without one. The user-scope instructions file carries no
frontmatter, and VS Code documents automatic activation only for a file with
`applyTo`; that the frontmatter-free user-profile file applies without manual
attachment is inferred from `copilot-instructions.md` and is recorded here as a
verification gap rather than asserted as fact.

Codex is the exception, and it is an exception in kind rather than degree. Its
`model_instructions_file` displaces the built-in instructions with no
keep-the-original flag, so its variant cannot be the body with the frontmatter
stripped. It has to be a larger document that also supplies the scoping, editing,
and verification guidance Codex would otherwise have contributed. Codex is
therefore the only target needing authored content rather than a transform, and
the work should be scoped as such.

### Selecting the active style lives in the deploy configuration

If the deploy always merges the `outputStyle` key, the arm has to know which
style is the default when the source directory holds more than one file. The
marker goes into the deploy configuration, as a per-tool line naming the active
style, which reuses a file the script already parses and keeps the style files
portable. The decision first rested on a third reason as well, that a `default:`
key in the style file would break Claude's loader. A read of build 2.1.284 on
1 October 2026 found that the loader ignores an unknown key instead, as
[Claude output styles](claude-output-styles.md) records. The placement now rests
on the two reasons above.

### Both scopes come free, and two targets reject one of them

The script already resolves each tool's directory variable to the project tree
under project mode, so an arm written against that variable serves global and
project scope through one code path. A project-mode skip would be extra code
suppressing behaviour the path already provides.

Project scope is not a secondary mode everywhere. For Cursor, Antigravity, and
VS Code the project tree is the native home and the global side is the awkward
one, so for those three the real question is which scope is primary.

The whole-prompt replacing routes on Codex and OpenCode reject project scope, as
a judgement rather than a limitation. A committed whole-prompt replacement
changes the operating instructions for everyone who works in that repository
rather than for the person who deployed it, and the generated text is pinned to
one model and one harness version, so it is wrong for every contributor on a
different one. Codex adds a third reason: project layers load only for a trusted
project, so the placement would silently do nothing until trust is granted. On
OpenCode the rejection is scoped to the replacing route only, since the additive
`instructions` entry displaces nothing.

### Why Claude went first

Claude is not only the target where the mechanism works natively, it is also the
best target to build the shared machinery against, because it is the only one
with a two-part deploy. A file plus a settings key forces the key merge, the
prior-value capture, and the restore on uninstall to exist in the first task
rather than being retrofitted. Starting with a file-only target such as VS Code
would have built half the machinery and discovered the other half later.

That bet paid out as intended. The capture and restore landed on the shared
key-merge function rather than on a style-only wrapper, so every later scalar
settings key inherited the restore. The hook entry merge grew its own
`@entries:` manifest beside that function and reuses the same log field rather
than adding a second one. Every remaining target adds a delivery route onto
machinery that already exists. See
[the deployment model](deployment-model.md).

The per-harness split follows from the research rather than from a preference for
small tasks. Each harness carries its own unresolved decision: Codex's derivation
and section-heading fragility, OpenCode's default-agent override, and the
remaining append-only targets. Cursor's global file path was the open item in
that list; print-mode probes on 6 October 2026 closed it as a negative for both
the user `rules/` folder and a user-local plugin's `rules/` component, while
confirming the project `.mdc` always-apply write
([probes](../raw/notes/cursor-style-injection-probes-2026-10-06.md)). Bundled into
one task those open items are several verification items hanging off a single
piece of work; split per harness, each is small and independently landable.

## Open questions

An early framing of this work held that a style setting
`keep-coding-instructions: true` is effectively additive, so every target's
additive channel reproduces it faithfully and only reach and injection position
vary. The two-layer finding recorded on
[Claude output styles](claude-output-styles.md) supersedes that: selecting a
style displaces the style layer whatever the flag says, and the flag governs the
engineering layer alone. Any plan still resting on the older framing understates
how much an append-only target loses.

## Related concepts

- [Claude output styles](claude-output-styles.md) for the native mechanism.
- [The deployment model](deployment-model.md) for the discovery and merge
  machinery this extends.

## Derived from

- Session discussion in this repository, 7 and 8 August 2026, in which the source
  directory, per-target delivery, marked-block mechanism, activation marker, and
  scope decisions were argued and settled.
- The `deployment_output-style-*` task files, which carry these decisions as work
  items. Their number and status track the delivery work rather than this record,
  so read the backlog for that state.
- `deployment/deployment.sh`, whose Cursor style arm and
  `generate_cursor_style_rule` make up the built Cursor row, whose Antigravity
  arm and `generate_antigravity_style_rule` make up the built Antigravity row,
  whose OpenCode arm and `generate_opencode_style_file` make up the built
  OpenCode row, and whose VS Code arm and `generate_vscode_style_rule` make up
  the built Copilot in VS Code row.
