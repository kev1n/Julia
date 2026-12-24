/** Fork: what machines tell each other about captains and their crews (`/fork/fleet/peer/crew-*`). */
import { CaptainBrief } from "@t3tools/contracts/crewBrief";
import { CrewJobState, CrewThreadRef } from "@t3tools/contracts/captain";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadTriageStage } from "@t3tools/contracts/threadTriage";
import * as Schema from "effect/Schema";

import { PeerSource } from "../fleet/peer.ts";

const Asks = Schema.Array(Schema.Struct({ kind: Schema.String, text: Schema.String }));

export const CrewReport = Schema.Struct({
  captainThreadId: ThreadId,
  thread: CrewThreadRef,
  /** Epoch ms of the run's end. A thread's reports are told apart, and ordered, by it. */
  endedAt: Schema.Number,
  link: Schema.String,
  status: Schema.String,
  job: CrewJobState,
  reply: Schema.NullOr(Schema.String),
  asks: Asks,
  claudeOnly: Schema.Boolean,
});
export type CrewReport = typeof CrewReport.Type;

/** `brief` keeps the crew's machine current; null when the thread is no captain (any more). */
export const CrewReportReply = Schema.Struct({ brief: Schema.NullOr(CaptainBrief) });

export const CrewJobChange = Schema.Struct({
  state: Schema.Literals(["open", "delivered", "dropped", "released"]),
  outcome: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  waitsOn: Schema.optional(Schema.Array(CrewThreadRef)),
});
export type CrewJobChange = typeof CrewJobChange.Type;

export const PeerCrewJob = Schema.Struct({
  source: PeerSource,
  threadId: ThreadId,
  change: CrewJobChange,
  brief: CaptainBrief,
});

export const CrewMember = Schema.Struct({
  machine: Schema.String,
  environmentId: Schema.String,
  threadId: ThreadId,
  link: Schema.String,
  job: CrewJobState,
  source: Schema.optional(Schema.String),
  outcome: Schema.optional(Schema.String),
  waitsOn: Schema.optional(Schema.Array(CrewThreadRef)),
  /** Null when its agent never cataloged it. */
  stage: Schema.NullOr(ThreadTriageStage),
  working: Schema.Boolean,
  asks: Asks,
});
export type CrewMember = typeof CrewMember.Type;

export const PeerCrewList = Schema.Struct({ source: PeerSource });

/** What the threads another thread waits on have come to. A thread that has no job blocks nothing. */
export const PeerCrewOutcomes = Schema.Struct({ threadIds: Schema.Array(ThreadId) });
export const CrewOutcome = Schema.Struct({
  threadId: ThreadId,
  link: Schema.String,
  job: Schema.NullOr(CrewJobState),
  outcome: Schema.optional(Schema.String),
  claudeOnly: Schema.Boolean,
  /** The job went on in this thread; ask about that one. */
  movedTo: Schema.optional(CrewThreadRef),
});
export type CrewOutcome = typeof CrewOutcome.Type;

/** The captain went on in another thread: every job here that names `from` names `to`. */
export const PeerCrewRepoint = Schema.Struct({
  from: CrewThreadRef,
  to: CrewThreadRef,
  brief: CaptainBrief,
});
