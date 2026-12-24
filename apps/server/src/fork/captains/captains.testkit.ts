/** Machines for the captain tests: each a real orchestrator with its own database and folder. */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { type Captain, type CrewJob } from "@t3tools/contracts/captain";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { descriptorOf } from "../../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { CrewFleet } from "./crewFleet.ts";
import { answerHere } from "./crewHandlers.ts";
import { openStore } from "./crewStore.ts";
import { crewRound } from "./crewWorker.ts";

export const instanceId = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("captains-project");
/** A second account of the same provider, for work that moves at a usage limit. */
export const otherInstanceId = ProviderInstanceId.make("codex_other");
const adapterFor = (id: ProviderInstanceId) =>
  ({
    instanceId: id,
    driver: ProviderDriverKind.make("codex"),
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: () => Effect.die("Runs here never reach a provider"),
  }) as ProviderAdapter.ProviderAdapter["Service"];

const layerMachine = (name: string) => {
  const database = SqlitePersistence.layerMemory;
  return ThreadManagement.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        database,
        ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(database)),
        ProviderReplayHarness.layerWithRegistry(
          { name: `captains-${name}` },
          ProviderAdapterRegistry.layerFromAdapters([
            adapterFor(instanceId),
            adapterFor(otherInstanceId),
          ]),
          { databaseLayer: database, runEffectWorker: false },
        ),
      ),
    ),
    Layer.provideMerge(
      ServerSettings.layerTest({
        providerInstances: {
          [otherInstanceId]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            config: {},
          },
        },
      }),
    ),
    Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(database))),
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make(name)),
        getDescriptor: Effect.succeed(descriptorOf(name, name)),
      }),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: `captains-${name}-` })),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(NodeCrypto.layerDigest),
  );
};

type Services = Layer.Success<ReturnType<typeof layerMachine>>;
export interface Machine {
  readonly name: string;
  readonly folder: string;
  /** What `peer/crew-*` requests it does not answer now, as when it sleeps. */
  away: boolean;
  /** Runs an effect as this machine's server would. */
  readonly on: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, Exclude<R, Services>>;
}

/** Machines that reach each other as over the fleet's peer route. */
export const makeMachines = Effect.fn("captains.makeMachines")(function* (
  ...names: ReadonlyArray<string>
): Effect.fn.Return<ReadonlyArray<Machine>, never, Scope.Scope> {
  const machines: Array<Machine> = [];
  for (const name of names) {
    const services = yield* Layer.build(Layer.fresh(layerMachine(name))).pipe(Effect.orDie);
    const { environmentIdPath } = Context.get(services, ServerConfig.ServerConfig);
    const folder = environmentIdPath.slice(0, environmentIdPath.lastIndexOf("/"));
    const machine: Machine = {
      name,
      folder,
      away: false,
      on: (effect) =>
        // One process has one store; a request switches to its machine's and back.
        Effect.suspend(() => {
          openStore(folder, EnvironmentId.make(name));
          return effect;
        }).pipe(
          Effect.provideService(CrewFleet, {
            isOn: Effect.succeed(names.length > 1),
            machines: Effect.sync(() =>
              machines.map((other) => ({ environmentId: other.name, label: other.name })),
            ),
            ask: (environmentId, path, body) => {
              const other = machines.find((candidate) => candidate.name === environmentId)!;
              return (
                other.away
                  ? Effect.fail({ code: "orchestration_error", message: "asleep" } as never)
                  : other.on(answerHere(path, JSON.parse(JSON.stringify(body))))
              ).pipe(
                Effect.ensuring(Effect.sync(() => openStore(folder, EnvironmentId.make(name)))),
              );
            },
          }),
          Effect.provideContext(services),
        ) as never,
    };
    machines.push(machine);
  }
  return machines;
});

export const captainRecord = (name: string, home?: string): Captain => ({
  name,
  face: "headset",
  role: "Runs releases",
  position: 0,
  ...(home === undefined ? {} : { home }),
});

export const ref = (machine: string, threadId: string) => ({
  environmentId: EnvironmentId.make(machine),
  threadId: ThreadId.make(threadId),
});

export const jobFor = (machine: string, captain: string): CrewJob => ({
  captain: ref(machine, captain),
  state: "open",
});

let commands = 0;
const nextCommand = () => CommandId.make(`captains-test:${++commands}`);

export const createThread = Effect.fn("captains.test.createThread")(function* (
  id: string,
  records: {
    readonly captain?: Captain;
    readonly crew?: CrewJob;
    readonly tags?: ReadonlyArray<string>;
  } = {},
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const threadId = ThreadId.make(id);
  yield* threads.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: nextCommand(),
    threadId,
    projectId,
    title: `Title of ${id}`,
    modelSelection: { instanceId, model: "test-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    ...(records.crew === undefined ? {} : { crew: records.crew }),
    ...(records.tags === undefined ? {} : { tags: records.tags }),
  });
  if (records.captain !== undefined) yield* update(id, { captain: records.captain });
  yield* update(id, { triage: { urgency: "low", importance: "low", stage: "doing" } });
  return threadId;
});

export const update = (id: string, fields: object) =>
  ThreadManagement.ThreadManagementService.pipe(
    Effect.flatMap((threads) =>
      threads.dispatch({
        type: "thread.metadata.update",
        commandId: nextCommand(),
        threadId: ThreadId.make(id),
        ...fields,
      }),
    ),
  );

const storeRun = Effect.fn("captains.test.storeRun")(function* (run: OrchestrationV2Run) {
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      {
        id: EventId.make(`${run.status}:${run.id}:${++commands}`),
        type: "run.updated",
        threadId: run.threadId,
        runId: run.id,
        occurredAt: yield* DateTime.now,
        payload: run,
      },
    ],
  });
  return run;
});

export const runsOf = Effect.fn("captains.test.runsOf")(function* (id: string) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  return (yield* threads.getThreadRecords(ThreadId.make(id), ["runs"])).runs;
});

/** Starts a turn the user typed. */
export const startRun = Effect.fn("captains.test.startRun")(function* (id: string, text: string) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const messageId = MessageId.make(`prompt:${id}:${++commands}`);
  yield* threads.dispatch({
    type: "message.dispatch",
    commandId: nextCommand(),
    threadId: ThreadId.make(id),
    messageId,
    text,
    attachments: [],
    modelSelection: { instanceId, model: "test-model" },
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const run = (yield* runsOf(id)).find((candidate) => candidate.userMessageId === messageId)!;
  return yield* storeRun({ ...run, status: "running", startedAt: run.requestedAt });
});

/** Ends the live turn of a thread with `reply`. */
export const endRun = Effect.fn("captains.test.endRun")(function* (
  id: string,
  reply: string,
  status: OrchestrationV2Run["status"] = "completed",
) {
  const live = (yield* runsOf(id)).find((run) => run.completedAt === null)!;
  yield* TestClock.adjust("1 second");
  const now = yield* DateTime.now;
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      {
        id: EventId.make(`reply:${live.id}`),
        type: "message.updated",
        threadId: live.threadId,
        occurredAt: now,
        payload: {
          id: MessageId.make(`reply:${live.id}`),
          threadId: live.threadId,
          runId: live.id,
          nodeId: null,
          role: "assistant",
          text: reply,
          attachments: [],
          streaming: false,
          createdBy: "agent",
          creationSource: "provider",
          createdAt: now,
          updatedAt: now,
        },
      },
    ],
  });
  return yield* storeRun({
    ...live,
    status,
    startedAt: live.startedAt ?? live.requestedAt,
    completedAt: now,
  });
});

export const turn = (id: string, reply: string) =>
  startRun(id, "Go on").pipe(Effect.andThen(endRun(id, reply)));

/** A round of the server's loop, after what ended has settled; a new `memory` is a new process. */
export const round = (memory = new Map<string, string>()) =>
  TestClock.adjust("2 seconds").pipe(Effect.andThen(crewRound(memory)));

/** What T3 itself told the thread, in order. */
export const told = Effect.fn("captains.test.told")(function* (id: string) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { messages } = yield* threads.getThreadRecords(ThreadId.make(id), ["messages"]);
  return messages.flatMap((message) => (message.creationSource === "server" ? [message.text] : []));
});

export const shellOf = (id: string) =>
  ThreadManagement.ThreadManagementService.pipe(
    Effect.flatMap((threads) => threads.getThreadShell(ThreadId.make(id))),
  );
