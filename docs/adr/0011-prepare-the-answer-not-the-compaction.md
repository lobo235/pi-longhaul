# Prepare the summarizer's answer, not the compaction

A compaction stops the agent while the summarizer answers: in 895 recorded compactions of one user the median wait was
19 seconds and the longest 295. The question can be asked earlier, while the agent works (`prepareAhead`). By the time
pi compacts, though, the session has moved on: a rule was given, a decision remembered, a file changed.

So only the model's answers are prepared. The background pass is the ordinary pass, run for its calls; at the compaction
the ordinary pass runs again over the branch as it is then, with each kept answer standing in for the same question. Code
still writes every fact and checks every claim against the state it will be stored in (ADR 0002).

## Considered options

- **Prepare the whole compaction and hand it to pi.** The simplest, and what other extensions do. Rejected: the state
  would be the one before the last turns. A `longhaul_remember` or an answered question in between would share its id
  with an item of the prepared state, or be missing from it: 211 of 896 recorded compactions had one in the last 12,000
  tokens.
- **Prepare it, and throw it away when anything was recorded since.** Safe, but it loses about a quarter of the
  prepared answers, and the git state and running tasks would still be old.
- **On for everyone.** Rejected: an unused answer costs a call, and on a local server with one slot the agent and the
  summarizer wait for each other. It is a key, off by default, that the setup guide asks about.

## Consequences

The kept window is longer than pi would make it, by what was said since the answer was asked for (at most 32,000
tokens, less on a small window; past that the answer is dropped). Longhaul has to choose the cut itself, and pi does not export its own
function, so `src/preparation.ts` follows it and a test compares the two on every pi that is vendored.
