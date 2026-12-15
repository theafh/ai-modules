# Structural tells

<structural_tells>

<role>
Read this ruleset against the same draft the literal detector scanned. It
covers the tells that live in sentence shape, framing, rhythm, and layout
rather than in any fixed string. Confirm each candidate against the surrounding
text before reporting it.
</role>

<layer_boundary>
The literal layer owns every tell a fixed string decides: vocabulary, phrase
templates, and typographic characters. The bundled `detect_slop.py` finds those
and emits JSON findings. The judgement layer owns every tell that needs the
surrounding text, and this ruleset covers them. Report a confirmed judgement
tell in the `judgement` layer of the report with no confidence tier; it never
enters the literal density score.

The negation-antithesis family is the one tell the agent confirms before it
reports, and it lives entirely in this ruleset: the source table carries no
pattern for it, so the detector emits nothing for it and the ported inventory
stays a pure transcription. Look for the candidate skeletons named in that
entry, then confirm or dismiss each candidate against its context, because the
construction is also good human prose when the contrast is real. Report a
confirmed candidate as a tell and leave a dismissed one out of the report
entirely. Every other tell in this ruleset reports from the judgement layer
alone.
</layer_boundary>

<band_raise>
Count the distinct structural tells that hold across the draft after
confirmation. When three or more distinct structural tells hold, raise the
reported band one step (clean to watch, watch to heavy) and name the structural
tells that drove the raise. The band moves up only: the script's literal-layer
band is the floor. Structural tells add no density points and never change the
literal-layer reduction target; the raise is cleared only by rewriting the
structural tells the report names.
</band_raise>

<sentence_shape>

<tell id="negation_antithesis">
<shape>
A claim built as a rejected first half and an elevated second: `it is not X,
but Y`, `this isn't just a tool — it's a partner`, `less a rewrite, more a
rethink`.
</shape>
<illustration>
It is not a cost problem, but a focus problem.
</illustration>
<why_it_reads_as_a_tell>
The balanced reversal manufactures contrast whether or not the two halves
really oppose each other, and the rhythm is a hallmark of machine-drafted
prose.
</why_it_reads_as_a_tell>
<confirm_or_dismiss>
Look for the candidate skeletons `isn't just … it's`, `is not X, but Y`,
`less X, more Y`, and their variants. Confirm the candidate when the reversal
manufactures contrast the sentence does not need; dismiss it when the
opposition is real, a genuine human argument, and the sentence needs the
distinction. Leave dismissed candidates out of the report entirely.
</confirm_or_dismiss>
<rewrite_direction>
State the claim directly. Keep the contrast only where both halves are real
and say what actually differs.
</rewrite_direction>
</tell>

<tell id="correlative_escalation">
<shape>
`not only X, but also Y`, reaching for weight the content does not carry.
</shape>
<illustration>
It not only speeds up review, but also transforms how teams think.
</illustration>
</why_it_reads_as_a_tell>
The paired escalator promises a second, larger point and often delivers a
restatement of the first.
</why_it_reads_as_a_tell>
<rewrite_direction>
Name the one effect that matters and let the second stand on its own only when
it adds a distinct fact.
</rewrite_direction>
</tell>

<tell id="tricolon_habit">
<shape>
Three parallel items everywhere, in adjectives, clauses, and list lengths
alike, regardless of how many the subject actually has.
</shape>
<illustration>
The tool is fast, flexible, and future-ready.
</illustration>
<why_it_reads_as_a_tell>
The rule of three applied to every list flattens real differences in count and
turns a specific inventory into a cadence.
</why_it_reads_as_a_tell>
<rewrite_direction>
List the items the subject actually has, in the order they matter, with no
third item added for rhythm.
</rewrite_direction>
</tell>

<tell id="participial_trailing_clause">
<shape>
A sentence that closes on a floating `-ing` clause of benefit: `…, ensuring
seamless collaboration`, `…, allowing teams to focus on what matters`.
</shape>
<illustration>
The dashboard updates every minute, giving leaders the visibility they need.
</illustration>
</why_it_reads_as_a_tell>
The trailing participle adds a consequence the sentence never argues for, and
the construction repeats until every sentence ends on the same upward note.
</why_it_reads_as_a_tell>
<rewrite_direction>
Cut the benefit clause, or promote the benefit to its own sentence with the
evidence that makes it true.
</rewrite_direction>
</tell>

<tell id="uniform_rhythm">
<shape>
Sentences and paragraphs of near-identical length across the whole draft,
with no short sentence for emphasis and no long one for a complex thought.
</shape>
<illustration>
Every paragraph runs three sentences of fifteen to twenty words, opening with a
topic sentence and closing with a summary.
</illustration>
<why_it_reads_as_a_tell>
Prose that never changes pace reads as generated cadence rather than a person
following the weight of each thought.
</why_it_reads_as_a_tell>
<rewrite_direction>
Vary sentence and paragraph length with the content: a short sentence for the
point that lands, a longer one where a thought needs its conditions.
</rewrite_direction>
</tell>

</sentence_shape>

<framing_and_stance>

<tell id="prompt_restatement">
<shape>
An opening sentence that hands the question back before answering it.
</shape>
<illustration>
You asked whether the migration is worth the cost. That is an important
question, and the answer depends on several factors.
</illustration>
</why_it_reads_as_a_tell>
Restating the prompt delays the answer and mirrors the request instead of
speaking to the reader.
</why_it_reads_as_a_tell>
<rewrite_direction>
Open with the answer or the first fact the reader needs.
</rewrite_direction>
</tell>

<tell id="sycophantic_opener">
<shape>
`Great question!`, `You're absolutely right`, and their relatives.
</shape>
<illustration>
Great question! Let's look at what the data shows.
</illustration>
<why_it_reads_as_a_tell>
The praise addresses the asker's ego rather than the work, and a writer with a
stake in the answer rarely opens with applause.
</why_it_reads_as_a_tell>
<rewrite_direction>
Drop the praise and start with the answer.
</rewrite_direction>
</tell>

<tell id="structure_announcement">
<shape>
`Let's dive in`, `In this article, we'll explore…`, narrating the document
instead of writing it.
</shape>
<illustration>
In this section, we will explore three ways to reduce onboarding time.
</illustration>
</why_it_reads_as_a_tell>
The sentence describes the document's own structure and adds nothing the
reader can use.
</why_it_reads_as_a_tell>
<rewrite_direction>
Cut the announcement and start with the first point.
</rewrite_direction>
</tell>

<tell id="false_balance">
<shape>
`While X offers real benefits, it also presents challenges`, with neither side
developed.
</shape>
<illustration>
While remote work offers real benefits, it also presents challenges.
</illustration>
<why_it_reads_as_a_tell>
The balanced frame sounds judicious while naming no benefit, no challenge, and
no conclusion.
</why_it_reads_as_a_tell>
<rewrite_direction>
State the actual benefit and the actual problem, or take the position the
evidence supports.
</rewrite_direction>
</tell>

<tell id="weasel_attribution">
<shape>
`studies show`, `experts agree`, `many argue`, with no source behind them.
</shape>
<illustration>
Studies show that shorter meetings improve focus.
</illustration>
</why_it_reads_as_a_tell>
The unnamed authority borrows credibility without giving the reader anything
to check.
</why_it_reads_as_a_tell>
<rewrite_direction>
Name the study, expert, or group, or state the claim as the writer's own.
</rewrite_direction>
</tell>

<tell id="hollow_hedging">
<shape>
Stacked modals and qualifiers that leave no claim standing.
</shape>
<illustration>
It could potentially be argued that this may perhaps improve outcomes.
</illustration>
<why_it_reads_as_a_tell>
The stacked qualifiers protect the writer from committing to anything, and the
reader cannot tell what is actually being claimed.
</why_it_reads_as_a_tell>
<rewrite_direction>
Make the claim at the strength the evidence supports and keep one qualifier
only where real uncertainty exists.
</rewrite_direction>
</tell>

</framing_and_stance>

<closing_moves>

<tell id="recap_conclusion">
<shape>
`In conclusion` or `To sum up` followed by a restatement of what the reader
just read.
</shape>
<illustration>
In conclusion, the migration saves time, reduces errors, and improves morale.
</illustration>
</why_it_reads_as_a_tell>
The closing label and summary repeat the body without adding a decision or a
next step.
</why_it_reads_as_a_tell>
<rewrite_direction>
End on the consequence, the open question, or the next action instead of a
recap.
</rewrite_direction>
</tell>

<tell id="uplift_closer">
<shape>
`the future of X is bright`, `one thing is clear`, `it remains to be seen`, or
a call to action nobody asked for.
</shape>
<illustration>
The future of the project is bright, and one thing is clear: the possibilities
are endless.
</illustration>
<why_it_reads_as_a_tell>
The closer reaches for uplift or suspense in place of a concrete fact the
draft can stand on.
</why_it_reads_as_a_tell>
<rewrite_direction>
Close with the last specific fact, decision, or open item the reader needs.
</rewrite_direction>
</tell>

</closing_moves>

<texture_and_layout>

<tell id="empty_intensifiers">
<shape>
`significantly`, `truly`, `incredibly`, `game-changing`, `robust`,
`comprehensive`, doing the work a specific would do.
</shape>
<illustration>
The new process is a truly comprehensive, robust improvement.
</illustration>
</why_it_reads_as_a_tell>
The intensifier asserts importance without supplying the measurement, scope,
or detail that would make it land.
</why_it_reads_as_a_tell>
<rewrite_direction>
Replace the intensifier with the specific it stands in for: the number, the
scope, or the consequence.
</rewrite_direction>
</tell>

<tell id="metaphor_inflation">
<shape>
`journey`, `landscape`, `backbone`, `cornerstone`, `north star`, reached for
where a plain noun fits.
</shape>
<illustration>
Data is the backbone of our digital transformation journey.
</illustration>
<why_it_reads_as_a_tell>
The metaphor adds grandeur and removes the concrete referent the reader needs.
</why_it_reads_as_a_tell>
<rewrite_direction>
Use the plain noun: the system, the process, the goal, or the plan.
</rewrite_direction>
</tell>

<tell id="decorated_list_uniformity">
<shape>
Every bullet as `**Term** — explanation`, emoji or checkmark bullets, all
items the same length.
</shape>
<illustration>
- **Speed** — faster delivery across every team
- **Quality** — higher standards across every team
- **Trust** — stronger confidence across every team
</illustration>
</why_it_reads_as_a_tell>
The repeated decoration and identical length make distinct points look
interchangeable and bury the one item that matters.
</why_it_reads_as_a_tell>
<rewrite_direction>
Write each item as plain prose at the length its content needs, and let the
important item stand out.
</rewrite_direction>
</tell>

<tell id="definitional_filler">
<shape>
A paragraph defining an obvious term before the point arrives.
</shape>
<illustration>
Collaboration means working together toward a shared goal. In our team, it
shows up in weekly reviews.
</illustration>
<why_it_reads_as_a_tell>
The definition tells the reader what they already know and delays the
observation that follows it.
</why_it_reads_as_a_tell>
<rewrite_direction>
Start with the observation or the point and drop the definition.
</rewrite_direction>
</tell>

<tell id="flat_coverage">
<shape>
Every section given the same depth regardless of what matters.
</shape>
<illustration>
A release note gives a one-line config flag and a major breaking change the
same two-sentence treatment.
</illustration>
</why_it_reads_as_a_tell>
Equal weight on unequal material leaves the reader to guess what matters and
suggests the outline rather than the subject is driving the draft.
</why_it_reads_as_a_tell>
<rewrite_direction>
Give the load-bearing section the space it needs and compress the minor ones
to a line or cut them.
</rewrite_direction>
</tell>

</texture_and_layout>

</structural_tells>
