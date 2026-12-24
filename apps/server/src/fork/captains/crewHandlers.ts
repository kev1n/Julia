/**
 * Fork: what the machine that owns a thread answers about it for a captain, the same for a captain
 * here and for one on another machine (`crewFleet.ts`).
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- randomUUID only makes command ids unique; nothing replays them
import * as NodeCrypto from "node:crypto";

import { CommandId, type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type CrewThreadRef } from "@t3tools/contracts/captain";
import {
  isDelegatedAppThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { clientModeCeiling } from "../../mcp/McpInvocationContext.ts";
import { assertTargetWithinLimits, dispatchFailure, unavailable } from "../../mcp/threadAccess.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { isClaudeOnly, publicTitle } from "../claudeOnly.ts";
import { type PeerSource, peerScope } from "../fleet/peer.ts";
import { briefOf } from "./captainBrief.ts";
import {
  type CrewJobChange,
  type CrewMember,
  type CrewOutcome,
  CrewReport,
  PeerCrewJob,
  PeerCrewList,
  PeerCrewOutcomes,
  PeerCrewRepoint,
} from "./crewModel.ts";
import { sameThread } from "./crewRules.ts";
import { wakeCrewWorker } from "./crewSignal.ts";
import {
  keepBrief,
  keepMove,
  keepReport,
  readStore,
  refKey,
  thisMachine,
  whereNow,
} from "./crewStore.ts";

const fail = (code: OrchestratorMcpFailure["code"], message: string) =>
  new OrchestratorMcpFailure({ code, message });

const threadHere = Effect.fn("captains.threadHere")(function* (threadId: ThreadId) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  return shell === null || shell.deletedAt !== null ? null : shell;
});

export const linkTo = (environmentId: EnvironmentId, shell: OrchestrationV2ThreadShell) =>
  formatThreadLink({ environmentId, threadId: shell.id }, publicTitle(shell));

/** A crew report reaches its captain's machine; the captain reads it once it is idle. */
const report = Effect.fn("captains.report")(function* (input: CrewReport) {
  const here = thisMachine();
  if (here === null) return yield* unavailable();
  const shell = yield* threadHere(input.captainThreadId);
  if (shell?.captain == null) {
    const left = { environmentId: here, threadId: input.captainThreadId };
    if (readStore().moves[refKey(left)] === undefined) return { brief: null };
    // The crew's machine hears where the captain went, and then reports there.
    return yield* fail("orchestration_error", "That captain went on in another thread.");
  }
  yield* Effect.sync(() => keepReport(input));
  yield* wakeCrewWorker;
  return { brief: briefOf(shell.captain, shell) };
});

/** The job after the change, or null when the thread leaves the crew. */
const changedJob = Effect.fn("captains.changedJob")(function* (
  shell: OrchestrationV2ThreadShell,
  captain: CrewThreadRef,
  change: CrewJobChange,
) {
  const current = shell.crew ?? null;
  if (current !== null && !sameThread(current.captain, captain)) {
    return yield* fail(
      "capability_denied",
      `Thread ${shell.id} is in another captain's crew. Only that captain or the user may change its job.`,
    );
  }
  if (change.state !== "open") {
    if (current === null) {
      return yield* fail("invalid_request", `Thread ${shell.id} is not in your crew.`);
    }
    return change.state === "released"
      ? null
      : { ...current, state: change.state, outcome: change.outcome ?? "" };
  }
  if (isDelegatedAppThread(shell)) {
    return yield* fail(
      "invalid_request",
      "A delegated task reports to the thread that delegated it, so it cannot join a crew.",
    );
  }
  const source = change.source ?? current?.source;
  const waitsOn = change.waitsOn ?? current?.waitsOn;
  return {
    captain,
    state: "open" as const,
    ...(source === undefined ? {} : { source }),
    ...(waitsOn === undefined || waitsOn.length === 0 ? {} : { waitsOn }),
  };
});

const changeJob = Effect.fn("captains.changeJob")(function* (input: typeof PeerCrewJob.Type) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const shell = yield* threadHere(input.threadId);
  if (shell === null) {
    return yield* fail("thread_not_found", `Thread ${input.threadId} is not on that machine.`);
  }
  const captain = captainOf(input.source);
  const { client } = peerScope(here, input.source);
  yield* assertTargetWithinLimits(clientModeCeiling(client), shell, client);
  const crew = yield* changedJob(shell, captain, input.change);
  yield* Effect.sync(() => keepBrief(captain, input.brief));
  yield* threads
    .dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make(`fork:crew-job:${NodeCrypto.randomUUID()}`),
      threadId: shell.id,
      crew,
    })
    .pipe(Effect.mapError(dispatchFailure));
  return {};
});

const captainOf = (source: PeerSource): CrewThreadRef => ({
  environmentId: source.environmentId as EnvironmentId,
  threadId: ThreadId.make(source.threadId),
});

const list = Effect.fn("captains.list")(function* ({ source }: typeof PeerCrewList.Type) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { environmentId, label } = yield* (yield* ServerEnvironment.ServerEnvironment)
    .getDescriptor;
  const captain = captainOf(source);
  const { threads: shells } = yield* threads
    .getShellSnapshot({ location: "active" })
    .pipe(Effect.mapError(unavailable));
  return shells.flatMap((shell): ReadonlyArray<CrewMember> => {
    const job = shell.crew;
    if (job == null || shell.deletedAt !== null || !sameThread(job.captain, captain)) return [];
    // What such a thread says may enter no other thread, one that runs on Claude today included.
    const hidden = isClaudeOnly(shell) && source.claudeOnly !== true;
    return [
      {
        machine: label,
        environmentId,
        threadId: shell.id,
        link: linkTo(environmentId, shell),
        job: job.state,
        ...(job.source === undefined ? {} : { source: job.source }),
        ...(job.outcome === undefined || hidden ? {} : { outcome: job.outcome }),
        ...(job.waitsOn === undefined ? {} : { waitsOn: job.waitsOn }),
        stage: shell.triage?.stage ?? null,
        working: shell.activityRunStatus != null,
        asks: hidden ? [] : (shell.triage?.needs ?? []),
      },
    ];
  });
});

const outcomes = Effect.fn("captains.outcomes")(function* (input: typeof PeerCrewOutcomes.Type) {
  const here = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  return yield* Effect.forEach(input.threadIds, (threadId) =>
    Effect.gen(function* () {
      const shell = yield* threadHere(threadId);
      const ref = { environmentId: here, threadId };
      const movedTo = shell?.crew == null ? readStore().moves[refKey(ref)]?.to : undefined;
      return {
        threadId,
        link: shell === null ? formatThreadLink(ref) : linkTo(here, shell),
        job: shell?.crew?.state ?? null,
        ...(shell?.crew?.outcome === undefined ? {} : { outcome: shell.crew.outcome }),
        claudeOnly: shell !== null && isClaudeOnly(shell),
        ...(movedTo === undefined ? {} : { movedTo }),
      } satisfies CrewOutcome;
    }),
  );
});

/** Two moves of one captain may come in at once: the later must see the crew as the earlier left it. */
const repointing = Semaphore.makeUnsafe(1);

const repoint = Effect.fn("captains.repoint")(function* ({
  from,
  to,
  brief,
}: typeof PeerCrewRepoint.Type) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  yield* Effect.sync(() => {
    keepBrief(to, brief);
    // Kept, since a later move of the same captain may have been told here before this one.
    if (readStore().moves[refKey(from)] === undefined) keepMove({ from, to, told: [] });
  });
  const captain = whereNow(from);
  const { threads: active, archivedThreads } = yield* threads
    .getShellSnapshot()
    .pipe(Effect.mapError(unavailable));
  for (const { id, crew } of [...active, ...archivedThreads]) {
    if (crew == null || !sameThread(crew.captain, from)) continue;
    yield* threads
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`fork:crew-repoint:${id}:${captain.threadId}`),
        threadId: id,
        crew: { ...crew, captain },
      })
      .pipe(Effect.mapError(dispatchFailure));
  }
  return {};
}, repointing.withPermits(1));

const answers = <S extends Schema.Top & { readonly DecodingServices: never }, A, E, R>(
  schema: S,
  answer: (input: S["Type"]) => Effect.Effect<A, E, R>,
) => {
  const decode = Schema.decodeUnknownEffect(schema);
  return (body: unknown) =>
    decode(body).pipe(
      Effect.mapError(() => fail("invalid_request", "Invalid crew request.")),
      Effect.flatMap(answer),
    );
};

const HANDLERS = {
  "peer/crew-report": answers(CrewReport, report),
  "peer/crew-job": answers(PeerCrewJob, changeJob),
  "peer/crew-list": answers(PeerCrewList, list),
  "peer/crew-outcomes": answers(PeerCrewOutcomes, outcomes),
  "peer/crew-repoint": answers(PeerCrewRepoint, repoint),
};
export type CrewPath = keyof typeof HANDLERS;

export const answerHere = (
  path: CrewPath,
  body: unknown,
): Effect.Effect<
  unknown,
  OrchestratorMcpFailure,
  ThreadManagement.ThreadManagementService | ServerEnvironment.ServerEnvironment
> => HANDLERS[path](body);

/** The same answers for the fleet's peer route (`fleet/routes.ts`). */
export const makePeerHandlers = Effect.gen(function* () {
  const services = yield* Effect.context<Effect.Services<ReturnType<typeof answerHere>>>();
  return (Object.keys(HANDLERS) as ReadonlyArray<CrewPath>).map(
    (path) =>
      [
        path as string,
        (body: unknown) => answerHere(path, body).pipe(Effect.provideContext(services)),
      ] as const,
  );
});
