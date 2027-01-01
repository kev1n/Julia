/**
 * Fork: an agent catalogs its thread by urgency, importance and stage, and the
 * thread lists group open threads by stage (FORK.md "Thread triage").
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime } from "./baseSchemas.ts";

const THREAD_TRIAGE_LEVELS = ["high", "medium", "low"] as const;
export const ThreadTriageLevel = Schema.Literals(THREAD_TRIAGE_LEVELS);
export type ThreadTriageLevel = typeof ThreadTriageLevel.Type;

/** The thread lists order them through `@t3tools/client-runtime/state/thread-triage-order`. */
export const THREAD_TRIAGE_STAGES = [
  "waiting_on_user",
  "doing",
  "shipping",
  "done",
  "waiting",
] as const;
export const ThreadTriageStage = Schema.Literals(THREAD_TRIAGE_STAGES);
export type ThreadTriageStage = typeof ThreadTriageStage.Type;

export const ThreadTriage = Schema.Struct({
  urgency: ThreadTriageLevel,
  importance: ThreadTriageLevel,
  stage: ThreadTriageStage,
  /** What its agent asked and the user has not answered, in order. Any `kind`, so a later one still reads. */
  needs: Schema.optional(Schema.Array(Schema.Struct({ kind: Schema.String, text: Schema.String }))),
});
export type ThreadTriage = typeof ThreadTriage.Type;

/**
 * What a thread's agent keeps beside the chat for the user, rewritten as a whole each time. What it
 * asks is not in here: that is the catalog's `needs`, which every list of asks reads.
 */
export const ThreadNotes = Schema.Struct({
  about: Schema.String,
  now: Schema.optional(Schema.String),
  next: Schema.Array(Schema.String),
  done: Schema.Array(Schema.String),
  /** Markdown behind an ask, found by the ask's own text: context, or a draft in full. */
  details: Schema.Array(Schema.Struct({ ask: Schema.String, text: Schema.String })),
  writtenAt: IsoDateTime,
});
export type ThreadNotes = typeof ThreadNotes.Type;

/** Read back from storage or a peer, as `StoredThreadTriage`. */
export const StoredThreadNotes = Schema.NullOr(ThreadNotes).pipe(
  Schema.catchDecoding(() => Effect.succeedSome(null)),
);

/** Read back from storage or a peer. Lenient so a later value never fails a whole thread. */
export const StoredThreadTriage = Schema.NullOr(ThreadTriage).pipe(
  Schema.catchDecoding(() => Effect.succeedSome(null)),
);
