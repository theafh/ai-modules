---
ingested: 2026-12-15
sha256: cb8e42a754dcfe6fb3333d81817c16112a1e424d01dcf03fb7e996f1f38619f9
---

# OpenCode subagent delivery observations, 2026-12-06 to 2026-12-13

Local session records on the author's workstation, outside the repository; the
relevant content is excerpted below as the authoritative copy. No machine path
or session id is given.

## Delivery shape

In OpenCode sessions in this window, a subagent call returned within seconds as
a launch handle rather than waiting for the helper's result. The helper's result
arrived minutes later as a synthetic background-result message, which resumed the
session only after the parent ended its turn.

## Polling observed despite a prompt-level ban

- One session made 338 `date` and `sleep` shell calls across 531 assistant turns.
  Nine subagent calls returned in seconds, while their results arrived minutes
  later as background-result messages. Its prompt already carried a bound rule
  forbidding sleeping, polling, or waiting for a clock time, and it still
  polled 338 times.
- Another session made 40 `sleep` calls between rounds.
- A third session wrote that it would wait for the gate subagent rather than
  poll, then polled 0.6 seconds later, making 47 poll calls before it finally
  ended the turn. The background result resumed the session 14 minutes later.
  Its reasoning worried that ending the turn would end the outer step
  prematurely.

## Reading

A ban on clock waits is not enough on its own: the parent also needs explicit
authorization to end its turn while a background helper is in flight, and the
allowed harness wait path must be named. A poll cannot observe the helper and
only consumes turns and context.
