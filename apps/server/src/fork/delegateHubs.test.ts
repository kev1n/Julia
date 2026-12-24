import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ProviderThreadId,
  RunAttemptId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { type ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { type UsageLimitSourceSnapshot } from "@t3tools/contracts/providerUsageLimits";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { withLinkedUsage } from "@t3tools/shared/accountChoice";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as DelegateLaunches from "../orchestration-v2/DelegateLaunches.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";

const MODEL = "claude-opus-5-6";

it.effect(
  "a delegate held on an unattended machine starts once the hub its instance is linked to has room",
  () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("claudeAgent");
      const driver = ProviderDriverKind.make("claudeAgent");
      const sourceId = UsageLimitSourceId.make("pool");
      const provider: ServerProvider = {
        instanceId,
        driver,
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        // The turns go to a proxy on this machine, which is not the address the hub is read at.
        auth: { status: "authenticated", type: "customEndpoint", endpoint: "http://127.0.0.1:1" },
        checkedAt: DateTime.formatIso(yield* DateTime.now),
        models: [],
        slashCommands: [],
        skills: [],
      };
      const instance = {
        instanceId,
        driverKind: driver,
        snapshot: { getSnapshot: Effect.succeed(provider) },
      } as unknown as ProviderInstance;

      const failedAt = yield* DateTime.now;
      const reset = DateTime.formatIso(DateTime.add(failedAt, { hours: 15 }));
      const usedPercent = yield* Ref.make(100);
      const reads = yield* Ref.make(0);
      const snapshots = yield* Ref.make<ReadonlyArray<UsageLimitSourceSnapshot>>([]);
      const changes = yield* PubSub.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();
      // Only an asked-for read brings a new reading: nobody has T3 open.
      const refresh = Effect.gen(function* () {
        const checkedAt = DateTime.formatIso(yield* DateTime.now);
        const next: ReadonlyArray<UsageLimitSourceSnapshot> = [
          {
            id: sourceId,
            kind: "cliproxy",
            label: "pool",
            origin: "http://hub.test",
            checkedAt,
            accounts: [
              {
                id: "account",
                driver,
                models: [MODEL],
                usageLimits: {
                  checkedAt,
                  windows: [
                    {
                      id: "five_hour",
                      kind: "session",
                      label: "Session",
                      usedPercent: yield* Ref.get(usedPercent),
                      resetsAt: reset,
                    },
                    // Neither keeps Opus waiting: extra spending beyond the plan, another model.
                    {
                      id: "monthly_spend",
                      kind: "monthly",
                      label: "Monthly spend",
                      usedPercent: 100,
                    },
                    {
                      id: "hub_cooldown:model:claude-sonnet-5-5",
                      kind: "other",
                      label: "Routing cooldown",
                      usedPercent: 100,
                      resetsAt: reset,
                      modelScope: "claude-sonnet-5-5",
                    },
                  ],
                },
              },
            ],
          },
        ];
        yield* Ref.update(reads, (count) => count + 1);
        yield* Ref.set(snapshots, next);
        yield* PubSub.publish(changes, next);
      });

      const layer = DelegateLaunches.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.effect(
              ProviderInstanceRegistry.ProviderInstanceRegistry,
              Effect.map(PubSub.unbounded<void>(), (instanceChanges) =>
                ProviderInstanceRegistry.ProviderInstanceRegistry.of({
                  getInstance: () => Effect.succeed(instance),
                  listInstances: Effect.succeed([instance]),
                  listUnavailable: Effect.succeed([]),
                  streamChanges: Stream.fromPubSub(instanceChanges),
                  subscribeChanges: PubSub.subscribe(instanceChanges),
                }),
              ),
            ),
            Layer.succeed(ProviderRegistry.ProviderRegistry, {
              getProviders: Effect.map(Ref.get(snapshots), (current) =>
                withLinkedUsage(
                  [provider],
                  { [instanceId]: { usageLimitSourceId: sourceId } },
                  current,
                ),
              ),
              streamChanges: Stream.never,
            } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
            Layer.succeed(
              UsageLimitSources.UsageLimitSources,
              UsageLimitSources.UsageLimitSources.of({
                current: Ref.get(snapshots),
                streamChanges: Stream.fromPubSub(changes),
                refresh,
                consumeResetCredit: () => Effect.die("unused"),
              }),
            ),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const launches = yield* DelegateLaunches.DelegateLaunches;
        yield* launches.observe(
          instanceId,
          {
            id: TurnItemId.make("claude-limit"),
            providerThreadId: ProviderThreadId.make("provider-thread"),
            startedAt: failedAt,
            updatedAt: failedAt,
            status: "failed",
            failure: {
              class: "usage_limit",
              code: "api_error_429",
              message: "Claude API rate limit reached. Try again later.",
              retryable: false,
              resetAt: reset,
            },
          },
          {
            timedRetries: new Map(),
            model: MODEL,
            modelCooldown: { model: MODEL, resetAt: reset },
          },
        );
        yield* TestClock.adjust("20 minutes");
        assert.strictEqual(yield* Ref.get(reads), 0, "no delegate waits, so the hub is left alone");

        const delegate = yield* launches
          .acquire(
            instanceId,
            ThreadId.make("parent"),
            RunAttemptId.make("held"),
            { capacity: 1, release: Effect.void },
            MODEL,
          )
          .pipe(
            Effect.flatMap((admission) => admission.valid),
            Effect.scoped,
            Effect.forkScoped,
          );
        yield* TestClock.adjust("10 minutes");
        assert.strictEqual(yield* Ref.get(reads), 2);
        assert.isUndefined(delegate.pollUnsafe(), "every account is still used up");

        yield* Ref.set(usedPercent, 20);
        yield* TestClock.adjust("6 minutes");
        assert.isDefined(delegate.pollUnsafe());
        assert.isTrue(yield* Fiber.join(delegate));
      }).pipe(Effect.provide(layer));
    }),
);
