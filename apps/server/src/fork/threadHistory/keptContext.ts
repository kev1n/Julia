/**
 * Fork: a thread rebuilt from its kept messages (`keptMessages.ts`) has no provider session to go
 * on in, only a `closed` provider thread, a status the original never writes. Its next run gets the
 * conversation as a handoff, as the original does when a session can not be resumed.
 */
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ContextHandoff from "../../orchestration-v2/ContextHandoffService.ts";
import type { ProjectionStoreV2Shape } from "../../orchestration-v2/ProjectionStore.ts";

export const keptContextHandoff = Effect.fn("fork.keptContextHandoff")(function* (input: {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">;
  readonly providerThread: OrchestrationV2ProviderThread | undefined;
  readonly targetRunId: RunId;
  readonly targetInstanceId: ModelSelection["instanceId"];
  /** Runs before it were cleared (`/clear`) and never reach a provider again. */
  readonly contextBoundary: number;
  readonly createdAt: DateTime.Utc;
  readonly handoffs: ContextHandoff.ContextHandoffServiceV2Shape;
  readonly projections: Pick<
    ProjectionStoreV2Shape,
    "getThreadRecords" | "getForkSourceRunIds" | "getBoundedHandoffItems"
  >;
}) {
  const { projection, providerThread, contextBoundary, projections } = input;
  const runs = projection.runs.filter(
    (run) =>
      run.ordinal >= contextBoundary && run.startedAt !== null && run.status !== "rolled_back",
  );
  if (providerThread?.status !== "closed" || runs.length === 0) return null;
  const { turnItems } = yield* projections.getThreadRecords(projection.thread.id, ["turnItems"], {
    turnItemRunIds: [...(contextBoundary === 0 ? [null] : []), ...runs.map((run) => run.id)],
  });
  const inherited =
    contextBoundary === 0
      ? yield* ContextHandoff.readInheritedHandoffItems(projections, projection.thread)
      : [];
  return yield* input.handoffs.prepareProviderHandoff({
    threadId: projection.thread.id,
    targetRunId: input.targetRunId,
    transferId: null,
    fromProviderThreadIds: [providerThread.id],
    toProviderThreadId: providerThread.id,
    fromProviderInstanceId: providerThread.providerInstanceId,
    toProviderInstanceId: input.targetInstanceId,
    coveredRunOrdinals: { from: runs[0]!.ordinal, to: runs.at(-1)!.ordinal },
    strategy: "full_thread_summary",
    items: [...inherited, ...turnItems],
    runs: projection.runs,
    createdAt: input.createdAt,
  });
});
