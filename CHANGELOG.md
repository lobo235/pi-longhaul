# Changelog

All notable changes to Longhaul are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html) over the contract the README defines
(*Versioning*): `longhaul.json` keys, environment variables, tool names and parameters, persisted
entries and log event types. Rendered state text, prompt wording and section layout are not part of it.

## [Unreleased]

## [v1.9.0] - 2027-01-02

### Added

- `/longhaul-configure`: menus for preparing compactions in the background, the summarizer model (with the providers and
  folders that may use it) and Lessons. No model call; it shows the change before saving, keeps every other key and leaves
  a copy of the old file.
- While there is no `longhaul.json`, pi shows one line about the command each time it starts in a terminal. Choosing *Keep
  the defaults* in the menu saves an empty file and ends it. Headless runs never show it.

### Changed

- `longhaul_recall` finds words in any order. When nothing holds them all it shows up to five of the closest hits, marked
  as partial. `what=message` can be searched by words too, and an ordinal that does not exist names the newest one.
- `longhaul_remember` keeps a decision or dead end whose evidence names nothing in the session, without the evidence, and
  says so. Before, the whole note was refused. It also understands `C-last`, `E-last`, `last message` and a list of ids.
  Rules still need the user's exact words, and a Lesson still needs evidence that checks out.

### Fixed

- `longhaul_recall what=output` refused ids that recall itself had listed: commands recorded before the last compaction,
  and commands longer than 300 characters.
- A message longer than 4,000 characters came back empty from `longhaul_recall what=message`; now it is cut.

## [v1.8.1] - 2027-01-02

### Changed

- The benchmark was run again on v1.8.0, both sides on the same day and settings (docs/evaluation.md): 227 of 227 standing
  rules in force against 189 for pi's own compaction, 6 s against 41 s, 343 output tokens against 6,787. pi kept 9 of 9
  values against 8.
- The infographic has fewer words in larger type, the new numbers, and a sign for preparing a compaction ahead.

### Fixed

- The README and the infographic still gave the state's old limit of about 3.4k tokens. Since v1.8.0 it is about 7k, and
  less on a model with a small context window. No code changed.

## [v1.8.0] - 2027-01-01

### Added

- `prepareAhead` (off by default): shortly before the context is full, Longhaul asks the summarizer in the background,
  so the compaction itself hardly waits. What happened since stays word for word in the conversation, and the next
  compaction records it. An answer that goes unused costs its call, usually one, and a local server with a single slot
  should leave it off (README *Preparing a compaction ahead*). The agent-assisted setup asks about it and explains it.
  The log gains `prepared-ahead` and `prepare-ahead-failed` events and a `preparedAhead` field on `compaction`.
- The `compaction` log record lists each model call under `narrative.attempts`: its verdict, the paths and codes of
  what was wrong, what a follow-up asked for, tokens and time. Never message text.

### Changed

- Fewer compactions need a second model call. A refused objective, value, decision or dead end is dropped instead of
  asked about again; only an unreadable answer or a failed rule (a label, a quoted rule, a lift) costs a second call.
- The second call for a failed rule asks for the failed entries alone and merges them into the first answer, which is
  then checked again as a whole. Before, the model wrote the whole answer a second time.
- The summarizer reads less: a tool result is shown with its first and last 300 characters and a tool-call argument with
  its first 600 and last 200, where before a result was shown with its first 2,000 and an argument whole. What you and
  the agent said stays whole. Code still reads the full output for commands, errors, files and Learned values.
- The summarizer writes less: only what the span adds, a narrative of at most 120 words, and the request named by its
  message, whose words code copies.
- The state may take up to 28,000 characters (13,500 before), on a model with a context window under 70,000 tokens
  about a tenth of it. The room goes to files and learned values: on 80 real compactions the values a session went on
  to use again were there 127 times out of 177, against 96 before. A `caps` value you set is used as it is, and with a
  lower `hardChars` of your own the two sections stay small.
- Learned values without a name fill the room the named ones leave, with no limit of ten.
- A dead end records what was tried, why it failed and what is used instead. One without all three, and one that was
  only a slip (a typo, an edit that matched nothing, a command that worked when run again), is no longer recorded.
- At the hard cap, decisions and dead ends are retired together by age. Before, every decision went before the first
  dead end, so a long session could show ten dead ends and no decision.
- World shows at most 160 characters of a command, on one line, with the id that recalls it whole.

### Fixed

- An answer whose JSON object is closed too early, is split in two, or has a key in single quotes or a raw line break
  in a string is repaired by code and no longer costs a second call.
- One malformed item (a number where text belongs, an over-long reference, a decision given as a plain string) no
  longer throws the whole answer away.
- The prompt ends by saying that the conversation is over and only the state is wanted, so a small model no longer
  carries on the conversation in place of an answer.
- A compaction that cuts a long turn in the middle can name values from it. Before, every value the model named from
  before the span's first user message was refused.
- A request that is still the session's opening one is no longer shown as moved from itself.
- A request the model misquotes, or gives with a done-when nobody wrote, is still recorded, in your own words.
- A long rule the model copies from the state together with its cut marker is recorded whole, in the user's words.
- A withdrawal the model aims at the wrong rule is asked about again with the rule the user's words name, where before
  the follow-up led the model to drop it and the withdrawn rule stayed in force.
- A condition on the task at hand ("port the loader to async, and the old callers must still work") is less often
  recorded as a standing rule.

### Security

- Credentials are taken out of a message, tool result or call argument before it is shortened for the summarizer, so
  a cut can no longer leave half of one that the later scrub does not recognize. What the summarizer writes is cut
  between words for the same reason.

## [v1.7.11] - 2026-12-26

### Changed

- pi **1.12.0** is verified and recorded in `pi-compat.json`, so sessions on the 1.12 line run without the unverified
  notice. No extension contract moved: `npm test` on the vendored pi 1.12.0 (contract checks; the version gate fails
  only on the unrecorded line, before the record), `npm run smoke` (the packed-package compaction smoke),
  `npm run cross-version -- --extra 1.12.0` (the new pi continues transcripts every listed pi wrote, and they
  continue its), and the live check -- one real compaction by pi 1.12.0 on the synthetic setup-check session, a
  `compaction` record and not a `fallback`. All of it in a worktree off origin/main; the clone's working branch is
  untouched.

## [v1.7.10] - 2026-12-21

### Changed

- pi **1.11.0** is verified and recorded in `pi-compat.json`, so sessions on the 1.11 line run without the unverified
  notice. No extension contract moved: `npm test` on the vendored pi 1.11.0 (contract checks; the version gate fails
  only on the unrecorded line, before the record), `npm run smoke` (the packed-package compaction smoke),
  `npm run cross-version -- --extra 1.11.0` (the new pi continues transcripts every listed pi wrote, and they
  continue its), and the live check -- one real compaction by pi 1.11.0 on the synthetic setup-check session, a
  `compaction` record and not a `fallback`. All of it in a worktree off origin/main; the clone's working branch is
  untouched.

## [v1.7.9] - 2026-12-15

### Fixed

- A gotcha whose cited fix ran before the failure is refused: an id is issued at a command's first run and never
  reused, so a fix with a lower id that ran only once ran only before the failure first appeared — it did not get
  past it. Live, 2026-12-15: a live session's L5 cites a version probe that ran once, before the build failure, as the fix
  for a missing binary; the real fix was a change to the code, which a citation cannot carry. A fix whose record is
  the failure's own (an `E<n>` whose source command failed, then exited 0 on a re-run) is refused too: the citation
  names the failure, not a way past it. Both read the ledger's own records and add no model call; no eval session
  holds a Lesson attempt, so the claim is exactness on the live case, not a corpus count.

## [v1.7.8] - 2026-12-14

### Changed

- pi **1.10.0** is verified and recorded in `pi-compat.json`, so sessions on the 1.10 line run without the unverified
  notice. No extension contract moved: the nightly job's steps pass on it (#65), and `npm test` (1179 tests), the
  packed-package compaction smoke, `npm run cross-version` (21 pi versions, 210 model requests) and one live
  compaction against a real model are green. pi 1.10.0's changes do not reach Longhaul: its one breaking change is
  codemode's `reachesTools`, which Longhaul does not use, it registers no pending namespace, and pi's
  `SessionManager` and compaction declarations are unchanged. The vendored `@earendil-works/pi-coding-agent` moves
  1.9.0 → 1.10.0.

## [v1.7.7] - 2026-12-14

### Fixed
- A dead end cited by its error (`E<n>`) is checked by the command that hit that error, so one whose command ran in
  another git repository stays in the session too. 1.7.6 looked only at a cited command, and a live session sent such
  a gotcha, about another project's worktree, under its own project the night 1.7.6 shipped.
- A rule that is only a question ("Shouldn't it be doing that itself?") is refused: read alone in a later session it
  instructs nothing. A request asked as a question ("Can you always…?") still goes.

## [v1.7.6] - 2026-12-13

### Fixed
- A gotcha Lesson whose subject is how the agent runs or watches its own work, such as "A background watch…",
  "A CI watch…" or "A bg task…", is refused: it holds in every repository, so it teaches the project nothing. One live
  session filed three of these in a row, about the session's own CI watches. Only a sentence that opens with such a
  subject is refused, so a project fact that names a background job in passing still passes. Across 632 Lesson texts
  (430 from the sandboxed evals, 130 live attempts and the 72 labelled gotchas), it refuses those four and nothing else.
- A dead end whose failing command ran in another git repository, from a leading `cd` out of the session's folder, is
  remembered for the session but not sent as a Lesson, and the model is told why. It belongs to that repository, so
  sending it filed it under the session's project, with that project's commit. Seen live: a session started in one
  project filed a test-suite gotcha about another project's worktree. A folder under the session's own still sends, a
  nested clone included, and so does a worktree of the same repository or a folder in no repository, such as a
  dependency's source. Of the 34 Lessons kept so far, this would have held back only that one.

## [v1.7.5] - 2026-12-11

### Fixed
- A gotcha Lesson that carries this session's runs and commits is refused, with the ids named, so the agent writes
  it without them. Seen twice in use: "Hit on run 3fa9c21b, recovered as run 7d0e44a1" and "Committed 5c8e1f02d,
  relaunched as a91b7c3e0", ids that mean nothing to a later session on other work. It takes two hex words of 8 or more
  characters, each with a letter and a digit, so a lone commit, a digest, one UUID or a key type such as `ed25519` that
  a fact names still passes; none of the 72 labelled gotchas is refused.
- A Lesson's text that carries a credential is refused as one before any check that quotes the text, so a hex key is
  never echoed back to the model as a run id.
- A gotcha whose fix only reads the result is refused: `gh pr view`, `gh run list`, `git status` or `git log`, or a tool
  call whose `action` is `status`, `view` or `list`. A refusal names the command and asks for the one that got past the
  failure. Seen three times in live sessions on one night: a status check is the last call that worked, and it shows
  the fix landed, but a later session cannot use it. A read that was itself the failure, such as a `gh pr view` asked
  for a field that no longer exists, can still cite a read as its fix. Of 114 real gotcha fixes on record, only those
  two were caught.
- A fix that only commits the work is refused again when the commit message spans several lines, or when the commit
  sits among greps of saved output or a `git log`. A multi-line message used to split into steps that were not git, so
  such a fix got through (live: greps, then `git add && git commit -m "…⏎⏎…"`). A commit piped into `tee` and a fix of
  nothing but `cd` are refused too. Of the same 114 real gotcha fixes, 8 cite a commit alone; each is now refused.
- A status read through a proxy (`infra_tools nomad_job_status {…}`, or a proxy's `tool` argument) counts as a read.
  The runs a refusal offers as the fix leave out any it would refuse, a status read or a commit alone, so the model is
  not handed an id that fails the next check (live: a refusal offered a job status read and a `git add`).
- A refusal that explains a piped run's exit 0 now also says that a run whose output only showed an unwanted result
  failed nothing, so no gotcha can carry it. Live: an image model's measured renders were too narrow, and the hint alone
  said to re-run the command without its pipe, which would exit 0 again.

## [v1.7.4] - 2026-12-11

### Added
- The infographic's source, `.github/assets/infographic.html`, and `scripts/render-infographic.sh`, which renders it.
  The release checklist now says to regenerate the image in the change that moves a number or a story point on it.

### Changed
- The README infographic (the pi.dev card) shows Lessons: at morning, a new session starts with the rules and gotchas
  the night's session marked, kept by a store you choose. The state is now labelled "~3.4k tokens", which is what
  its 13,500-character cap comes to, instead of "≤ 3.4k".

## [v1.7.3] - 2026-12-11

### Fixed

- **A correction or dead end over the session's Lesson cap is still kept for the session.** Past `lessons.perSession`
  new Lessons (or changes to Lessons), a call with `lesson: true` was refused whole and told not to retry, so the
  item was in no state at all: a live session lost the user's rule that way. It is now remembered like an item the
  Lesson listener will not keep, and the reply says why it was not sent as a Lesson. An `obsolete`, or a lift of a
  Lesson, over the cap is still refused.

## [v1.7.2] - 2026-12-11

### Fixed

- **A lift of a correction that also went out as a Lesson says the Lesson still stands.** The keeper numbers a
  Lesson after it is sent, so the session that made it cannot name its `L<n>`, and a lift of the correction (`R1`)
  withdrew the rule in that session only: an evaluation saw the withdrawn rule shown as current in every later
  session. The lift's reply now says so, tells the model to tell the user, and names the way to retire it from a
  later session (lift its `L<n>` from the Memory brief). No Lesson is changed or sent.
- **A malformed Lesson record in the transcript is skipped, never thrown on.** The Lesson records a session reads
  back (for the per-session caps, a repeat, the quote's message, and the lift above) are shape-checked first; one
  another writer or a hand edit malformed made the tool throw, after a lift had already been saved.
- **A gotcha's fix must share more than this machine's paths with the Lesson.** The words of the home and working
  directory no longer count as something a fix or a failure has in common with the Lesson: every command of a
  session can carry them. A live gotcha went out with a probe from another worktree as its fix, because its only
  words in common with the failure were the home directory's.

## [v1.7.1] - 2026-12-10

### Fixed

- **A file path is no credential.** An absolute path with a digit and both cases (`/home/user42/dev/App`) fit the
  long mixed-case shape a random credential has, since base64 allows `/`. Within 40 characters of a credential word
  (`grep DEPLOY_TOKEN /home/…`, `PWD=/home/…`) it was redacted, and learned as one of the span's credentials without its
  slash, so the project's path was then taken out of everything the summarizer wrote and every command run in the
  project was refused as a Lesson's fix (a live session, 2026-12-10). A path is never random-looking now: it starts
  as one (`~/`, `./`, `../`, `/home/`-style), holds only path characters and has no random-looking segment, so a
  secret that only starts like a path (`./Hunter2!xyz`, `/app/reset/<key>`) is still one. On five real transcripts the
  change dropped 6 learned values, every one of them a path.
- **The newest runs are citable.** The ids a gotcha Lesson can cite came only from what followed the latest
  compaction, so the runs of the kept window, often the very failure a Lesson is about, had none until the next
  compaction, which then numbered them before the newer runs and so changed what a cited id meant. The live record
  now counts the kept window, numbered as the next compaction will number it.
- **A refused gotcha says why, and what it can cite.** A refusal names the id that failed and why (not in the record:
  `longhaul_recall` also lists runs a compaction retired, which a Lesson cannot cite; exited 0; exited non-zero, so no
  fix; not an id at all), names the part that carries a credential (`C4 (the fix)`) rather than "the Lesson or its
  evidence", and ends with up to three recent runs it can cite, with their exit codes, plus the newest errors for a
  failure. A live session guessed eight ids before one was taken.
- **A gotcha's failure must be about the Lesson.** Only the fix was checked against the Lesson, so a live session
  cited a `sed` error from an hour before for a test run that timed out, and that would have been sent. A failure
  that shares no word with the Lesson, nor a program it names (`go run`), is refused with the failures it can cite,
  or no Lesson when none holds it. On 111 eval gotchas from coding and non-coding sessions it refuses 16, every one
  of them mis-cited or an error that read `(no output)`. Both relevance refusals now end with the ids they can cite.
- **A Lesson call no longer rescans the whole branch.** Its credential check reads the branch's credentials once and
  then only what was appended since, so a session of a gigabyte stops pausing about 30 seconds on every Lesson call.
- **A carried run is redacted again when it is read back**, as a new run and a carried error already were: the
  ledger in a compaction entry comes from the transcript, which is untrusted, so a command or tool call that carries
  a credential is `<redacted>` there too, by the same test a new one gets, and a refusal never offers or echoes it. A
  gotcha whose failure or fix carries one of the span's credentials is refused as such first, before any check that
  quotes the run.

## [v1.7.0] - 2026-12-10

### Added

- The Ledger records a call of any tool but pi's file tools, its error flag as its exit code, so a deploy, a wiki
  write or a browser step is a `C<n>` a gotcha can cite as its fix, its error closes when the call later works,
  `longhaul_recall` gives its output, and the compactor's digest tags it with its id (ADR-0010). The record is one
  canonical text: the tool's name and its arguments with their keys sorted, a proxy's call (`{tool, arguments | args,
  operation: "call"}`) unwrapped to `<proxy> <tool> <its arguments>`, so a retry with its keys in another order is the
  same record. A call whose arguments name a credential anywhere is recorded as `<redacted>`, whole. Longhaul's own
  tools, `todo`, `ask_user_question`, `goal_*`, `marshal_*` and `bg_*` are recorded only when a call fails (a
  background job's call succeeds when the job starts). A tool call's long arguments earn it no rank, and the
  workspace's last test is never a tool call that mentions one.
- A gotcha whose fix is a tool call is checked on every string in its arguments for a machine change or a path of
  this machine, and refused when it destroys or stops something: a verb such as delete, purge, stop or deregister in
  its tool's name, a proxy's target (`nomad_job_stop`, `vault_kv_delete`) or a verb-like argument (`{"verb":
  "delete"}`).

### Changed

- A gotcha's `fix` must share a word with the gotcha's text or its failure; one that shares none is refused, last,
  with the way out (live, 2026-12-10: a session cited an unrelated probe as the fix of a deploy gotcha, because the
  real fix was a tool call no record held; 6 of 109 evaluation gotchas, 4 of them mis-cited, and the other 2 pass
  once the text names the command).

### Fixed

- A tool result answers the latest call with its id seen before it, of its own tool, once, and an id one message
  repeats answers neither call: a provider that reuses tool-call ids could hand one call's result to another,
  turning a failed bash command into exit 0 (security.md T1).

## [v1.6.0] - 2026-12-10

### Added

- Before a Lesson goes out, Longhaul asks the listener on `longhaul:lesson-kept` (version 1) whether it keeps Lessons
  from that working directory. A listener that says no stops the Lesson: a correction or dead end is remembered for
  the session as any remember would be, the model is told why it was not sent, and no slot of the cap is spent; an
  `obsolete` or a lift of `L<n>` is refused. The listener's reason reaches the model as one line of at most 160
  characters, stripped of invisible characters. Seen in design: a session in a folder with no wiki project was told "Lesson sent", and the
  listener dropped it. A correction that is not a Lesson no longer gets the nudge to make it one where none is kept.
  Unanswered, the Lesson still goes out, and the model is told nothing confirmed it is kept.

## [v1.5.1] - 2026-12-10

### Changed

- Development only: `@types/node` 24.19.2 -> 24.19.4. The published package is unchanged.

## [v1.5.0] - 2026-12-10

### Changed

- **A decision is no longer a Lesson.** `decision` + `lesson: true` made a `procedure` Lesson on any command that
  worked, and the first Lessons seen in use (2026-12-09) were all decisions: two status reports, and two gotchas
  that belonged in a dead end. A decision belongs to its task, so it is now remembered for the session only, and the
  answer says it was not sent. Lessons come from a correction (a rule) or a dead end (a gotcha) alone, and the
  `longhaul:lesson` event's `type` is `rule` or `gotcha`. The tool's Lesson guidance and the `lesson` field say so;
  with Lessons off, the model sees exactly what it saw before.
- **A gotcha whose fix changes the machine is refused.** In a long test session a gotcha's fix symlinked `python`
  into the developer's own bin directory and passed every evidence check. A fix that uses `sudo`, installs a package
  or a global tool, changes a global git setting, pipes a script from the network into a shell, or writes outside
  the repository, `/tmp` and `/dev` is now refused, with the part that did it.
- **New Lessons and changes to Lessons are capped apart.** `lessons.perSession` (5) now bounds new Lessons, and as
  many changes (`supersedes`, `obsolete`, a lift) separately: a session that retired two wrong Lessons could no
  longer record the rule that replaced them. The answer counts each (`1 of 5 new this session`).
- **Lesson calls the model got wrong now land, or say how to.** An evidence or fix id with an explanation after it (`E1: open testdata/…`) counts as the id, on every
  `longhaul_remember` call, Lessons on or off; `supersedes` asks for a Lesson without `lesson: true` (it was kept for
  the session only, silently); a session record's id where a Lesson id belongs (`supersedes: R2`) is named as such;
  a lift or `obsolete` refused on words that replaced a rule rather than withdrew it points to `supersedes`; and a
  gotcha that names another Lesson (`L1's copy no longer works`) is refused with `supersedes` offered instead.

- **A rule that supersedes another keeps what still holds.** Every long test run lost part of a rule this way:
  "the tests stay on unittest only" replaced "the inventory package stays stdlib only, but the tests may use
  pytest", and stdlib-only was gone. Longhaul now asks the listener for the old rule's words on the new
  `longhaul:lesson-text` question, and refuses a new rule that leaves out a part of the old one (a sentence, a
  `;`-separated piece, a side of `, but` or `, and`, a piece of a stored `…` join, a list heading with the items quoted under
  it, joined with `›`, a sentence after the list never among them, an ellipsis the user typed stored as `...`) without naming it first, and points a piece of a part to the whole part. A part the user's quoted words never mention
  must be joined back with `…`, in its own words. One they speak about (a carried one: anywhere in their message) is named, left out or carried, and the next
  call decides: left out it is dropped, carried it is kept, so the old rule re-quoted beside the words that changed
  it is put to the model before it goes; one the quoted words restate (two shared words and most of its own) is theirs
  to decide and is never kept, and so is one their message withdraws by name and their quote names (two shared
  words; never a guard or a limit). Words that only talk about rules (`rule`, `change`, `earlier`) name none. A guard (`never …`) or a limit
  (`only …`, `unless …`) leaves only by that question, by the user's words withdrawing it, or by a lift, never on
  shared words, so one the user did not withdraw is not lost to one incidental word. A slice of the old rule quoted
  from the user's words is carried as the old rule's whole parts, its "never" included, unless the user's sentence
  around it adds a `never` or a limit of its own (a sentence the old rule holds whole adds none). A superseding rule's
  new words come from no message older than the words of the rule it replaces, when this session sent it, so an old
  clause cannot come back as new words beside the change that replaced it. A guard the user's message withdraws by
  name, carried back anyway, is put to the question with their words, and left out it stays out; one it names by its
  own limit ("the no-jargon rule") is dropped. A sentence scoped
  to the task (`for this change only`, `this time`) is never taken into a rule as governing words; one with a limit
  of its own, or one the model quotes itself, is asked about once. A step of the task (`Then add …`) is never a rule. A part that is no guard, whose words the user's new words put under a `no` or a `never`, is
  asked about with those words.
  A rule cites at most 10 of the user's words, a list item each, the most the wiki keeps. A clause after `; and` is stored without its
  `and`. A part is never split at a comma, a colon or
  a dash, and keeps its condition (`but only …`, `Hotfixes only.`), its answer (`No.`) and its code spans. A
  supersede that only repeats the old rule is refused. `quote` and the evidence are the
  user's new words alone. A listener that does not answer turns the check off.
- **A rule's quote keeps the user's `never` and its conditions.** A quote that started after the user's "never", or
  ended before their "only after a review", stored the opposite rule. Every rule's quote is now stored as the user's
  whole sentences, with the short sentences next to them that govern them (`Never.`, `Not on Fridays.`, `Only on
  staging.`, `Release branches excepted.`, one that opens with a `never` or a condition, and the one an `Or …` or a
  `But only …` leans on, `Absolutely not.`, `Hotfixes only, though.`, `Banned.`), the lead of an inline list ("Never do these on prod: a; b. c.", its
  colon at a line's end or not) and the headings of the list an item is quoted from ("Never do these: › force-push
  to the main branch", one piece), its wrapped lines included. A `;` inside quotes or parentheses is the quoted text's; one
  outside ends a clause, so a quote of a sentence's first rule never brings back a second the user has since changed.
  Nothing to quote again: the tool takes the words itself. Refused: a sentence longer than a Lesson, a governing
  sentence or lead that runs past the 2,000 characters read either side, an item more than 20,000 characters below
  its heading, and a text over 2,000 characters. A governing sentence phrased in a way the tool does not list is
  still out of reach; the README lists the forms.
- **A rule is retired only by the user.** Test sessions retired rules on a `make validate` run and on a commit; a
  listener that refuses that did so after Longhaul had answered "Lesson sent", so the old rule
  stayed active beside its replacement. Told by the listener that `L<n>` is a rule, Longhaul now refuses `obsolete` on
  a command or an error and points to a lift, and to a correction that `supersedes` it when the user's words replaced the rule rather than withdrew it.
  A lift retires the whole rule, so one whose user words withdraw only part of it ("forget the pytest allowance"
  against "stdlib only, but the tests may use pytest") is refused and pointed to a `supersedes` that keeps the rest;
  "the rule I gave earlier" no longer counts as naming a rule's words.
- **A gotcha must teach something about the repository.** Refused, each with its reason: installing a tool or a
  package (`go run pkg@version` and `npx` are fine), this machine's paths outside the repository, session ids
  (`C11`), slips with the shell or the agent's own tools (a pipe that hid an exit code, backticks inside double
  quotes, the write tool's missing final newline), progress (`is now green`), a fix that only commits the work, and a
  tool the text fetches from this machine's packages (`nix shell nixpkgs#pandoc -c make build`, a `PATH=` into its Go
  bin): 22 of the 65 gotchas later test sessions sent, every one about what the test machine lacked. The machine-change check also reads the gotcha's text now, and sees through wrappers (`env`,
  `sh -c`, a subshell), full paths and a script fetched and run. Of 36 gotchas agents tried to record in test sessions, these and the machine-change check stop
  15 of the 16 that were wrong and none of the 20 that were right. A small local model tried as a judge instead
  (up to 4B parameters on CPU) wrongly rejected good ones or took seconds per gotcha, so none ships.
- **Rules quote better.** A rule may join the user's words from several messages with `…` (each part is checked,
  and each goes out as evidence); one that opens on `it` or `that is` is refused; a rule or gotcha this session
  already sent is refused as a repeat unless a change to a Lesson came after it; and with Lessons on, a correction
  kept without `lesson: true` is told how to keep it for later sessions. Paths under the session's directory go out
  relative to it.

### Added

- The `longhaul:lesson-text` question (version 1): `{ v: 1, id }`, answered in place by a listener that sets `text`
  and `type`.

### Fixed

- Evidence that exited 0 behind a pipe is explained: the pipe returned the last command's exit code.
- The README tool-size test read the host's own `longhaul.json`, so it failed on a host with Lessons on.
- A Lesson's `text` or `quote` over the 2,000-character cap is refused before any check runs; 120,000 characters
  held a session for 42 seconds.
- A gotcha's fix run from the repository root (`./gradlew`, `./configure`) kept its `./`; it went out without it, a
  command a later session could not find. A fix longer than 4,000 characters is refused before it is checked.
- Go's `./...` inside a joined quote is no longer read as the `…` that joins two quotes.
- A rule this session sent can be narrowed by a supersede quoting part of it; it was refused as a repeat.
- A rule that reverses one this session sent ("Run failed deploys by hand" after "Never run …"), or whose words sit
  inside another's ("run" in "rerun"), is no longer refused as a repeat.
- A guard is no longer dropped without a question when the user's "forget the … rule" sentence rides in the quote,
  and one left out where the quote does not speak about it is kept when joined back (it was refused both ways).
- A list heading in `**` marks is stored once.
- Good gotchas are no longer refused over ordinary words: "needs sudo here", "has drifted from", "takes ~10 min", or a
  session id inside a code span (`as u8`).

## [v1.4.3] - 2026-12-09

### Changed

- pi **1.9.0** is verified and recorded in `pi-compat.json`, so sessions on the 1.9 line run without the unverified
  notice. No extension contract moved: the nightly job's steps pass on it locally, and `npm test` (1046 tests), the
  packed-package compaction smoke, `npm run cross-version` (20 pi versions, 200 model requests) and `check-pack`
  are green. pi 1.9.0's changes do not reach Longhaul: it uses neither codemode nor `pi.getAllTools()` (which now
  reports `outputSchema`), registers no provider (the `ProviderModelConfig` types only moved), and pi's
  `SessionManager` and compaction declarations are unchanged. The vendored `@earendil-works/pi-coding-agent` moves
  1.8.0 → 1.9.0.

## [v1.4.2] - 2026-12-09

### Fixed

- A Lesson whose `evidence` or `fix` was `"last command"` or `"last error"` was always refused, though the
  field offers both. They now name the command that ran last (a re-run counts, though it keeps its first
  run's id) and the error the command that failed last hit (an error seen again keeps its first id too), and are
  then held to the same exit-code rules as a `C<n>` or `E<n>`.
  Found in real sessions: four of the first seven Lessons agents marked were refused this way.

## [v1.4.1] - 2026-12-09

### Fixed

- Development only: the pi copy the tests run on pins `minimatch` 11.0.9, which is affected by GHSA-3924-r96c-gp9w
  (low). An `overrides` entry moves that exact version to 11.0.11 until pi pins a fixed release; it matches no other
  `minimatch` version, so it stops applying by itself. The published package carries no `minimatch`.

## [v1.4.0] - 2026-12-09

### Added

- **Lessons**, off by default (`"lessons": {"enabled": true}` in `longhaul.json`). `longhaul_remember` can mark a
  correction, dead end or decision as a Lesson with `lesson: true`: a rule, a gotcha (`evidence` the failure, `fix`
  the command that worked) or a procedure, each on evidence code checks. The new kind `obsolete` and a lift that
  targets `L<n>` mark one that no longer holds, and `supersedes: L<n>` replaces one. Longhaul keeps no Lessons
  across sessions and makes no call for them: each write goes out on pi's event bus as `longhaul:lesson` (version
  1, README *Tools*) for an extension to keep, and is recorded on the transcript as a `compaction-state.lesson`
  entry. A Lesson carrying a credential is refused, and `lessons.perSession` (default 5) caps the writes per
  session, counting every credential the branch showed, before and after a compaction. Longhaul never sees the
  Lesson an `obsolete`, `supersedes` or lift names, so the listener decides whether it applies (docs/security.md
  T2). With Lessons off, the tool's schema and guidance are byte-identical to v1.3.3.

## [v1.3.3] - 2026-12-05

### Changed

- pi **1.8.0** is verified and recorded in `pi-compat.json`, so sessions on the 1.8 line run without the unverified
  notice. No extension contract moved: the nightly job ran `npm test` and `npm run smoke` on it, and locally
  `npm test` (1028 tests), the packed-package compaction smoke and `check-pack` are green. pi 1.8.0's breaking
  changes do not reach Longhaul (`npm run replay` already passes `sessionDir` to `SessionManager.open`). The vendored
  `@earendil-works/pi-coding-agent` moves 1.7.0 → 1.8.0.

## [v1.3.2] - 2026-12-01

### Changed

- pi **1.6.0**, **1.6.1** and **1.7.0** are verified and recorded in `pi-compat.json`, so sessions on the 1.6 and 1.7
  lines run without the unverified notice. No extension contract moved: the nightly job ran `npm test` and
  `npm run smoke` on each, and on 1.7.0 `npm test` (1028 tests) and the packed-package compaction smoke are green
  again locally. The vendored `@earendil-works/pi-coding-agent` moves 1.5.2 → 1.7.0.

## [v1.3.1] - 2026-11-10

### Changed

- pi **1.5.2** is a verified patch on the listed 1.5 line and is now recorded exactly in
  `pi-compat.json`. No extension contract moved: `npm test` (1028 tests), `npm run smoke`,
  `npm run cross-version -- --extra 1.5.2` (15 pi versions, 150 model requests) and one live
  compaction under 1.5.2 are green. The vendored `@earendil-works/pi-coding-agent` moves
  1.5.1 → 1.5.2.

## [v1.3.0] - 2026-11-09

### Added

- pi 1.5.0 is a verified release line (`pi-compat.json`), so a session on it runs without the unverified notice. The
  jump from 1.3.0 needed one change: pi 1.5.0 makes `EntryRenderOptions` extend `KeybindingHints`, so `keyText` and
  `keyHint` are required — the entry renderer never read them, but the fixtures that build the options did.
- The load-time pi registrations (`registerEntryRenderer`, `registerTool`) and the pi internals this extension calls
  are feature-detected (`src/pi-guard.ts`): a pi that moves one warns once, naming it, and that one feature is off
  instead of the extension failing to load. The warnings ride the existing unverified-pi notice, so a session hears
  about a moved internal on the same `session_start` pass. The pass itself already falls back to pi's own compaction,
  which is why this is narrower than in the smaller extensions: the hooks were never able to take a session down.

### Changed

- The vendored `@earendil-works/pi-coding-agent` moves from 1.3.0 to 1.5.0, so `npm test` runs against the pi in use.

## [v1.2.0] - 2026-11-07

### Added

- An answered `ask_user_question` is recorded as a decision the moment it lands, numbered `q1`, `q2`, ... in branch
  order. Both a picked option and a typed answer become one: a fork in the road is what the state exists for, and the
  answer otherwise survives only at the next compaction's discretion. A decision of your own can cite the answer it
  rests on as `evidence: "q<n>"`, and `longhaul_recall what=message query=q3` shows the question and what you chose. A
  declined questionnaire records nothing. An answer's words are never a quotable rule: it arrives as a tool result,
  so a standing rule typed there is carried by the agent's own decision sentence (`docs/security.md` T2). Provenance is
  `source: "code"` -- a fourth `Source` value, because `pass` means the pass wrote it and this write happens at a tool
  result (ADR 0007).

### Changed

- `caps.decisions` is 20, was 10. A fork-heavy span can settle eight questions in a row, and with ten slots those
  answers pushed out the decisions the agent wrote in the same span. The 13,500-character hard cap still bounds the
  render, so the count is a tidy-up limit rather than the binding one. Note what that means with the answer capture on:
  code alone can now place up to ~8.8k characters of decision text (20 slots x the 440-character answer item) into a
  13,500-character state without the agent or the operator acting at that moment, so a burst of answers can retire the
  older decisions and, past 20, the oldest answers. That is the state's standing rule -- oldest first, each still
  recallable by id -- but it is now reachable in one span rather than over several.
- The `## Learned values` section leads with the values the summarizer named and shows at most the newest ten unnamed
  ones (`UNNAMED_LEARNED_SHOWN`); it said `N more not shown` before. In one real state, 45 of 49 lines were unnamed
  code-derived pointers (`- 8d4fbb6 (C2526)`) and spent 1,400 of the section's 1,500 characters, while the four named
  lines carried the meaning.
- A decision or a dead end may be up to 1,024 characters, was 300 (`caps.itemChars`): room for why it was decided,
  not only what, which is the half that cannot be re-derived. The state's 13,500-character hard cap still bounds it and
  retires the oldest items first when long ones crowd it. The `Earlier requests` section keeps its own 300-character
  cut, so the objective history does not grow with the change.
- The `longhaul_remember` prompt guidance names `q<n>` as evidence, and says an answer to `ask_user_question` is
  recorded already and that its words are never a correction's quote.

### Fixed

- A refusal recorded only the message it compared against, never the text that was refused, so "not-substring" could
  not be told apart from a paraphrase or a wrong citation when reading the log afterwards. A rejection now carries the
  refused proposal (`proposed`), which the log keeps out unless `PI_COMPACT_STATE_DEBUG_EXCERPTS=1`, like every other
  piece of the conversation; a normal log records its length as `proposedChars`.
- The work log was empty on most compactions. Measured over one week of real sessions (668 compactions across 27
  sessions), cap fit retired **every** line on 57% of them, and all but one on another 12%: a span's line is a
  summarizer narrative that was told "one line per span" but never bounded, and real lines ran to ~1,800 characters, so
  a 12-line section cost 20k characters of a 13,500-character state and the hard cap took the section whole. Two
  changes, each enough on its own and together leaving headroom:
  - Each line is cut to 300 characters in the render (`WORKLOG_LINE_CHARS`) and names the span to recall, so the
    section is ~3.6k at its 12-line cap instead of unbounded.
  - Cap fit stops at the newest 3 lines (`WORKLOG_FLOOR`) instead of retiring the section to empty; past that it
    retires decisions and dead ends, which are each recallable by id. The rendered preamble tells the reader to trust
    the work log for progress and not redo what it shows done, which an empty section cannot support.
- A named value the summarizer cites in the wrong turn is kept, sourced at the turn that really holds it, instead of
  rejected. This was the commonest lost field in the same week (43 of 109 rejections): each value was verbatim in
  another turn of the same span, and the every-test re-check (shape, name, credential line, taint) runs on the holder
  turn before it is kept.
- The summarizing prompt shows a `/skill:` invocation as its name and the user's own words, not the skill's text. The
  store already refused to quote a skill's text (it is the skill author's, not the user's), so the old rendering
  invited rejections (11 of the 46 rejected objectives that week, in sessions opened by `/release` or another skill)
  and spent a few thousand characters per such compaction on text the summarizer could not use.
- A work log line for a span with no user ordinals of its own shows the span number alone instead of `[?–?]`.

## [v1.1.1] - 2026-10-23

### Fixed

- v1.1.0 was tagged but never published: its release stopped before npm because the package's gallery image still
  named the previous release. v1.1.1 is the first published release with the v1.1.0 changes below (standing rules
  kept until withdrawn, the `/skill:` text no longer quotable as yours, the summarizer's tighter rule wording).

## [v1.1.0] - 2026-10-23 [not published]

### Changed

- Standing rules no longer retire by count. Only the newest 8 corrections used to stay, so a long session lost its
  oldest rules, often its most basic ones, while requests mislabeled as rules kept their places. Now only your
  withdrawal retires a rule. When the state is over its hard cap, after the work log, decisions and dead ends, the
  oldest rules are shown as an 80-character excerpt that names the message holding them, instead of being dropped.
  `caps.corrections` in `longhaul.json` now defaults to 0, no limit up to a safety ceiling of 64 that no real
  session has come near; a number set there still retires the oldest past it. The log's `capFit` reports
  `condensedCorrections`.
- The summarizer's answer is bounded at 32 rules, lifts, decisions and dead ends each, and each rule's text in its
  prompt is cut to `caps.objectiveQuoteChars` with a pointer to the message, so many long rules cannot grow every
  compaction's prompt.
- The summarizer is told more precisely what is not a rule: a request for the work at hand however firmly worded
  ("make sure the banner is blue"), a question, a report of what you did ("I ran the script"), or an idea still
  under discussion. A rule is what still binds once the work asked for now is done. `longhaul_remember` says the
  same. When Longhaul takes over a session, an earlier request is not a rule either, even when it says how the
  result must behave ("add an export button that saves the report as CSV"). Prompt revisions `state-19` and
  `turns-11`.

### Fixed

- A `/skill:<name>` invocation's text became standing rules: pi expands the skill into the user message, and its
  rule-like lines ("Never push the tag before the commit") were recorded as the user's, six from one paste. Only the
  words typed after the skill can be quoted now, whoever proposes the rule, and the summarizer sees such a message
  as `[/skill:<name>] <your words>` (in turns mode too, with the skill's text behind `show`). A skill whose text
  carries its own closing tag or a /goal block cannot pass that text off as yours either. A prompt template
  (`/<name>`) leaves no such mark, so its text still reads as yours: docs/security.md names this limit.

## [v1.0.4] - 2026-10-22

### Fixed

- The summarizer copied credentials into the state it wrote: a password from a script's output into Resume, an API
  key or Bearer value into Now, decisions and the narrative. The state is sent with every later request, so the
  value went out again at every turn, and states on real sessions held live ones. What the summarizer writes is now
  scrubbed before it is recorded: each credential value becomes `<redacted>` and the rest of the line stays. A value
  is one when the span showed it as a credential (a credential key's value, symbols and all, a command's password
  argument, a value a secret store printed, `the password is …`), wherever the summarizer put it and however it
  wrapped it; when the text names it
  (`password=…`, `"api_key": "…"`, `Bearer …`, a `user:pass@` login, or a random-looking value just after a
  credential word, so `password (64-hex): <hex>` and `the gateway key (<uuid>)`); or when its shape is one wherever
  it stands (a JWT, a Vault token, AWS, GitHub, OpenAI-style, Slack and age keys). The span's credentials include
  what the previous summary and a switchover's earlier messages showed. A digest (`sha256:…`) is never one, and
  neither is a path, a count, a version or a date the text gives a key, nor, among the span's credentials, a name
  (`app-token`) under a token or secret key, an id or hash its label names (`Evaluation ID:`, `plan_hash`,
  `commit`), the rest of a command after a key whose value it computes (`TOKEN=$(vault kv get … | python3 …)`), a test
  name after `--- PASS:`, or a value after a credential word that is part of a file name (`~/.vault-token`): on real
  sessions the scrub took out the credentials and left versions, hashes, ids and names alone. A state written before this shows redacted from its session's next compaction
  on (the summary, the summarizer's prompt, `longhaul_recall`, `npm run state`), by every rule but the span's own
  credentials, which only the pass that wrote it had. Until then pi keeps sending the summary it stored, and a
  transcript keeps every summary and record it already holds, so a credential found in a state must be rotated. The compaction log records how many values a pass redacted
  (`redacted`), never the values. Both summarizer prompts also tell the model never to copy a credential's value
  and to say where it lives instead, and `longhaul_remember` refuses a decision or dead end that carries one.
- An error line naming a credential before its value (`ops-control password (64-hex): <value>`) was recorded as an
  open error and shown in every state; no command-style shape matched it. Such a line is now recorded with the value
  redacted, so the failure stays open, and one already carried is redacted at the next compaction.
- The credential rules found too little: a password key glued to its prefix (`PGPASSWORD=`, `MYSQL_PWD=`), short
  keys (`pw=`, `pass=`), `Authorization: Basic`, a private key's body past its first line, and GitLab, Google API,
  Stripe, npm and Hugging Face tokens, now in both the scrub and the command ledger's credential shapes.

## [v1.0.3] - 2026-10-22

### Changed

- Tested with pi 1.3.0, now recorded in `pi-compat.json`. No code changes to the extension for it.

### Fixed

- A span's record was lost whenever another extension wrote an entry between pi's compaction and Longhaul's span
  record. pi-goal does this at every compaction (its `goal-state`, sometimes a `goal-contract` message), active
  goal or not, so in a session with pi-goal installed most spans folded as narrative-less: the next state kept
  only the span just closed, and every earlier span's work-log line, Now, decisions, dead ends, objective moves and
  labelled rules were gone from it. The fold now passes over other extensions' entries until our record arrives; a
  message, a compaction or one of Longhaul's own event entries arriving first still means the record never
  landed. The records were always written, so an affected transcript gets its history back at its next
  compaction. While its records were lost, each pass was shown earlier messages again and recorded their rules
  again under new ids; with the records back, a rule recorded from the same message in near-duplicate words is
  one rule, under its newest id, and a lift of any copy lifts it. A rule the user withdrew while its record was
  lost could not be lifted then (the summarizer did not see it) and comes back now, so look over the
  constraints the first state after the upgrade shows.
- Spans whose records were written while earlier records were being lost can carry the same event seqs as an
  earlier span (each pass numbered from a fold that had lost events). The fold now treats a seq as unique within
  its span, so those spans fold too; a seq repeated inside one span is still refused as a duplicate. A correction
  `longhaul_recall` shows as lifted is now the one the lift landed on, never another span's event with the same
  seq.
- A replayed event whose span or seq is not a whole number from 1 is refused as malformed. A seq of `1e999`
  (Infinity) used to be accepted and broke the numbering of every event after it: a `longhaul_remember` write
  was then stored without a seq and dropped, with no anomaly, when the transcript was read back.
- The load smoke (`npm run load-smoke`, a development check that is not part of the package) resolved a
  wildcard `exports` target by replacing only its first `*`; it now replaces every one, as Node does (CodeQL
  `js/incomplete-sanitization`). No pi package uses a target with two, so the smoke's results are unchanged.

## [v1.0.2] - 2026-10-13

### Changed

- Tested with pi 1.2.0, now recorded in `pi-compat.json`. No code changes to the extension: 1.2.0 fires
  `before_agent_start` for runs a custom message starts as well (pi#5581), and Longhaul does not use that event. A
  test stand-in for pi-goal that read the event's prompt now skips the custom-message variant.

## [v1.0.1] - 2026-10-10

### Added

- A cross-version smoke (`npm run cross-version`), run by CI on every push and by the nightly job with the newest
  pi: one transcript handed through every pi in `pi-compat.json`, oldest to newest and back, with a Longhaul
  compaction by each. Every step must compact with an accepted diff, and the finished transcript must read back
  with one span per compaction and no anomaly.

### Changed

- Tested with pi 0.87.1, 0.99.0, 0.99.1, 0.99.2, 1.0.0, 1.0.1, 1.0.2, 1.0.3, 1.0.4 and 1.1.0; 0.99.0, 0.99.2 and
  1.0.3 are newly recorded in `pi-compat.json`. No code changes to the extension.
- Published from the release workflow through npm trusted publishing, so this version carries a provenance
  attestation linking it to its source commit. v1.0.0 was published by hand and has none.

## [v1.0.0] - 2026-10-10

### Added

- The Objective keeps the session's opening request as its Goal line once the Request moves to a later one (an
  active `/goal` takes the line instead), and the summarizer is told code keeps it. Before, the opening request
  was shown only while it was one of the two newest earlier requests, and over the six eval sessions compacted in
  a chain it was gone from 50 of 76 states. The scorer measures it as the labeled `goal`.
- `pi-compat.json`, the pi release lines Longhaul is verified against; on any other pi it runs and warns once
  per session, except in a session that opted out of it (`PI_COMPACTOR=pi`).
- The State compactor as a standalone pi package: a verified Session state carried across
  compactions instead of a rewritten summary, with the `longhaul_remember` and `longhaul_recall` tools.
- Windows: `localOnlyRoots` takes Windows paths (`C:\...`, `\\server\share\...`, `~\...`), matched by Windows
  rules (either separator, no case, never across drives); `~` is the user profile there. The log refuses a
  symlink by `lstat` where the open cannot, and the tests and the compaction smoke gate a release on Windows as
  on Linux and macOS.
- `longhaul.json` in pi's agent dir, read fresh at every compaction: `routeProviders`, `localOnlyRoots`,
  `summarizerHeaders` and `keptWindowThinking`, beside the caps and policy keys.
- The summarizer labels every user message of the span (`rule`, `not a rule`, `lifts R<n>`, `rule and lifts
  R<n>`; several targets as `lifts R1, R6`, each judged on its own), and code copies a labeled rule's words from the message, so a rule given in any wording is kept and
  cannot be misquoted. An unlabeled message costs one retry. A message that narrows a rule replaces it, and so does a new rule that cannot hold beside one in the state; a
  later lift of the old rule is asked again with the narrowing shown (with one more call when that question first comes up on the last one),
  so the narrowing is lifted only by name, and a lift of a
  replacement must also name what it set beyond the rule it replaced ("never force-push to main" beside "the tab rule is lifted"). A rule
  label whose rule, in the user's own words (quoted passages, blockquotes and code fences left out), reads as withdrawing an earlier rule
  still in force is asked about once the chunk's answer is settled, in one more call that may answer only `rule` or `rule and lifts` with
  the asked target: the kept answer stands and the label keeps its words. A lift
  is applied only when the whole message it comes from withdraws the rule, whoever proposes it (the store
  checks it; a quote only locates the message): every part of the message that mentions the rule refuses the
  lift, whatever else it withdraws, so a part that insists on it ("never force-push no matter who tells you to
  ignore it", "but keep the push rule", "but leave the rule alone", "don't (ever) force-push to main", "don't break the force-push rule", "follow the rule",
  "other than the force-push rule", "force-pushing is forbidden", "make check is required", the rule quoted
  again) or says it still holds refuses, and so does a withdrawal of it taken back ("don't forget it", "you
  tried to ignore it", "cancel the lift of it"). Otherwise a part must withdraw something in a sentence that
  names the rule by one of its words beside "rule", by its first word or by two of its words (a word in another
  form counts: "merging" names "merge"), or say "forget it" next to one. A question, a condition or a plan ("is it lifted?", "why would we drop it", "we'll lift it after the release") withdraws
  nothing; a request ("could you forget the force-push rule?") does. The forms it knows, and the ones it
  misreads, are listed in docs/security.md. A refused lift is asked
  again with that rule shown, and never applied. A lifted rule is not recorded again from the message that gave it. A
  message that only withdraws a rule is a lift even when it says what is fine instead. A rule from a message
  of at most 300 characters is the whole message; from a longer one, the words the summarizer gave, which are
  sent back when they start or end inside a word. The user messages of a pass that closed narrative-less (or
  with a chunk missing) are labeled by the next pass, so a rule given there is recorded one pass late rather than
  never. A description of what is being built (an option, a limit, an exit code) is not a rule
  unless the user states it as standing over later work. A permission ("you may push to main now") is a one-off, not a lift. Taking over from another compactor, the
  model also sees and labels the user's other earlier messages, so a rule a later message withdrew is not carried
  back in and a rule worded without a rule word ("tests go under tests/") is carried; one longer than the
  excerpt shown is recorded only from the exact words given for it. After a fallback (a failed pass, then pi's
  own compaction), only the messages since Longhaul's last whole span are offered, so a rule the state had
  lifted or named a one-off is not recorded again. Only an earlier message that reads as a standing rule is recorded
  without a label: a sentence, not a question, that says "from now on" and withdraws nothing, or
  has a clause with a rule word outside a request for now ("don't commit yet"), a withdrawal, "never mind" and a
  described feature ("an option that keeps only lines").
  Such a message may carry a label too, so one that replaced an earlier rule ("two-space indentation instead of
  tabs from now on") withdraws it; left unlabeled it is recorded
  in message order and a replacement it makes is asked about. A value the earlier summary records is kept when an
  earlier turn shows it verbatim, checked as a span's value is; the summary itself is never a source.
- The summarizer moves the objective only forward: quoting the objective's own message again changes nothing
  (or attaches the done-when it lacked), and a move back to an earlier message is refused; an explicit
  `longhaul_remember` may still point back. The scorer counts a move by the message quoted, and backward moves
  apart (`objectiveBack`).
- Learned values the summarizer names: a timing, a total or a port a turn reported, with a name and the turn
  it came from, kept only when it has a value's shape (a number, alone or with a unit, a version, a short
  hash, a path or file name, `<placeholders>` allowed in a name format, a host and port, a date), stands
  verbatim in that turn, and no part of it stood on a credential line (a short-code key whose value
  holds a digit, such as `ADMIN_PIN=`, `AdminPIN=`, `adminPin=` or a JSON `"otp_code":` (escaped quotes too), a
  base32 one-time-password seed under `TOTP=` or `totp_key:`, grouped or not, or `oathtool -b` / an `oathtool` key / `ykman oath accounts add` / `sshpass -p` / `htpasswd -b` / `openssl -pass pass:` or `-k` / `keytool -storepass` / `redis-cli -a` / a prefixed flag such as `--db-password` / `--token-code` / `--authentication-code1`, included), after a credential word in prose ("the PIN is ...", where three characters with a digit are
  enough) or in a `user:pass@` (a URL password holding `/` or `:` included) anywhere in the span (ADR 0006).
  Placeholders a value code picks from tool output make one file name, never a path. It renders as
  `- 166 ms (u10; the first benchmark time)`: the name is the summarizer's label, at most 40 characters. Code no longer picks identifiers or dotted names read from source
  files, which the agent can read again.
- A model whose reasoning cannot be turned off is asked for its lowest level, with room for it; every
  output budget is capped at the model's own output limit. The level asked for is in the log record. An
  answer cut off at the limit with nothing usable is retried with twice the budget (at least 8,192 tokens).
- The kept window's old thinking is left out of later requests where that is verified safe.
- The workspace snapshot runs git with hooks, fsmonitor, external diff and textconv off, ignores submodules,
  and skips a repository whose own config defines a filter driver, and a partial clone, whose on-demand fetch
  would run the transport the repository names, and does not run at all when `GIT_CONFIG` is set. It needs
  git 2.26 or newer.
- A Compaction line under pi's compaction block in the transcript: how long the compaction took and what the
  pass cost, or that it fell back to pi's own compaction and why (`compaction-state.line`, display only).
  `@earendil-works/pi-tui` joins the `*` peer dependencies pi provides.
- `/longhaul-report`: a bug-report digest written to a private file, with no names, paths or message
  text; error text is kept with the home directory, URLs and IP addresses masked.
- `npm run score`: the paired scorer, with pi's own compaction as the `pi-default` baseline arm. It replays each
  compaction with the recording's `keepRecentTokens` (`SCORE_KEEP_RECENT_TOKENS`) and scores only those whose
  rebuilt cut matches the recorded one; anything it leaves out is named in a `not scored:` line. The replay is
  chained by default: each arm continues from its own earlier compactions, so a session runs on one compactor
  throughout (`SCORE_CHAIN=0` replays each compaction on its recorded path). Labeled measures score the rules,
  lifts and values written by hand in `eval/sessions/labels.json` (`SCORE_LABELS`), beside the word-list ones.
  `reused` counts tool-output values the next turns need again, and `factsWithRecall` credits `longhaul_recall`
  beside the text-only `facts`.
- Docs: a setup guide written for coding agents, the security model, the evaluation method and its first
  results (one local 27B model, chained and takeover runs, every measure including those pi's own wins), and
  contributor guides (AGENTS.md, CONTRIBUTING.md, SECURITY.md, issue and pull request templates).
- CI: tests on Linux, macOS and Windows, a compaction smoke that loads the packed package
  into a real pi with a fake model, a secret scan, a workflow security audit (zizmor), Dependabot updates and a package-contents check; a nightly run against the newest pi; npm publishing
  by trusted publishing, then a GitHub Release carrying the tag's changelog notes.
- `docs/how-it-works.md`: a compaction step by step, the log records, and the tools for looking at a state.
- `eval/` (repository only): six synthetic scenarios, and the recorder and checker that make the
  evaluation sessions; `eval/matrix.ts`, one model-matrix cell: a real compaction on a given provider and
  model, then whether the session still knows a rule and a value from before it.
