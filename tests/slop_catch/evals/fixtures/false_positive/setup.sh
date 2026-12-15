#!/usr/bin/env bash
# setup.sh: stage the false_positive fixture.
#
# Usage: setup.sh <target_dir>
#
# Writes <target_dir>/proj/draft.md: human-written prose about a neighborhood
# book swap using em dashes and curly quotes throughout (weak typographic
# findings, weight 0) and one genuine "not a matter of X, but of Y" contrast
# whose opposition is real and should be dismissed by the confirm-or-dismiss
# step. No slop vocabulary, phrase template, or strong tell appears.

set -euo pipefail

target="${1:?target dir required}"
mkdir -p "$target/proj"
proj="$(cd "$target/proj" && pwd)"

cat >"$proj/draft.md" <<'EOF'
# The book swap on Alder Street

The book swap started on a folding table outside the corner bakery. Neighbors brought paperbacks they had finished and took home something else to read. The first month drew a handful of people. By October, the table had become three crates and a borrowed canopy.

“We never expected it to grow this quickly,” said Marta, who keeps the sign-up sheet. She was careful to say “we,” though everyone knows she does most of the sorting. The crates fill up on Friday nights, when people drop off whatever they’ve finished during the week.

The delay in moving the swap indoors was not a matter of funding — the group had raised enough for shelves months ago — but of permission: the landlord would not allow shelving in the hallway. The bakery offered its back room — a narrow space with one window — and the volunteers turned it down because the door was too small for the crates. “We’d have to carry every box through the kitchen,” Marta said, “and that’s not fair to the bakers.”

For now the swap runs rain or shine, though “shine” has been doing most of the work this autumn. A tarp covers the table when the forecast turns. Readers leave notes inside the covers — a line about where they found the book, or what they thought of the ending — and the next reader often adds a reply. That habit was nobody’s idea in particular. It simply appeared, the way small customs do.
EOF

printf '%s\n' "$proj"
