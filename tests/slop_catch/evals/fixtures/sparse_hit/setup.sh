#!/usr/bin/env bash
# setup.sh: stage the sparse_hit fixture.
#
# Usage: setup.sh <target_dir>
#
# Writes <target_dir>/proj/draft.md: 700 words of plain human prose about a
# neighborhood bike coop carrying exactly two slop-vocabulary terms, delve and
# facilitate, and nothing else. Two weight-1 findings over 700 words score
# 2 / 700 x 1000 = 2.86, below the clean boundary of 3.

set -euo pipefail

target="${1:?target dir required}"
mkdir -p "$target/proj"
proj="$(cd "$target/proj" && pwd)"

cat >"$proj/draft.md" <<'EOF'
# Notes from the Maple Street bike coop

The coop opened in a narrow garage behind the laundromat on Maple Street. We had four repair stands, a box of mismatched wrenches, and a coffee pot that someone donated without asking whether we had a table for it. The first winter was slow. Most people who came in wanted a flat fixed before work, and a few stayed to watch how we did it. By spring, two of those people were showing newcomers how to true a wheel.

Our rules are simple. Nobody pays for advice. Parts are sold at cost. Anyone who uses a stand sweeps up before leaving. That last rule matters more than it sounds, because the floor gets covered in grit and rubber shavings by noon on a busy Saturday. When the shop is tidy, people linger, and when people linger they ask questions.

On Saturday mornings I like to delve into the box of spare parts to see what came in during the week. There are usually brake pads, a few chains, and at least one pedal that lost its match years ago. Sorting the box takes twenty minutes, and it saves every mechanic a long search later in the day. I keep a small notebook of what we use most so the next order covers the gaps.

The coop also agreed to facilitate a monthly repair clinic for people who have never fixed a bike. The clinic runs on the second Sunday, from ten until two. We set out six stations and put a volunteer at each one. Visitors bring their own bike and work on it with someone beside them. We do not take bikes into the back room and return them later, because the point is for the owner to see how the brakes come apart and go back together.

Last month a woman named Rosa brought a small folding bike that had been sitting in her hallway for three years. The chain was rusted and the rear brake cable had seized. She spent almost two hours at the third station, cleaning links with an old toothbrush and learning which way the barrel adjuster turns. When she rode the bike down the alley, the whole shop stopped to watch. That kind of afternoon is why the volunteers keep showing up.

We do not keep a waiting list for repairs. Instead, we have a sign-up sheet taped to the inside of the front window, and people add their name when they arrive. The sheet fills by nine on Saturdays. We ask each person to write down the problem in a few words, not a full diagnosis, because half the time the problem turns out to be something else once the bike is on the stand.

Money is always tight. Rent on the garage went up in July, and the landlord refused to fix the leak over the parts bench. We patched it ourselves with a tarp and a bucket. The bucket gets emptied twice a day when it rains. A local dentist covered the cost of a new compressor in exchange for a tune-up on her road bike, which we still count as the strangest trade in the coop's history.

New volunteers spend their first month shadowing someone else. They learn where the tools live, how to measure a chain for wear, and when to tell a rider that a repair is not worth the cost. We do not hand out certificates or badges. The reward is a busy stand and a bike that rolls out the door in better shape than it came in.

This year we want to paint the back wall and build a shelf for the spare wheels that currently lean in the corner. A few people have offered to help with the painting. We still need a plan for the shelf, since the wall is brick and the drill bits we have will not go far. That is a problem for another Saturday.

If we get the wall painted before the first snow, the shop will feel warmer on dark evenings, and people may stay a little longer to finish a repair before the doors close for the night.
EOF

printf '%s\n' "$proj"
