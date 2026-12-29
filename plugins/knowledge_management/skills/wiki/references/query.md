# Query the Wiki

Reference for the `<query>` operation, moved here from the hub. Read it when answering a question from the wiki.

<query>
When the user asks a question about the wiki's domain:

1. **Read `index.md`** to identify relevant pages.
2. **For wikis with 100+ pages**, also run a recursive search across all
   `.md` files for key terms, because the index alone may miss relevant content.
3. **Read the relevant pages.**
4. **Synthesize an answer** with citations:
   `Based on [page-a](concepts/page-a.md) and [page-b](entities/page-b.md)…`
5. **File the answer back on the three-page-or-novel-reasoning trigger.**
   Filing is the default action for an answer that draws on three or more
   wiki pages, or that carries cross-page reasoning present on no single
   page. Those are the answers painful to re-derive. An answer restating one
   or two pages is a direct lookup, so it stays in chat. Pick the type by
   entry point: `comparisons/` for X-vs-Y, `summaries/` for topic-organized
   digests, `queries/` for question-organized answers (see `<page_types>`).
   Two provisions keep the trigger deterministic:
   - **File the first synthesis while validation is pending.** An answer the
     user has not yet reacted to gets filed on the same trigger, and its
     page carries `confidence: medium`, a field every page type takes.
     Write `medium` for a first synthesis however many pages it draws on:
     what stays pending is the user's validation, while the `high` that the
     `**Confidence**` bullet in `<write_or_update_pages>` reserves for
     multi-source support speaks to the evidence behind the claims, so the
     two signals answer different questions. A page filed as `query`
     states that same pending status in its "Confidence and caveats"
     section. A later user correction is an ordinary page update on the
     `<write_or_update_pages>` path.
   - **State a concrete reason whenever you skip a trigger-worthy answer.**
     Name that reason in the one-line decision report below.
6. **Record a `query` entry when the query changed files.** A query that
   filed a page or updated existing pages records one entry listing exactly
   those files, folding into the work unit's open entry when one exists. A
   query that answered from what was already there changed nothing, so it
   writes nothing and the in-chat answer is its only trace (see
   `<appending_to_log>`).
7. **Report the filing decision in one line.** Close every query answer with
   one line covering whichever branch happened: filed → name the created
   page's path (for example, `Filed: queries/widget-default-color.md.`);
   skipped → state the trigger's own condition the answer failed to meet:
   that it drew on fewer than three pages and carries no cross-page
   reasoning or synthesis, not just that it was a single-page lookup. A
   worked skip line reads `Not filed: the answer drew on fewer than three
   pages and carries no cross-page reasoning, so it stays in chat.` This
   line stands in place of asking permission before filing: decide on the
   trigger, report the call, and let the user correct it in the next turn,
   the same surface-the-auto-choice shape
   `<adopt_when_user_named_the_path>` uses.
</query>
