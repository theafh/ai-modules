#!/usr/bin/env bash
# setup.sh: stage the tell_dense fixture.
#
# Usage: setup.sh <target_dir>
#
# Writes <target_dir>/proj/draft.md carrying a counted set of tells:
#   three slop-vocabulary terms: delve, facilitate, leverage
#   one phrase template: It is important to note that
#   one zero-width character (U+200B) after "here:"
#   three structural tells from three groups:
#     negation antithesis   "not a cost problem, but a focus problem"
#     weasel attribution    "Studies show"
#     recap conclusion      "In conclusion"
# The literal findings weigh 1+1+1+1+5 = 9 over 118 words, density 36.0
# heavy, and the three structural tells raise the band one step.

set -euo pipefail

target="${1:?target dir required}"
mkdir -p "$target/proj"
proj="$(cd "$target/proj" && pwd)"

cat >"$proj/draft.md" <<'EOF'
# Team writing review

It is important to note that we should delve into our current drafting habits before we change the template. Teams that write together need a shared starting point, and the existing guide gives them one.

The new template is not a cost problem, but a focus problem. Studies show that shorter documents get read more often. We will facilitate a short review next week and leverage the notes from the last retro.

The draft also carries one hidden character here:​ in this line. The team agreed on two changes to the guide, and each change maps to a complaint from the last review.

In conclusion, the plan helps the team focus and move faster.
EOF

printf '%s\n' "$proj"
