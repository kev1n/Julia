import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type ServerProvider } from "@t3tools/contracts/server";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderContinuationService from "./ProviderContinuationService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

// Fork: delegated-completion wakes for parents a usage limit moved or stopped.

const threadId = ThreadId.make("thread-provider-continuation");
const providerThreadId = ProviderThreadId.make("provider-thread-continuation");
const driver = ProviderDriverKind.make("continuation-test");
const parentRunId = RunId.make("run-provider-continuation-parent");
const delegatedMessageId = MessageId.make("message-provider-continuation-delegated");
const projection = {
  thread: { archivedAt: null, deletedAt: null },
  messages: [],
  runs: [],
  turnItems: [],
} as unknown as OrchestrationV2ThreadProjection;

const request = (): ProviderContinuationRequests.ProviderContinuationRequest => ({
  threadId,
  providerThreadId,
  driver,
  detail: null,
});

const delegatedProjection = () =>
  ({
    ...projection,
    runs: [
      {
        id: parentRunId,
        delegatedCompletion: {
          disposition: "open",
          nextGeneration: 2,
          delivery: {
            generation: 1,
            messageId: delegatedMessageId,
            taskIds: ["node-provider-continuation-first", "node-provider-continuation-second"],
          },
        },
      },
    ],
  }) as unknown as OrchestrationV2ThreadProjection;

function layerTest(input: {
  readonly dispatched: Queue.Queue<unknown>;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly getThreadRecords: () => Effect.Effect<OrchestrationV2ThreadProjection>;
}) {
  const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadRecords: input.getThreadRecords,
    dispatch: (command) => Queue.offer(input.dispatched, command).pipe(Effect.as({} as never)),
  });
  const layerWorker = ProviderContinuationService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        ProviderContinuationRequests.layer,
        layerThreads,
        Layer.mock(EffectOutbox.EffectOutboxV2)({ awaitRestartContinuations: () => Effect.void }),
        Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed(input.providers ?? []) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () =>
            Effect.succeed((input.providers ?? []).map((provider) => provider.instanceId)),
        }),
      ),
    ),
  );
  return Layer.merge(ProviderContinuationRequests.layer, layerWorker);
}

describe("ProviderContinuationService (fork)", () => {
  it.effect("drops an old parent's result wake after that run continued in another thread", () =>
    Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const cleared = yield* Deferred.make<void>();
      const original = delegatedProjection();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer({
          ...request(),
          delivery: "message_text",
          delegatedCompletion: { parentRunId, generation: 1, messageId: delegatedMessageId },
          clearIfCurrent: () => Deferred.succeed(cleared, undefined),
        });
        yield* Deferred.await(cleared);
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () =>
              Effect.succeed({
                ...original,
                thread: {
                  ...original.thread,
                  limitRecovery: {
                    runId: parentRunId,
                    resetAt: "2099-01-01T00:00:00Z",
                    autoResume: false,
                    continuedIn: ThreadId.make("replacement-parent"),
                  },
                },
              }),
          }),
        ),
        Effect.scoped,
      );
    }),
  );

  it.effect(
    "a limited parent receives its task result in the same thread on a compatible account",
    () =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const instanceA = ProviderInstanceId.make("limited-parent");
        const instanceB = ProviderInstanceId.make("healthy-parent");
        const selection = { instanceId: instanceA, model: "gpt-6-astra" };
        const original = delegatedProjection();
        const parent = {
          ...original,
          thread: { ...original.thread, id: threadId, modelSelection: selection },
          runs: [
            {
              ...original.runs[0]!,
              status: "failed",
              ordinal: 1,
              rootNodeId: NodeId.make("parent-root"),
              startedAt: now,
              completedAt: now,
              providerInstanceId: instanceA,
              modelSelection: selection,
            },
          ],
          turnItems: [
            {
              type: "error",
              nodeId: NodeId.make("parent-root"),
              runId: parentRunId,
              status: "failed",
              updatedAt: now,
              failure: {
                class: "usage_limit",
                message: "Session exhausted",
                code: "blocking_limit",
              },
            },
          ],
        } as unknown as OrchestrationV2ThreadProjection;
        const providers: ServerProvider[] = [instanceA, instanceB].map((instanceId) => ({
          instanceId,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: DateTime.formatIso(now),
          models: [
            { slug: selection.model, name: selection.model, isCustom: false, capabilities: null },
          ],
          slashCommands: [],
          skills: [],
        }));
        const dispatched = yield* Queue.unbounded<unknown>();
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({
            threadId,
            providerThreadId,
            driver,
            detail: null,
            delivery: "message_text",
            delegatedCompletion: { parentRunId, generation: 1, messageId: delegatedMessageId },
          });
          const command = (yield* Queue.take(dispatched)) as {
            threadId: ThreadId;
            modelSelection: typeof selection;
          };
          assert.equal(command.threadId, threadId);
          assert.deepEqual(command.modelSelection, { ...selection, instanceId: instanceB });
        }).pipe(
          Effect.provide(
            layerTest({ dispatched, providers, getThreadRecords: () => Effect.succeed(parent) }),
          ),
          Effect.scoped,
        );
      }),
  );
});
