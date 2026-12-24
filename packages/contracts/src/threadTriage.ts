/**
 * Fork: an agent catalogs its thread by urgency, importance and stage, and the
 * thread lists group open threads by stage (FORK.md "Thread triage").
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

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

/** Read back from storage or a peer. Lenient so a later value never fails a whole thread. */
export const StoredThreadTriage = Schema.NullOr(ThreadTriage).pipe(
  Schema.catchDecoding(() => Effect.succeedSome(null)),
);
