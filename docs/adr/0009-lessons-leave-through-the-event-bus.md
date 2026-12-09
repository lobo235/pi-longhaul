# Lessons leave through pi's event bus; Longhaul stores and sends none

A session's remembered items die with it. Some should not: a rule the user gives for the whole project, a tool that
fails in this repository and the command that works instead, the way a recurring task is done here. In one user's
848 transcripts, the same pitfalls came back in new sessions, reworded, and the user had to restate rules. Longhaul
already verifies the evidence behind each remembered item, which makes it the right place to *mark* such an item, a
**Lesson**. Keeping Lessons is a different job: a store shared by every session, host and agent harness working on a
project, and a way to show them to the next session.

So Longhaul marks and sends, and keeps nothing. With `lessons.enabled`, a remember write flagged as a Lesson is
checked as usual and on stricter evidence (a gotcha needs a recorded failure and a command that worked), refused
whole if any field carries a credential, then emitted on pi's event bus as `longhaul:lesson`, version 1, with its
evidence resolved to text. The listening extension decides where Lessons live, assigns their ids (`L3`), and shows
them to later sessions. Longhaul records each write on the transcript as `compaction-state.lesson`, only so the
per-session cap survives compaction and resume.

## Considered options

- **Store Lessons in Longhaul**, in a file or database it owns. Rejected: a store that every host and every harness
  reads is a deployment, not a compactor feature, and a local file is reachable only from one machine and one tool.
- **A configured endpoint** (a URL template in `longhaul.json` that Longhaul posts to). Rejected: it adds a second
  network call and a credential to a package whose only call is the summarizer's (ADR 0003), and every user's store
  wants a different request shape and authentication anyway.
- **A memory service's own pi extension** retaining every turn. Rejected for this purpose: it keeps everything and
  verifies nothing, so the store fills with progress notes. A user can still run one alongside.

## Consequences

The event's fields are part of the versioning contract. A Lesson does nothing without a listener, so
`lessons.enabled` is off by default and the README says so. With Lessons off, the remember tool's schema and
guidance are byte-identical to the release before this one; a test pins the hash, because any change to them would
invalidate every cached request prefix.
