/** Fork: what goes with a crew thread that starts on, or moves to, another machine. See captain.ts. */
import * as Schema from "effect/Schema";

import { CrewJob, CrewThreadRef } from "./captain.ts";

/** Who a captain is, for the crew it has on other machines. */
export const CaptainBrief = Schema.Struct({
  name: Schema.String,
  role: Schema.String,
  /** The text of its CREW.md, which a thread on another machine cannot open. */
  rules: Schema.optional(Schema.String),
  /** Its thread is tagged claude-only, so it may be told what a claude-only crew thread said. */
  claudeOnly: Schema.optional(Schema.Boolean),
});
export type CaptainBrief = typeof CaptainBrief.Type;

/** With a launch, so the new thread is in the crew from the start. */
export const CrewLaunch = Schema.Struct({
  captain: CrewThreadRef,
  brief: Schema.optional(CaptainBrief),
});
export type CrewLaunch = typeof CrewLaunch.Type;

/** With a move, so the job goes along. */
export const CrewMove = Schema.Struct({ job: CrewJob, brief: Schema.optional(CaptainBrief) });
export type CrewMove = typeof CrewMove.Type;
