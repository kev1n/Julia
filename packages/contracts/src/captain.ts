/**
 * Fork: captains. A captain is a standing thread with a name and a face that runs a crew of other
 * threads and tells the user only what needs them. Both records ride `thread.metadata.update` and
 * live in the thread's JSON, as the catalog does (threadTriage.ts). See FORK.md "Captains".
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { EnvironmentId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** The built-in portraits, in the order the picker shows them. */
export const CAPTAIN_FACES = [
  "hard-hat",
  "headset",
  "spyglass",
  "gardener",
  "glasses",
  "captain",
] as const;
export type CaptainFace = (typeof CAPTAIN_FACES)[number];

/** A face this build does not know, from a newer peer, reads as the plain captain. */
export const captainFace = (face: string): CaptainFace =>
  CAPTAIN_FACES.find((known) => known === face) ?? "captain";

export const Captain = Schema.Struct({
  name: TrimmedNonEmptyString,
  /** One of `CAPTAIN_FACES`; any string, so an older build still reads a newer face. */
  face: Schema.String,
  /** What it looks after, in one line. */
  role: TrimmedNonEmptyString,
  /**
   * Its folder on its own machine, an absolute path: `AGENTS.md` (its rules), `CREW.md` (rules
   * every crew thread reads) and `NOTES.md` (its plan). Absent: it has no files.
   */
  home: Schema.optional(TrimmedNonEmptyString),
  /** Its place among the captains, lowest first. */
  position: Schema.Int,
});
export type Captain = typeof Captain.Type;

/** A thread on any machine of the fleet. */
export const CrewThreadRef = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type CrewThreadRef = typeof CrewThreadRef.Type;

/**
 * `open` until its captain has checked the outcome. A finished turn never closes a job: work can be
 * written and not shipped.
 */
export const CREW_JOB_STATES = ["open", "delivered", "dropped"] as const;
export const CrewJobState = Schema.Literals(CREW_JOB_STATES);
export type CrewJobState = typeof CrewJobState.Type;

export const CrewJob = Schema.Struct({
  /** Who runs it, hears when each of its turns ends, and closes it. */
  captain: CrewThreadRef,
  state: CrewJobState,
  /** Where the job came from, such as a ticket's address. */
  source: Schema.optional(Schema.String),
  /** What was checked when it closed: the proof it is delivered, or why it was dropped. */
  outcome: Schema.optional(Schema.String),
  /** Jobs that must close first. The last one to close wakes this thread. */
  waitsOn: Schema.optional(Schema.Array(CrewThreadRef)),
});
export type CrewJob = typeof CrewJob.Type;

/** Read back from storage or a peer. Lenient so a later value never fails a whole thread. */
export const StoredCaptain = Schema.NullOr(Captain).pipe(
  Schema.catchDecoding(() => Effect.succeedSome(null)),
);
export const StoredCrewJob = Schema.NullOr(CrewJob).pipe(
  Schema.catchDecoding(() => Effect.succeedSome(null)),
);
