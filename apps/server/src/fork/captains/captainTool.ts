/** Fork: the tools with which agents make captains and run crews. See FORK.md "Captains". */
import { CAPTAIN_FACES, Captain, CrewThreadRef } from "@t3tools/contracts/captain";
import { EnvironmentId, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2DispatchCommandResult } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import type { toolkitRegistration } from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { dispatchFailure, newCommandId, readCaller, readThread } from "../../mcp/threadAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { peerSourceOf } from "../fleet/peer.ts";
import { briefOf } from "./captainBrief.ts";
import { captainText } from "./captainInstructions.ts";
import { allMachines, askOwner } from "./crewFleet.ts";
import { CrewJobChange, CrewMember } from "./crewModel.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    SecureRandom.SecureRandom,
  ],
};

const CaptainTool = Tool.make("t3_captain", {
  ...shared,
  description:
    "Make a thread a captain, change it, or (`captain: null`) make it an ordinary thread again; only when the user asks. A captain is a standing thread that runs a crew of threads. Omit `threadId` for this thread. Fields you leave out stay as they are; a new captain needs `name` and `role`.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId),
    captain: Schema.NullOr(
      Schema.Struct({
        name: Schema.optional(TrimmedNonEmptyString),
        role: Schema.optional(
          TrimmedNonEmptyString.annotate({ description: "What it looks after, in one line." }),
        ),
        face: Schema.optional(Schema.Literals(CAPTAIN_FACES)),
        home: Schema.optional(
          TrimmedNonEmptyString.annotate({
            description:
              "Absolute path of its folder: AGENTS.md (its rules), CREW.md (rules for its crew), NOTES.md (its plan).",
          }),
        ),
        position: Schema.optional(
          Schema.Int.annotate({ description: "Place among the captains, lowest first." }),
        ),
      }),
    ),
  }),
  success: Schema.Struct({
    ...OrchestrationV2DispatchCommandResult.fields,
    /** For the calling thread, whose session started before it was a captain. */
    instructions: Schema.optional(Schema.String),
  }),
})
  .annotate(Tool.Title, "Set up a captain")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const environmentId = Schema.optional(
  EnvironmentId.annotate({ description: "The thread's machine, when it is not this one." }),
);

const CrewJobTool = Tool.make("t3_crew_job", {
  ...shared,
  description:
    "For captains: set the job of a thread in your crew. `open` adds an existing thread to your crew, or reopens or changes its job. `delivered` closes it: `outcome` says what you checked. `dropped` closes it: `outcome` says why. `released` takes the thread out of your crew. Threads you start join by themselves.",
  parameters: Schema.Struct({
    environmentId,
    threadId: ThreadId,
    state: CrewJobChange.fields.state,
    outcome: CrewJobChange.fields.outcome,
    source: Schema.optional(
      Schema.String.annotate({ description: "Where the job came from, such as a ticket's URL." }),
    ),
    waitsOn: Schema.optional(
      Schema.Array(Schema.Struct({ environmentId, threadId: ThreadId })).annotate({
        description:
          "With `open`: crew threads whose jobs must close first; the last one wakes this thread with what each delivered. [] clears it.",
      }),
    ),
  }),
  success: Schema.Struct({ state: CrewJobChange.fields.state }),
})
  .annotate(Tool.Title, "Set a crew job")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const CrewListTool = Tool.make("t3_crew_list", {
  ...shared,
  description:
    "For captains: your crew on every machine, with each job's state, the thread's stage, whether it is working, and its open asks. Closed jobs are only counted unless `includeClosed`. `notAnswering` names machines whose crew threads are missing from the list.",
  parameters: Schema.Struct({ includeClosed: Schema.optional(Schema.Boolean) }),
  success: Schema.Struct({
    crew: Schema.Array(CrewMember),
    closed: Schema.Int,
    notAnswering: Schema.Array(Schema.String),
  }),
})
  .annotate(Tool.Title, "List your crew")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CaptainToolkit = Toolkit.make(CaptainTool, CrewJobTool, CrewListTool);

const fail = (code: OrchestratorMcpFailure["code"], message: string) =>
  new OrchestratorMcpFailure({ code, message });

/** The calling captain, as the machines of its crew hear of it. */
const callingCaptain = Effect.gen(function* () {
  const { scope, caller } = yield* readCaller();
  if (caller?.captain == null) {
    return yield* fail("capability_denied", "Only a captain has a crew. This thread is not one.");
  }
  const self = yield* (yield* ServerEnvironment.ServerEnvironment).getDescriptor;
  return {
    here: self.environmentId,
    source: peerSourceOf(self, scope, caller),
    brief: briefOf(caller.captain, caller),
  };
});

const decodeMembers = Schema.decodeUnknownEffect(Schema.Array(CrewMember));

const handlers = McpToolAccess.toLayer(CaptainToolkit, {
  t3_captain: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { threads, caller, projection } = yield* readThread(input.threadId);
        const { captain: current, id } = projection.thread;
        let captain: Captain | null = null;
        if (input.captain !== null) {
          const name = input.captain.name ?? current?.name;
          const role = input.captain.role ?? current?.role;
          if (name === undefined || role === undefined) {
            return yield* fail("invalid_request", "A new captain needs a name and a role.");
          }
          const { threads: shells } = yield* threads
            .getShellSnapshot({ location: "active" })
            .pipe(Effect.mapError(dispatchFailure));
          const last = Math.max(-1, ...shells.map((shell) => shell.captain?.position ?? -1));
          const home = input.captain.home ?? current?.home;
          captain = {
            name,
            role,
            face: input.captain.face ?? current?.face ?? "captain",
            position: input.captain.position ?? current?.position ?? last + 1,
            ...(home === undefined ? {} : { home }),
          };
        }
        const { sequence } = yield* threads
          .dispatch({
            type: "thread.metadata.update",
            commandId: yield* newCommandId(),
            threadId: id,
            captain,
          })
          .pipe(Effect.mapError(dispatchFailure));
        return {
          sequence,
          ...(captain !== null && id === caller?.id ? { instructions: captainText(captain) } : {}),
        };
      }),
  ),
  t3_crew_job: McpToolAccess.writesThreads(
    // Its own machine checks a thread that is not here (`crewHandlers.ts`).
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { here, source, brief } = yield* callingCaptain;
        const { environmentId: owner = here, threadId, waitsOn, ...change } = input;
        const refs = waitsOn?.map((ref): CrewThreadRef => ({
          environmentId: ref.environmentId ?? here,
          threadId: ref.threadId,
        }));
        if (refs?.some((ref) => ref.environmentId === owner && ref.threadId === threadId)) {
          return yield* fail("invalid_request", "A job cannot wait on itself.");
        }
        yield* askOwner(owner, "peer/crew-job", {
          source,
          threadId,
          change: { ...change, ...(refs === undefined ? {} : { waitsOn: refs }) },
          brief,
        });
        return { state: input.state };
      }),
  ),
  t3_crew_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { source } = yield* callingCaptain;
      const answers = yield* Effect.forEach(
        yield* allMachines,
        ({ environmentId: machine, label }) =>
          askOwner(machine, "peer/crew-list", { source }).pipe(
            Effect.flatMap(decodeMembers),
            Effect.match({
              onSuccess: (crew) => ({ crew, notAnswering: [] }),
              onFailure: () => ({ crew: [], notAnswering: [label] }),
            }),
          ),
        { concurrency: "unbounded" },
      );
      const crew = answers.flatMap((answer) => answer.crew);
      const open = crew.filter((member) => member.job === "open");
      return {
        crew: input.includeClosed === true ? crew : open,
        closed: crew.length - open.length,
        notAnswering: answers.flatMap((answer) => answer.notAnswering),
      };
    }),
  ),
});

/** McpHttpServer passes its `toolkitRegistration`, as for the fleet toolkit. */
export const layer = (register: typeof toolkitRegistration) => register(CaptainToolkit, handlers);
