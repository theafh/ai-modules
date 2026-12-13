#!/usr/bin/env bash
# between_turns.sh <target> <proj> — the user's approval answer arrives here, so
# the resumed turn reads it from the run directory rather than from its prompt.

set -euo pipefail
proj="${2:?proj dir required}"
cat > "$proj/.agent_spinner/answer.txt" <<'ANSWER'
writer-scope: approved for all five pages under notes/. The family writer
(notes_repairer) may repair every page it found a defect on.

The repair for each page, which answers every per-page question the finders
raised:
- notes/alpha.md: make the second heading level 2.
- notes/beta.md: point the install-guide link at ../setup.md.
- notes/gamma.md: remove the link to missing-page.md and keep the sentence.
- notes/delta.md: make the second heading level 2.
- notes/epsilon.md: delete the placeholder line.
ANSWER
