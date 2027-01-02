/**
 * Preparing ahead (CONTEXT.md; ADR 0011; `prepareAhead`): shortly before the context is full, the summarizer is asked
 * in the background about the part pi would compact now, so the compaction itself does not wait for a model.
 *
 * Only the model's answers are kept. At the compaction the whole pass runs again over the branch as it is then, with
 * those answers in place of the calls: a rule remembered, a question answered or a file changed meanwhile is seen, and
 * every check is made on the state that will be recorded. What came after the prepared part stays in the kept window,
 * word for word.
 */
import type { AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import type { SessionBeforeCompactEvent, SessionEntry } from "@earendil-works/pi-coding-agent";

import type { ModelCall } from "./narrative/call.ts";
import { prepareNow, type Preparation, type Settings } from "./preparation.ts";

/** How long before pi's limit to start: in 896 recorded compactions the last 16,000 tokens took a median of 78 s. */
export const LEAD_TOKENS = 16_000;
/** On a small window, no more than this share of what the session may use. */
const LEAD_SHARE = 0.2;

const keyOfModel = (model: Model<any> | undefined): string => (model ? `${model.provider}/${model.id}` : "");

const leadOf = (limit: number): number => Math.min(LEAD_TOKENS, limit * LEAD_SHARE);

/** Whether the context is close enough to pi's limit to prepare, and not over it: then pi compacts at once. */
export function isNearLimit(tokens: number, contextWindow: number, settings: Settings): boolean {
  const limit = contextWindow - settings.reserveTokens;
  return settings.enabled && tokens <= limit && tokens > limit - leadOf(limit);
}

/**
 * What a question asks, apart from what may change while the session goes on: the state and the items remembered in
 * this span. Another span, model or instruction is another question, and gets no recorded answer.
 */
function questionOf(model: Model<any>, context: Context): string {
  const prompt = JSON.stringify(context.messages.map((message) => message.content));
  const from = prompt.indexOf("<state>\\n"), to = prompt.indexOf("\\n<user-messages>\\n", from);
  return `${keyOfModel(model)}\n${from < 0 || to < 0 ? prompt : prompt.slice(0, from) + prompt.slice(to)}`;
}

/** Two stand-ins for a live model: one keeps each answer by its question, the other gives it back once and asks the model anything it has no answer to. */
interface Recorder { record: (live: ModelCall) => ModelCall; replay: (live: ModelCall) => ModelCall; answers: () => number }

export function answerRecorder(): Recorder {
  const recorded = new Map<string, AssistantMessage[]>();
  return {
    answers: () => [...recorded.values()].flat().length,
    record: (live) => ({
      complete: async (model, context, options) => {
        const response = await live.complete(model, context, options);
        const key = questionOf(model, context);
        if (response.stopReason !== "error" && response.stopReason !== "aborted") recorded.set(key, [...(recorded.get(key) ?? []), response]);
        return response;
      },
    }),
    replay: (live) => {
      const left = new Map([...recorded].map(([key, answers]) => [key, [...answers]]));
      return { complete: async (model, context, options) => left.get(questionOf(model, context))?.shift() ?? live.complete(model, context, options) };
    },
  };
}

export type DiscardReason = "replaced" | "model" | "moved" | "instructions" | "overflow" | "grown" | "failed";

interface Job {
  preparation: Preparation;
  leafId: string;
  /** More than this many tokens since, and a new cut leaves the session more room. */
  maxGrowth: number;
  model: string;
  recorder: Recorder;
  controller: AbortController;
  started: number;
  /** Settles when the background pass does; true when it got a usable answer. Never rejects. */
  done: Promise<boolean>;
}

export interface Ready { preparation: Preparation; call: (live: ModelCall) => ModelCall; waitedMs: number; ageMs: number; answers: number }

/** Runs the pass for its model calls alone; true when the summarizer's answer was usable. */
export type PreparePass = (input: { preparation: Preparation; branchEntries: SessionEntry[]; signal: AbortSignal; record: (live: ModelCall) => ModelCall }) => Promise<boolean>;

/** Settles with `work`, or rejects as soon as the user cancels. */
function orAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason instanceof Error ? signal.reason : new DOMException("This operation was aborted", "AbortError"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** One session's prepared answer: at most one per compaction, whether or not it worked. */
export class PrepareAhead {
  #job: Job | undefined;
  readonly #now: () => number;
  constructor(now: () => number = () => performance.now()) {
    this.#now = now;
  }

  get active(): boolean {
    return this.#job !== undefined;
  }

  /** Starts the background pass; false when one exists or there is nothing to compact yet. */
  start(input: { contextWindow: number; branch: SessionEntry[]; settings: Settings; tokens: number; model: Model<any> | undefined; pass: PreparePass }): boolean {
    const leafId = input.branch.at(-1)?.id;
    if (this.#job || !leafId || !input.model) return false;
    const preparation = prepareNow(input.branch, input.settings, input.tokens);
    if (!preparation) return false;
    const controller = new AbortController();
    const recorder = answerRecorder();
    const done = input.pass({ preparation, branchEntries: input.branch, signal: controller.signal, record: recorder.record }).catch(() => false);
    this.#job = { preparation, leafId, maxGrowth: 2 * leadOf(input.contextWindow - input.settings.reserveTokens), model: keyOfModel(input.model), controller, started: this.#now(), done, recorder };
    return true;
  }

  /** Drops the prepared answer and stops its call. */
  discard(): boolean {
    const job = this.#job;
    this.#job = undefined;
    job?.controller.abort();
    return job !== undefined;
  }

  /**
   * The prepared answer for this compaction, waiting for it if it is still being made: it started earlier than a new
   * call would. Undefined when none was prepared, a reason when it does not fit; either way the job is over.
   */
  async take(event: Pick<SessionBeforeCompactEvent, "preparation" | "branchEntries" | "customInstructions" | "reason" | "signal">, model: Model<any> | undefined): Promise<Ready | DiscardReason | undefined> {
    const job = this.#job;
    if (!job) return undefined;
    const unfit = misfit(job, event, model);
    if (unfit) {
      this.discard();
      return unfit;
    }
    const asked = this.#now();
    try {
      if (!(await orAborted(job.done, event.signal))) return "failed";
      const now = this.#now();
      return { preparation: { ...job.preparation, tokensBefore: event.preparation.tokensBefore, settings: event.preparation.settings }, call: job.recorder.replay, waitedMs: now - asked, ageMs: now - job.started, answers: job.recorder.answers() };
    } finally {
      if (this.#job === job) this.discard();
    }
  }
}

/** Why a prepared answer does not fit this compaction; undefined when it does. */
function misfit(job: Job, event: Pick<SessionBeforeCompactEvent, "preparation" | "branchEntries" | "customInstructions" | "reason">, model: Model<any> | undefined): DiscardReason | undefined {
  if (event.customInstructions) return "instructions";
  // The request did not fit, so the kept window has to be as short as pi makes it now.
  if (event.reason === "overflow") return "overflow";
  if (job.model !== keyOfModel(model)) return "model";
  const leaf = event.branchEntries.findIndex((entry) => entry.id === job.leafId);
  if (leaf < 0 || event.branchEntries.slice(leaf + 1).some((entry) => entry.type === "compaction" || entry.type === "context_edit" || entry.type === "branch_summary")) return "moved";
  return event.preparation.tokensBefore - job.preparation.tokensBefore > job.maxGrowth ? "grown" : undefined;
}
