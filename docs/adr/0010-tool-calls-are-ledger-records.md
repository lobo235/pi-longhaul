# Tool calls are Ledger records: one canonical text, redacted whole when they name a credential

The Ledger recorded only shell commands. A session that works through tools (a deploy through an MCP proxy, a wiki
write, a browser step) had no record of the work that mattered, so a gotcha whose fix was a deploy could not cite it:
on 2026-12-10 a live session cited an unrelated probe as the fix, because one was required and the deploy had no id.
Now a call of any tool but pi's file tools is a command record (`tool: true`), its error flag its exit code.

Its text is canonical: the tool's name, then its arguments with their keys sorted, so equal arguments give equal text
whatever order the model wrote them in (the idea of RFC 8785, without its number rules). A proxy's call, any
`{tool, arguments | args, operation: "call"}` with no other field, is written `<proxy> <tool> <its arguments>`, its
arguments parsed when they arrive as a JSON string. The shape decides, never the proxy's name. A retry with reordered
keys is then the same record, so its error closes and it counts as failed-then-fixed, and a Lesson's fix reads as
the call a later session would make.

A tool's arguments are structured, and a credential sits beside the field that names it (`{"name": "Password",
"value": …}`, `{"key": "db_password", "value": …}`), which the command patterns cannot pair. So a call whose text
names a credential anywhere is recorded as `<redacted>`, whole, and recall never answers with it. That over-redacts a
call that only mentions one (a search for "agent token"); the record is lost, nothing leaks.

## Considered options

- **The arguments as the model wrote them.** Rejected: the same deploy with its keys in another order was two
  records in a real transcript, so its error never closed; a proxy's arguments arrive as an escaped JSON string.
- **Sorted keys without unwrapping a proxy.** Rejected: the inner string keeps the model's own order and spacing.
- **Mask only the suspicious values** (a value beside a credential-named field). Rejected: each new shape is a new
  leak until someone writes its rule, and the records persist and leave the host in Lessons. Observability tools
  default to leaving tool arguments out for the same reason.
- **No arguments at all.** Rejected: different calls of one tool would merge into one record, and a Lesson's fix
  would say only which tool.
- **MCP's `readOnlyHint` / `destructiveHint` to tell lookups and destroys from actions.** Not available: pi's
  transcripts do not carry a tool's annotations, and the spec calls them untrusted hints. A verb in the tool's name
  stands in for `destructiveHint` where a gotcha's fix is judged.

## Consequences

The record text is persisted in compaction entries and sent in Lessons, so changing the form later splits a record
across versions; this is why it is fixed here. Records written by 1.7.0 before a change would not match new calls.
