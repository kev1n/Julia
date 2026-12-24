/**
 * Fork: a tab that a usage-limit failover moved from Claude to Codex goes back to its Claude
 * selection once a usage reading shows Claude has room again. Only the saved selection changes: no
 * message is sent, so the tab's next turn, whoever starts it, runs on Claude. Run from the
 * UsageLimitRecoveryWorker sweep, and only while failover itself is switched on.
 */
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import {
  accountStanding,
  providerSupportsSelection,
  usableInstances,
} from "@t3tools/shared/accountChoice";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";

/**
 * Twice the 5% at which an account counts as used up (`accountChoice.ts`): a tab sent back with
 * less would soon hit the limit again and open yet another tab.
 */
const RETURN_MIN_LEFT_PERCENT = 10;

const decodeSelection = Schema.decodeUnknownEffect(Schema.fromJsonString(ModelSelection));

/**
 * Whether a usage reading taken after `movedAt` shows room for `selection` on its own instance. Each
 * account behind a hub has a reading of its own, which a refused read leaves old. A reading is judged
 * as of when it was taken: a reset that was still ahead then is not proof, nor is unknown usage.
 */
export function limitIsOver(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
  movedAt: number,
): boolean {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  if (!provider || usableInstances([provider], provider.driver).length === 0) return false;
  if (!providerSupportsSelection(provider, selection)) return false;
  const limits = provider.usageLimits;
  if (!limits || limits.unavailable) return false;
  return (limits.pool?.accounts ?? [limits]).some(({ checkedAt, windows }) => {
    const readAt = checkedAt === undefined ? Number.NaN : Date.parse(checkedAt);
    if (checkedAt === undefined || !(readAt > movedAt)) return false;
    const { tightestLeft } = accountStanding({ checkedAt, windows }, readAt, selection.model);
    return tightestLeft !== null && tightestLeft >= RETURN_MIN_LEFT_PERCENT;
  });
}

/**
 * Failover tabs at rest whose model nobody picked: a turn on another model leaves a run or attempt on
 * it, and any other pick drops `limitReturnTo`. Switching closes the Codex session, so it waits until
 * T3 has let that go, which it does not while a background command or a dev server needs it.
 */
const tabsAtRest = Effect.fn("LimitFailoverReturn.tabsAtRest")(function* (threadId?: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly threadId: string;
    readonly returnTo: string;
    readonly movedAt: string;
  }>`
    SELECT tab.thread_id AS threadId, tab.created_at AS movedAt,
      json_extract(tab.payload_json, '$.limitReturnTo') AS returnTo
    FROM orchestration_v2_projection_threads AS tab
    WHERE tab.thread_id >= 'limit-failover:' AND tab.thread_id < 'limit-failover;'
      AND ${threadId === undefined ? sql`1` : sql`tab.thread_id = ${threadId}`}
      AND tab.deleted_at IS NULL
      AND tab.archived_at IS NULL
      AND json_extract(tab.payload_json, '$.limitReturnTo') IS NOT NULL
      AND json_extract(tab.payload_json, '$.settledOverride') IS NOT 'settled'
      AND json_extract(tab.payload_json, '$.handoff') IS NULL
      AND (
        SELECT last.status FROM orchestration_v2_projection_runs AS last
        WHERE last.thread_id = tab.thread_id
          AND last.status <> 'queued'
          AND NOT (last.status = 'cancelled' AND json_extract(last.payload_json, '$.startedAt') IS NULL)
        ORDER BY (last.completed_at IS NULL) DESC, last.completed_at DESC, last.ordinal DESC,
          last.run_id DESC
        LIMIT 1
      ) = 'completed'
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs AS run
        WHERE run.thread_id = tab.thread_id
          AND (
            run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
            OR json_extract(run.payload_json, '$.modelSelection')
              IS NOT json_extract(tab.payload_json, '$.modelSelection')
          )
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_run_attempts AS attempt
        WHERE attempt.thread_id = tab.thread_id
          AND attempt.provider_instance_id IS NOT tab.provider_instance_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runtime_requests AS request
        WHERE request.thread_id = tab.thread_id AND request.status = 'pending'
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_subagents AS task
        WHERE task.thread_id = tab.thread_id AND task.origin = 'app_owned'
          AND COALESCE(task.completion_delivery_state, '')
            NOT IN ('acknowledged', 'delivered', 'disposed')
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_effect_outbox AS effect
        WHERE effect.thread_id = tab.thread_id AND effect.status IN ('pending', 'running')
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_provider_session_bindings AS binding
        JOIN orchestration_v2_projection_provider_sessions AS session
          ON session.provider_session_id = binding.provider_session_id
        WHERE binding.thread_id = tab.thread_id AND session.status NOT IN ('stopped', 'error')
      )
    ORDER BY tab.thread_id
  `;
});

/** Sends every tab at rest back whose Claude account has room again. */
export const returnTabsToClaude = Effect.fn("LimitFailoverReturn.sweep")(function* (
  readAccounts: Effect.Effect<{
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly eligibleInstanceIds: ReadonlySet<ProviderInstanceId>;
  }>,
  orchestrator: Pick<Orchestrator.OrchestratorV2["Service"], "setModelSelectionIf">,
) {
  const sql = yield* SqlClient.SqlClient;
  const tabs = yield* tabsAtRest();
  if (tabs.length === 0) return;
  const { providers, eligibleInstanceIds } = yield* readAccounts;
  for (const tab of tabs) {
    const threadId = ThreadId.make(tab.threadId);
    yield* Effect.gen(function* () {
      const selection = yield* decodeSelection(tab.returnTo);
      if (!eligibleInstanceIds.has(selection.instanceId)) return;
      if (!limitIsOver(selection, providers, Date.parse(tab.movedAt))) return;
      // Read again under the thread's lock: a message, pick or question may have come in since.
      const stillAtRest = tabsAtRest(threadId).pipe(
        Effect.map(([current]) => current?.returnTo === tab.returnTo),
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.orDie,
      );
      const returned = yield* orchestrator.setModelSelectionIf(
        {
          type: "thread.model-selection.set",
          // A rejected command id stays rejected, so each attempt has its own.
          commandId: CommandId.make(`${threadId}:return:${yield* Clock.currentTimeMillis}`),
          threadId,
          modelSelection: selection,
        },
        stillAtRest,
      );
      if (!returned) return;
      yield* Effect.logInfo("orchestration-v2.limit-failover.returned", {
        threadId,
        instanceId: selection.instanceId,
        model: selection.model,
      });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("orchestration-v2.limit-failover.return-failed", { threadId, cause }),
      ),
    );
  }
});
