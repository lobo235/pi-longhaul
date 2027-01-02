# Longhaul glossary

The words Longhaul's code and docs use, and what each one means. When code and this file disagree, this
file wins and the code is renamed.

## The state

**State compactor**:
A compactor that carries a **Session state** forward instead of rewriting a summary. Longhaul is one; its
product name is always given with the tagline "a state compactor for pi".
_Avoid_: summarizer (that is the model call inside it)

**Session state**:
What survives a compaction: the **Objective**, the user's standing corrections in their own words, decisions and
dead ends with evidence, the **World**, the files, **Learned values**, one work-log line per **Span**, and Now.
It is kept as an append-only log on the transcript and rendered under fixed caps.
_Avoid_: summary, memory

**Span**:
The stretch of conversation between two compactions. Each compaction closes one span.

**Decision**:
One thing settled during the session, in one sentence, with the evidence it rests on: a choice, and why. It is never
the user's words (that is a **Correction**), and it is not a withdrawal (**Dead end**). Written by the model's **Diff**,
or by code when it observes a decision being made (**Operator answer**).
_Avoid_: choice, conclusion, agreement

**Dead end**:
An approach that was tried and dropped for another, with the evidence it rests on: what was tried, what made it fail,
and what is done instead. Kept so a later attempt does not repeat it. A slip fixed on the spot (a failed edit, a typo,
a busy port) is not one: the approach still stands.
_Avoid_: failure, mistake, error

**Operator answer**:
The operator's choice at a fork the session put to them through `ask_user_question`: the option they picked, or the
words they typed. Code records it as a **Decision** the moment it lands, numbered `q1`, `q2`, ... so a decision can cite
it as evidence.
_Avoid_: user message (an answer arrives as a tool result, so it is never a quotable message); correction (an answer
states no standing rule; a rule the operator types there is carried by a decision)

**Work log**:
One line per closed **Span**, newest last: what that span did, cut short, the detail left to `longhaul_recall`. It is
what "do not redo work this shows done" is read from, so it is never retired to empty.
_Avoid_: history, timeline, changelog

**Pass**:
What Longhaul does at one compaction: record the facts, fold the state so far, ask for the **Diff**, verify
it, and close the span.

**Diff**:
The model's whole contribution to a pass: the corrections and lifts it found, decisions, dead ends, a
narrative line and Now, as a small JSON answer that code verifies before accepting any of it.
_Avoid_: summary

**Prepared answer**:
The summarizer's answer for the coming **Pass**, asked for in the background shortly before the context is full. Only the
model's words are prepared: the **Pass** itself still runs whole at the compaction, over the session as it is then. One
that no longer fits (another model, another branch, a compaction with instructions) is dropped.
_Avoid_: cached summary, async compaction, precomputed state

**Compaction line**:
The line Longhaul shows in pi's transcript under each compaction it ran, or fell back from: how long the
compaction took, and what the pass cost or why it fell back. Display only: it is never sent to the model.
_Avoid_: compaction notice (a notice is pi's transient status message)

**Narrative-less pass**:
A pass whose diff failed entirely. The span still closes from what code recorded.

**Ledger**:
Every command the session ran with its exit code, every call of another tool with whether it failed, and every
error, each with an id (`C12`, `E3`) that evidence can cite. pi's file tools are not in it; bookkeeping, talk and
background jobs only when a call failed.

**Objective**:
The state's first section: the **Goal line**, the **Request**, when the work counts as done, and the
**Earlier requests**.

**Request**:
The user's request the work is answering now, quoted verbatim. The summarizer moves it to a later message when
the user moves to a different request, never back to an earlier one.
_Avoid_: task, objective (the section, not the quote)

**Goal line**:
What the session is for, kept by code and never moved by the summarizer: the active pi-goal `/goal`, else the
session's **Opening request** once the Request has moved away from it.
_Avoid_: objective, project goal

**Opening request**:
The first Request the session had. Outside a `/goal` it becomes the Goal line, so the session's purpose survives
however often the Request moves.

**Earlier requests**:
The newest Requests the summarizer moved away from, other than the Goal line; they may already be done.

**World**:
The workspace at the moment of compaction: branch, commit, whether the tree is clean, the last result of each
test, build or lint command, open errors, background tasks still running. Newer than anything the model wrote.

**Correction**:
A standing rule the user gave, kept verbatim with the message it came from: one that still binds once the work
asked for now is done, never a request for that work. Only a **Lift**, the user withdrawing one, retires it, never
their number (short of a safety ceiling no real session reaches); the correction stays visible as history. A **Condensed** correction is one the hard cap shows as an
excerpt naming its message. A skill's text is never a correction: it is the skill author's, not the user's.
_Avoid_: preference, constraint (pi's own summary heading, not this concept)

**Learned values**:
Values a later turn may need again, verbatim, with where each came from: those the summarizer names from a turn
(a timing, a total, a port), kept only when they stand in that turn, and those code picks from local tool output
that the session used again (a hash, a version, a long number).
_Avoid_: facts (the scorer's measure of a related but different set)

**Credential scrub**:
Taking each credential value out of the text the summarizer writes into the state (the narrative, Now,
decisions, dead ends), leaving `<redacted>` and the words around it. The value is gone; what it was and where it
lives can stay.
_Avoid_: sanitize (one-line.ts: control characters and newlines), redact (the ledger's word for dropping a whole command)

## Lessons

**Lesson**:
An item from one session that should change how a later session in the same project acts, on a different task: a
standing project rule the user gave (from a **Correction**), or a tool or environment gotcha with its working
alternative (from a **Dead end**). Never from a **Decision**, which belongs to its task, and never progress, results
or an approval, and never one about another repository than the session's. The agent marks one when it writes the item; a pass never infers one. It
rests on evidence code checks: the user's words, a command's exit code, an error the **Ledger** recorded. Longhaul
keeps no Lessons across sessions: it hands each one to whatever listens for the **Lesson event**, and only when the
**Longhaul config** turns Lessons on. A Lesson's id (`L3`) is given by the listener's store, not by Longhaul.
_Avoid_: memory, fact, note, learning

**Lesson event**:
The `longhaul:lesson` message on pi's event bus carrying one Lesson write, with its evidence resolved to text and
where and when it was written (working directory, branch, commit, transcript). Where Lessons are kept, and how a
later session sees them, is the listener's choice; before one goes out, Longhaul asks the listener whether it keeps
Lessons from that working directory, so the agent is not told a Lesson was sent where nothing keeps one.
_Avoid_: hook, webhook (Longhaul makes no call for it)

**Supersede**:
Write a Lesson that names the one it replaces.
_Avoid_: update, overwrite

**Obsolete**:
Mark a Lesson as no longer holding: on a command or error that shows it, or, for a rule, on the user's withdrawing
words (a **Lift** of the Lesson). Never by age.
_Avoid_: retire (the state's own word for an item pushed out by a cap), expire, delete

## Configuration

**Agent dir**:
pi's own configuration directory: `~/.pi/agent`, or whatever `PI_CODING_AGENT_DIR` names. Longhaul keeps
its configuration and its log there, never next to its own code.

**Longhaul config**:
The file `longhaul.json` in the **Agent dir**. Every key is optional and falls back on its own; a file that
is missing or is not a JSON object means the defaults. It is read again at every compaction, so an edit
needs no restart.
_Avoid_: config.json, settings

**Summarizer route**:
The model that writes the diff for a compaction when it is not the session's own model. Chosen in order:
the `PI_COMPACT_STATE_MODEL` environment variable, then a **Local-only root**, then the **Longhaul config**,
then none (the session's model).
_Avoid_: compaction model, routing model

**Route provider**:
A provider named in the **Longhaul config**'s `routeProviders`. Only a session whose model comes from a
route provider may use a **Summarizer route**; every other session summarizes on its own model, so its
conversation never reaches a provider the user did not choose for it. None by default.
_Avoid_: allowed provider, trusted provider

**Local-only root**:
A directory named in the **Longhaul config**'s `localOnlyRoots`. A session working in it or beneath it
summarizes on its own model whatever route is configured, because its conversation must not leave the
machine through a summarizer. Only the environment override beats it. None by default.
_Avoid_: pinned root, local summarization root

**Summarizer headers**:
HTTP headers the **Longhaul config** adds to the summarizer's own model calls, per provider. pi lets an
extension add headers to the requests its agent loop makes, but not to a compaction's, so a provider that
routes by a header would otherwise get the summarizer's request without it. A header the request already
carries wins. None by default.
_Avoid_: affinity headers (one use of them, not the concept)

**Kept window**:
The recent messages a compaction leaves unsummarized, which pi sends again after the state on every later request.
Their old reasoning is left out of those requests where that is known to be safe, so a model re-reads the state
and recent tool input and output, not its earlier thinking. An active tool turn is never cut on an API that needs
its thinking back.
_Avoid_: kept messages, tail

## Models

**Must-reason model**:
A model whose reasoning cannot be turned off: pi's model entry marks reasoning off as unsupported. The diff
needs no reasoning, so every other model is asked for none; a must-reason model is asked for its lowest
level instead, with a larger output budget so its reasoning cannot crowd out the answer.
_Avoid_: thinking model, reasoning model (most reasoning models can turn it off)
