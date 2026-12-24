/**
 * Fork: answering what waits on the user: one ask of a thread that has several, and asks that come
 * from outside T3, which a machine lists with its own commands (FORK.md "Captains").
 */
import * as Schema from "effect/Schema";

import { CommandId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** A retry with the same `commandId` answers once. */
export const ForkAnswerThreadAskInput = Schema.Struct({
  commandId: CommandId,
  threadId: ThreadId,
  /** As it stands in the thread's `triage.needs`. */
  ask: Schema.Struct({ kind: Schema.String, text: Schema.String }),
  answer: TrimmedNonEmptyString,
});
export type ForkAnswerThreadAskInput = typeof ForkAnswerThreadAskInput.Type;

export const ForkOutsideAsk = Schema.Struct({
  id: TrimmedNonEmptyString,
  question: TrimmedNonEmptyString,
  detail: Schema.optional(Schema.String),
  context: Schema.optional(Schema.String),
  options: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: TrimmedNonEmptyString,
        label: TrimmedNonEmptyString,
        detail: Schema.optional(Schema.String),
        recommended: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
  /** Whether it takes an answer in the user's own words. */
  allowText: Schema.Boolean,
  /** An http or https address; the server leaves out any other. */
  link: Schema.optional(Schema.String),
  askedAt: Schema.optional(Schema.String),
  /** The name of the captain it belongs to. */
  captain: Schema.optional(Schema.String),
});
export type ForkOutsideAsk = typeof ForkOutsideAsk.Type;

export const ForkAskSource = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  asks: Schema.Array(ForkOutsideAsk),
  /**
   * Set when the last read failed. `asks` is then what an earlier read found, or empty when none
   * did, so show both: the asks may be out of date, and an empty list does not mean nothing waits.
   */
  error: Schema.optional(Schema.String),
});
export type ForkAskSource = typeof ForkAskSource.Type;

export const ForkAskSources = Schema.Struct({ sources: Schema.Array(ForkAskSource) });
export type ForkAskSources = typeof ForkAskSources.Type;

export const ForkAnswerOutsideAskInput = Schema.Struct({
  sourceId: Schema.String,
  askId: Schema.String,
  optionId: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
});
export type ForkAnswerOutsideAskInput = typeof ForkAnswerOutsideAskInput.Type;

export class ForkAskError extends Schema.TaggedError<ForkAskError>()("ForkAskError", {
  message: Schema.String,
}) {}
