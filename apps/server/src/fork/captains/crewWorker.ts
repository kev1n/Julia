/**
 * Fork: the one loop behind captains. Each round reads the crew threads here, reports the runs that
 * ended, wakes the jobs whose wait is over and hands captains their reports. Events only start a
 * round early, so what a restart or an unreachable machine cut off is done by the next one.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the folder of the server's own files
import * as NodePath from "node:path";

import { type OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as KeepAwake from "../../background/KeepAwake.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";
import { AwayMachines } from "./crewFleet.ts";
import { deliverReports } from "./crewInbox.ts";
import { tellCrews } from "./crewMoves.ts";
import { type CrewShell, GATHER_MS, reportEndedRuns } from "./crewReports.ts";
import { crewSignal, wakeCrewWorker } from "./crewSignal.ts";
import { openStore } from "./crewStore.ts";
import { wakeWaitingJobs } from "./crewWaits.ts";

/** As often as fleet results are offered again (`remoteTasks.ts`). */
const RETRY_EVERY = "30 seconds";

/** Archived ones too: a thread may be archived before its last run was reported. */
const crewHere = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly threadId: string }>`
    SELECT thread_id AS threadId FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL AND json_extract(payload_json, '$.crew.state') IS NOT NULL
  `.pipe(NodeSqliteClient.readOnly);
  if (rows.length === 0) return [];
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shells = yield* threads.getShellSnapshot({
    threadIds: rows.map(({ threadId }) => ThreadId.make(threadId)),
  });
  return [...shells.threads, ...shells.archivedThreads].filter(
    (shell): shell is CrewShell => shell.crew != null,
  );
});

export const crewRound = Effect.fn("captains.round")(
  function* (settled: Map<string, string>) {
    const crew = yield* crewHere;
    yield* reportEndedRuns(crew, settled);
    yield* wakeWaitingJobs(crew);
    yield* deliverReports;
    yield* tellCrews;
  },
  Effect.provideServiceEffect(
    AwayMachines,
    Effect.sync(() => new Set<string>()),
  ),
);

const startsRound = (event: OrchestrationV2DomainEvent) =>
  (event.type === "run.updated" && ThreadManagement.isTerminalRunStatus(event.payload.status)) ||
  (event.type === "thread.metadata-updated" && event.payload.crew != null);

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const { environmentIdPath } = yield* ServerConfig.ServerConfig;
    const { getEnvironmentId } = yield* ServerEnvironment.ServerEnvironment;
    openStore(NodePath.dirname(environmentIdPath), yield* getEnvironmentId);
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* forkParked(
      orchestrator.streamDomainEvents.pipe(
        // A failed subscription resubscribes, as KeepAwake's does.
        Stream.tapCause((cause) => Effect.logWarning("fork.captains.stream-failed", { cause })),
        Stream.retry(KeepAwake.backoff),
        Stream.filter(startsRound),
        Stream.runForEach(() => wakeCrewWorker),
        Effect.ignore,
      ),
    );
    yield* forkParked(
      crewRound(new Map()).pipe(
        Effect.catchCause((cause) => Effect.logWarning("fork.captains.round-failed", { cause })),
        Effect.andThen(Queue.take(crewSignal).pipe(Effect.timeoutOption(RETRY_EVERY))),
        Effect.andThen(Effect.sleep(GATHER_MS)),
        Effect.forever,
      ),
    );
  }),
);
