/**
 * Fork: the local half of offloading. Every row of a thread moves except its thread row, messages,
 * runs, runless root-turn nodes (lists need status) and provider sessions. Rows, not events: the
 * original prunes its event log to about a day (`ProjectionMaintenance`). Restore replays each row
 * as a new event through current code, so a schema change while away strands nothing.
 */
import { OrchestrationV2DomainEventJson } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeZlib from "node:zlib";

import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { threadHasQueuedTurnStart } from "../../orchestration-v2/ThreadSettlementService.ts";
import { KEPT_MESSAGES_NOTICE, keptMessageEvents, type TimelinePlace } from "./keptMessages.ts";

/** Event types that move, with the projection table and key each one writes. */
const MOVED_EVENTS: Record<string, { table: string; key: string } | null> = {
  "run-attempt.created": { table: "run_attempts", key: "attempt_id" },
  "run-attempt.updated": { table: "run_attempts", key: "attempt_id" },
  "node.updated": { table: "nodes", key: "node_id" },
  "subagent.updated": { table: "subagents", key: "subagent_id" },
  "provider-thread.updated": { table: "provider_threads", key: "provider_thread_id" },
  "provider-turn.updated": { table: "provider_turns", key: "provider_turn_id" },
  "runtime-request.updated": { table: "runtime_requests", key: "runtime_request_id" },
  "turn-item.updated": { table: "turn_items", key: "turn_item_id" },
  "plan.updated": { table: "plans", key: "plan_id" },
  "checkpoint-scope.created": { table: "checkpoint_scopes", key: "scope_id" },
  "checkpoint.captured": { table: "checkpoints", key: "checkpoint_id" },
  "checkpoint.rollback-requested": null,
  "context-handoff.updated": { table: "context_handoffs", key: "context_handoff_id" },
};
/** Context transfers belong to the thread they were sent to. */
const TRANSFER_EVENTS = ["context-transfer.created", "context-transfer.updated"];
/** Moved before 2026-10-14; `repairRuns` puts them back for those threads. */
const RUN_EVENTS = ["run.created", "run.updated", "run.background-work-cancelled"];
const isListedNode = (row: Pick<EventRow, "event_type" | "payload_json">) => {
  if (row.event_type !== "node.updated") return false;
  const node = JSON.parse(row.payload_json) as { kind?: string; runId?: string | null };
  return node.kind === "root_turn" && node.runId == null;
};
const LISTED_NODE_EVENT = `(
  event_type = 'node.updated'
  AND json_extract(payload_json, '$.kind') = 'root_turn'
  AND json_extract(payload_json, '$.runId') IS NULL
)`;
const KEPT_EVENTS = [
  "message.updated",
  ...RUN_EVENTS,
  "provider-session.attached",
  "provider-session.updated",
  "provider-session.detached",
];
export const MOVED_EVENT_TYPES = [...Object.keys(MOVED_EVENTS), ...TRANSFER_EVENTS];
const MOVED_TABLES = [
  ...new Set(Object.values(MOVED_EVENTS).flatMap((target) => (target ? [target.table] : []))),
];
/** Each moved table, with an event type whose payload is a whole row. */
const MOVED_ROWS = [
  ...MOVED_TABLES.map((table) => {
    const [eventType, target] = Object.entries(MOVED_EVENTS).findLast(
      ([, target]) => target?.table === table,
    )!;
    return { table, key: target!.key, owner: "thread_id", eventType };
  }),
  {
    table: "context_transfers",
    key: "context_transfer_id",
    owner: "target_thread_id",
    eventType: "context-transfer.updated",
  },
];

const ACTIVE_RUN = ["preparing", "queued", "starting", "running", "waiting"];
/** The id of the row an event writes. */
const rowIdOf = (payloadJson: string) => (JSON.parse(payloadJson) as { readonly id: string }).id;
/** Points a put-back event's stored-prompt reference at its anchor's new sequence. */
const withMovedPrompt = (payloadJson: string, sequences: ReadonlyMap<number, number>) => {
  const payload = JSON.parse(payloadJson) as { promptSequence?: unknown };
  const moved =
    typeof payload.promptSequence === "number" ? sequences.get(payload.promptSequence) : undefined;
  return moved === undefined ? payloadJson : JSON.stringify({ ...payload, promptSequence: moved });
};
/** How long a settled or archived thread keeps its history on disk before it may move. */
export const OFFLOAD_GRACE_MS = 60 * 60 * 1000;

interface EventRow {
  readonly sequence: number;
  readonly event_id: string;
  readonly aggregate_kind: string;
  readonly stream_id: string;
  readonly stream_version: number;
  readonly event_type: string;
  readonly occurred_at: string;
  readonly command_id: string | null;
  readonly causation_event_id: string | null;
  readonly correlation_id: string | null;
  readonly actor_kind: string;
  readonly payload_json: string;
  readonly metadata_json: string;
  readonly application_event_version: number;
}

/** An event this fork writes: `cleanup` restores a record without moving the activity time. */
const newEventRow = (
  row: Pick<EventRow, "event_id" | "stream_id" | "event_type" | "occurred_at" | "payload_json">,
): EventRow => ({
  ...row,
  sequence: 0,
  aggregate_kind: "thread",
  stream_version: 0,
  command_id: null,
  causation_event_id: null,
  correlation_id: null,
  actor_kind: "server",
  metadata_json: JSON.stringify({ cleanup: true }),
  application_event_version: 2,
});
const encodeEvent = Schema.encodeEffect(OrchestrationV2DomainEventJson);
const decodeEvent = Schema.decodeUnknownEffect(OrchestrationV2DomainEventJson);
const parsePayload = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export interface HistoryBundle {
  /** 1 (until 2026-12-21): the logged events, so rows older than the log are missing. 2: every row. */
  readonly format: 1 | 2;
  readonly threadId: string;
  readonly events: ReadonlyArray<EventRow>;
  readonly positions: ReadonlyArray<TimelinePlace>;
}

export interface OffloadedRecord {
  readonly threadId: ThreadId;
  readonly blobName: string;
  readonly sha256: string;
  readonly eventCount: number;
  readonly lastSequence: number;
  readonly localBytes: number;
  readonly blobBytes: number;
  readonly offloadedAt: string;
  readonly expiredAt: string | null;
}

export const encodeBundle = (bundle: HistoryBundle) => NodeZlib.gzipSync(JSON.stringify(bundle));
export const decodeBundle = (bytes: Uint8Array) =>
  JSON.parse(NodeZlib.gunzipSync(bytes).toString("utf8")) as HistoryBundle;

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const eventStore = yield* EventStore.EventStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_thread_history (
      thread_id TEXT PRIMARY KEY,
      blob_name TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      event_count INTEGER NOT NULL,
      last_sequence INTEGER NOT NULL,
      local_bytes INTEGER NOT NULL,
      blob_bytes INTEGER NOT NULL,
      offloaded_at TEXT NOT NULL,
      expired_at TEXT,
      -- The settle (or archive) the history left under. A read brings it back
      -- without unsettling, so it moves again only after the next settle.
      settled_mark TEXT NOT NULL,
      restored_at TEXT
    )
  `;
  // 1 once the events lists read are local (see RUN_EVENTS and isListedNode).
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(fork_thread_history)`;
  if (!columns.some((column) => column.name === "runs_local")) {
    yield* sql`ALTER TABLE fork_thread_history ADD COLUMN runs_local INTEGER`;
  }

  const toRecord = (row: Record<string, unknown>): OffloadedRecord => ({
    threadId: ThreadId.make(String(row.thread_id)),
    blobName: String(row.blob_name),
    sha256: String(row.sha256),
    eventCount: Number(row.event_count),
    lastSequence: Number(row.last_sequence),
    localBytes: Number(row.local_bytes),
    blobBytes: Number(row.blob_bytes),
    offloadedAt: String(row.offloaded_at),
    expiredAt: row.expired_at === null ? null : String(row.expired_at),
  });

  /** What identifies one settle or archive of a thread. */
  const settledMark = sql`
    COALESCE(json_extract(threads.payload_json, '$.settledAt'), '') || '|' ||
    COALESCE(threads.archived_at, '')
  `;

  const records = sql<Record<string, unknown>>`
    SELECT * FROM fork_thread_history WHERE restored_at IS NULL
  `.pipe(Effect.map((rows) => rows.map(toRecord)));

  const record = (threadId: ThreadId) =>
    sql<Record<string, unknown>>`
      SELECT * FROM fork_thread_history WHERE thread_id = ${threadId} AND restored_at IS NULL
    `.pipe(Effect.map((rows) => (rows[0] === undefined ? null : toRecord(rows[0]))));

  const movedEventsWhere = (threadId: ThreadId) => sql`
    stream_id = ${threadId}
    AND aggregate_kind = 'thread'
    AND application_event_version = 2
    AND event_type IN ${sql.in(MOVED_EVENT_TYPES)}
    AND NOT ${sql.literal(LISTED_NODE_EVENT)}
  `;

  /** Settled or archived threads, quiet for the grace period, with history still on this disk. */
  const candidates = (nowMs: number) =>
    sql<{ readonly thread_id: string }>`
    SELECT threads.thread_id
    FROM orchestration_v2_projection_threads AS threads
    WHERE threads.deleted_at IS NULL
      AND (json_extract(threads.payload_json, '$.settledOverride') = 'settled'
        OR threads.archived_at IS NOT NULL)
      AND max(
        COALESCE(json_extract(threads.payload_json, '$.settledAt'), ''),
        COALESCE(threads.archived_at, '')
      ) <= ${DateTime.formatIso(DateTime.makeUnsafe(nowMs - OFFLOAD_GRACE_MS))}
      AND NOT EXISTS (
        SELECT 1 FROM fork_thread_history AS history
        WHERE history.thread_id = threads.thread_id
          AND (history.restored_at IS NULL OR history.settled_mark = ${settledMark})
      )
      AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items AS items
        WHERE items.thread_id = threads.thread_id
      )
    ORDER BY threads.updated_at ASC
  `.pipe(Effect.map((rows) => rows.map((row) => ThreadId.make(row.thread_id))));

  /**
   * Why this thread's history must stay local now, or null when it may move.
   * Runs inside the offload transaction too, so nothing can start between the
   * check and the delete.
   */
  const refusal = Effect.fn("ThreadHistoryStore.refusal")(function* (threadId: ThreadId) {
    const shell = yield* projections.getThreadShell(threadId);
    if (shell === null || shell.deletedAt !== null) return "deleted";
    if (shell.settledOverride !== "settled" && shell.archivedAt === null) return "not settled";
    const settledMs = Math.max(
      ...[shell.settledAt, shell.archivedAt].flatMap((value) =>
        value == null ? [] : [DateTime.toEpochMillis(value)],
      ),
    );
    if ((yield* Clock.currentTimeMillis) - settledMs < OFFLOAD_GRACE_MS)
      return "settled less than an hour ago";
    if (shell.activeRunId !== null) return "a turn is running";
    if (shell.pendingRuntimeRequest !== null) return "a request is waiting for an answer";
    if ((shell.pendingBackgroundTasks ?? []).length > 0) return "background work is pending";
    if (threadHasQueuedTurnStart(shell, yield* Clock.currentTimeMillis))
      return "a message is waiting to start";
    if (shell.limitRecovery?.autoResume === true) return "a usage-limit resume is scheduled";
    const [blocking] = yield* sql<{ readonly reason: string }>`
      SELECT 'a turn is running or queued' AS reason FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} AND status IN ${sql.in(ACTIVE_RUN)}
      UNION ALL
      SELECT 'a request is waiting for an answer' FROM orchestration_v2_projection_runtime_requests
        WHERE thread_id = ${threadId} AND status = 'pending'
      UNION ALL
      SELECT 'a secret request is waiting' FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId} AND type = 'secret_request' AND status = 'waiting'
      UNION ALL
      SELECT 'effects are pending' FROM orchestration_v2_effect_outbox
        WHERE thread_id = ${threadId} AND status IN ('pending', 'running')
      UNION ALL
      SELECT 'it has an event type this fork does not know: ' || event_type
        FROM orchestration_events
        WHERE stream_id = ${threadId} AND aggregate_kind = 'thread'
          AND event_type NOT LIKE 'thread.%'
          AND event_type NOT IN ${sql.in([...MOVED_EVENT_TYPES, ...KEPT_EVENTS])}
      LIMIT 1
    `;
    if (blocking !== undefined) return blocking.reason;
    // A fork reads its source's rows live, so a source moves only once every
    // thread forked from it, at any depth, is settled or archived too.
    const [liveFork] = yield* sql<{ readonly thread_id: string }>`
      WITH RECURSIVE forks(thread_id) AS (
        SELECT thread_id FROM orchestration_v2_projection_threads
          WHERE json_extract(payload_json, '$.forkedFrom.threadId') = ${threadId}
        UNION
        SELECT child.thread_id FROM orchestration_v2_projection_threads AS child
          JOIN forks ON json_extract(child.payload_json, '$.forkedFrom.threadId') = forks.thread_id
      )
      SELECT threads.thread_id FROM forks
      JOIN orchestration_v2_projection_threads AS threads USING (thread_id)
      WHERE threads.deleted_at IS NULL
        AND json_extract(threads.payload_json, '$.settledOverride') IS NOT 'settled'
        AND threads.archived_at IS NULL
      LIMIT 1
    `;
    if (liveFork !== undefined) return "a thread forked from it is still open";
    return null;
  });

  /** The rows of one table that move: what is bundled is exactly what is deleted. */
  const movedRowsOf = ({ table, owner }: (typeof MOVED_ROWS)[number], threadId: ThreadId) => sql`
    FROM ${sql(`orchestration_v2_projection_${table}`)} WHERE ${sql(owner)} = ${threadId}
    ${table === "nodes" ? sql`AND NOT (kind = 'root_turn' AND run_id IS NULL)` : sql``}
  `;

  /** The moved part of a thread, as it is now: one event per row, and the timeline places. */
  const collect = Effect.fn("ThreadHistoryStore.collect")(function* (threadId: ThreadId) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const events: Array<EventRow> = [];
    for (const moved of MOVED_ROWS) {
      const rows = yield* sql<{ readonly id: string; readonly payload_json: string }>`
        SELECT ${sql(moved.key)} AS id, payload_json ${movedRowsOf(moved, threadId)} ORDER BY rowid
      `;
      for (const row of rows) {
        events.push(
          newEventRow({
            event_id: `event:history:${threadId}:${moved.table}:${row.id}`,
            stream_id: threadId,
            event_type: moved.eventType,
            occurred_at: now,
            payload_json: row.payload_json,
          }),
        );
      }
    }
    const positions = yield* sql<TimelinePlace>`
      SELECT turn_item_id, ordinal FROM orchestration_v2_turn_item_positions
      WHERE thread_id = ${threadId} ORDER BY ordinal
    `;
    return { format: 2, threadId, events, positions } satisfies HistoryBundle;
  });

  /** Fails unless a restore can read every row back as the event it replays. */
  const checkReplay = Effect.fn("ThreadHistoryStore.checkReplay")(function* (
    bundle: HistoryBundle,
  ) {
    for (const row of bundle.events) {
      yield* decodeEvent({
        id: row.event_id,
        threadId: row.stream_id,
        type: row.event_type,
        occurredAt: row.occurred_at,
        payload: yield* parsePayload(row.payload_json),
      });
    }
  });

  /** Whether the stored copy holds exactly the rows that are here now. */
  const holdsAll = Effect.fn("historyStore.holdsAll")(function* (
    threadId: ThreadId,
    stored: HistoryBundle,
  ) {
    const here = yield* collect(threadId);
    const rows = new Map(stored.events.map((row) => [row.event_id, row.payload_json]));
    const places = new Map(stored.positions.map((place) => [place.turn_item_id, place.ordinal]));
    return (
      here.events.length === rows.size &&
      here.events.every((row) => rows.get(row.event_id) === row.payload_json) &&
      here.positions.length === places.size &&
      here.positions.every((place) => places.get(place.turn_item_id) === place.ordinal)
    );
  });

  const deleteMovedRows = Effect.fn("historyStore.deleteMovedRows")(function* (threadId: ThreadId) {
    for (const moved of MOVED_ROWS) yield* sql`DELETE ${movedRowsOf(moved, threadId)}`;
    yield* sql`DELETE FROM orchestration_v2_turn_item_positions WHERE thread_id = ${threadId}`;
  });

  /**
   * Drops the moved part locally. Returns false (and changes nothing) unless `stored`, the copy read
   * back from the store, holds every row that is here now.
   */
  const removeLocal = Effect.fn("ThreadHistoryStore.removeLocal")(function* (input: {
    readonly threadId: ThreadId;
    readonly stored: HistoryBundle;
    readonly blobName: string;
    readonly sha256: string;
    readonly localBytes: number;
    readonly blobBytes: number;
  }) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        if ((yield* refusal(input.threadId)) !== null) return false;
        if (!(yield* holdsAll(input.threadId, input.stored))) return false;
        yield* sql`
          INSERT OR REPLACE INTO fork_thread_history (
            thread_id, blob_name, sha256, event_count, last_sequence, local_bytes, blob_bytes,
            offloaded_at, expired_at, settled_mark, restored_at, runs_local
          )
          SELECT
            ${input.threadId}, ${input.blobName}, ${input.sha256}, ${input.stored.events.length},
            (
              SELECT COALESCE(max(sequence), 0) FROM orchestration_events
              WHERE ${movedEventsWhere(input.threadId)}
            ),
            ${input.localBytes}, ${input.blobBytes},
            ${DateTime.formatIso(yield* DateTime.now)}, NULL, ${settledMark}, NULL, 1
          FROM orchestration_v2_projection_threads AS threads
          WHERE threads.thread_id = ${input.threadId}
        `;
        yield* sql`DELETE FROM orchestration_events WHERE ${movedEventsWhere(input.threadId)}`;
        yield* deleteMovedRows(input.threadId);
        return true;
      }),
    );
  });

  /**
   * Inserts bundled events this machine does not have and projects them,
   * leaving the thread row as it was. Inside the caller's transaction.
   */
  const putBack = Effect.fn("historyStore.putBack")(function* (
    threadId: ThreadId,
    events: ReadonlyArray<EventRow>,
    positions: HistoryBundle["positions"],
  ) {
    const [threadRow] = yield* sql<Record<string, unknown>>`
        SELECT * FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
      `;
    const [before] = yield* sql<{ readonly last: number | null }>`
        SELECT max(sequence) AS last FROM orchestration_events
      `;
    // Format 1 holds logged events. appendAgentEvents stores a subagent prompt once there and
    // points later events at it by sequence; put back, every event gets a new sequence.
    const sequences = new Map<number, number>();
    for (const row of events) {
      const payloadJson = withMovedPrompt(row.payload_json, sequences);
      // Ids are not always unique per thread (an external task bridge reuses message ids, and a
      // subagent's tool call can have a place in its parent). None of this thread's rows are here
      // now, so a row that is belongs to another thread, and stays there.
      const target = MOVED_EVENTS[row.event_type];
      if (target) {
        const [taken] = yield* sql`
          SELECT 1 FROM ${sql(`orchestration_v2_projection_${target.table}`)}
          WHERE ${sql(target.key)} = ${rowIdOf(payloadJson)}
        `;
        if (taken !== undefined) continue;
      }
      yield* sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
            command_id, causation_event_id, correlation_id, actor_kind, payload_json,
            metadata_json, application_event_version
          )
          SELECT
            ${row.event_id}, ${row.aggregate_kind}, ${row.stream_id},
            (SELECT COALESCE(MAX(stream_version) + 1, 0) FROM orchestration_events
              WHERE aggregate_kind = ${row.aggregate_kind} AND stream_id = ${row.stream_id}),
            ${row.event_type}, ${row.occurred_at}, ${row.command_id},
            ${row.causation_event_id}, ${row.correlation_id}, ${row.actor_kind},
            ${payloadJson}, ${row.metadata_json}, ${row.application_event_version}
          WHERE NOT EXISTS (SELECT 1 FROM orchestration_events WHERE event_id = ${row.event_id})
        `;
      const [stored] = yield* sql<{ readonly sequence: number }>`
          SELECT sequence FROM orchestration_events WHERE event_id = ${row.event_id}
        `;
      if (stored !== undefined) sequences.set(row.sequence, stored.sequence);
    }
    for (const position of positions) {
      yield* sql`
          INSERT INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal)
          VALUES (${threadId}, ${position.turn_item_id}, ${position.ordinal})
        `;
    }
    const restored = yield* eventStore
      .read({ threadId, afterSequence: before?.last ?? 0 })
      .pipe(Stream.runCollect);
    for (const stored of restored) yield* projections.apply(stored.event);
    if (threadRow !== undefined) {
      yield* sql`
          UPDATE orchestration_v2_projection_threads SET ${sql.update(threadRow, ["thread_id"])}
          WHERE thread_id = ${threadId}
        `;
    }
    const last = Array.from(restored).at(-1)?.sequence;
    if (last !== undefined) {
      yield* sql`
          UPDATE orchestration_v2_projection_metadata SET last_sequence = ${last}
          WHERE projection_name = 'thread-projections' AND last_sequence < ${last}
        `;
    }
  });

  /** Shows the kept messages that have no timeline row, and says what else is missing. */
  const showKeptMessages = Effect.fn("historyStore.showKeptMessages")(function* (
    threadId: ThreadId,
    blobGone: boolean,
  ) {
    const places = yield* sql<TimelinePlace & { readonly shown: number }>`
      SELECT turn_item_id, ordinal, EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items AS items
        WHERE items.turn_item_id = places.turn_item_id
      ) AS shown
      FROM orchestration_v2_turn_item_positions AS places
      WHERE thread_id = ${threadId} ORDER BY ordinal
    `;
    if (!blobGone && places.every((place) => place.shown === 1)) return;
    const { thread, runs, messages } = yield* projections.getThreadRecords(threadId, [
      "runs",
      "messages",
    ]);
    // A row another thread owns by now stays that thread's.
    const gone = yield* sql<{ readonly id: string; readonly driver: string | null }>`
      SELECT DISTINCT provider_thread_id AS id, (
        SELECT driver FROM orchestration_v2_projection_provider_sessions AS sessions
        WHERE sessions.provider_instance_id = runs.provider_instance_id AND driver IS NOT NULL
        LIMIT 1
      ) AS driver
      FROM orchestration_v2_projection_runs AS runs
      WHERE thread_id = ${threadId} AND provider_thread_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_provider_threads AS provider_threads
        WHERE provider_threads.provider_thread_id = runs.provider_thread_id
      )
    `;
    const kept = keptMessageEvents({
      thread,
      runs,
      messages,
      places: places.map((place) => ({ ...place, shown: place.shown === 1 })),
      drivers: new Map(
        gone.flatMap(({ id, driver }) =>
          driver === null ? [] : [[ProviderThreadId.make(id), ProviderDriverKind.make(driver)]],
        ),
      ),
    });
    const events = yield* Effect.forEach(kept.events, (event) =>
      Effect.map(encodeEvent(event), (encoded) =>
        newEventRow({
          event_id: encoded.id,
          stream_id: encoded.threadId,
          event_type: encoded.type,
          occurred_at: encoded.occurredAt,
          payload_json: JSON.stringify(encoded.payload),
        }),
      ),
    );
    yield* putBack(threadId, events, kept.places);
  });

  /** Threads here again since before 2026-12-21, from a blob that lacked rows, without the notice. */
  const cutThreads = sql<{ readonly thread_id: string }>`
    SELECT thread_id FROM fork_thread_history AS history
    WHERE restored_at IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM orchestration_v2_turn_item_positions AS places
        WHERE places.thread_id = history.thread_id AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items AS items
          WHERE items.turn_item_id = places.turn_item_id
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items AS items
        WHERE items.turn_item_id = ${KEPT_MESSAGES_NOTICE} || history.thread_id
      )
  `.pipe(Effect.map((rows) => rows.map((row) => ThreadId.make(row.thread_id))));

  const repairCut = (threadId: ThreadId) =>
    sql.withTransaction(showKeptMessages(threadId, false)).pipe(Effect.asVoid);

  /**
   * Puts a verified bundle back and rebuilds its projection rows. Null: the store answered that the
   * blob does not exist, so the thread comes back with its messages alone.
   */
  const restoreLocal = Effect.fn("ThreadHistoryStore.restoreLocal")(function* (
    threadId: ThreadId,
    bundle: HistoryBundle | null,
  ) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        // A partial restore could have left rows; the replay recreates them all.
        yield* deleteMovedRows(threadId);
        if (bundle !== null) yield* putBack(threadId, bundle.events, bundle.positions);
        if (bundle?.format !== 2) yield* showKeptMessages(threadId, bundle === null);
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* sql`UPDATE fork_thread_history SET restored_at = ${now} WHERE thread_id = ${threadId}`;
      }),
    );
  });

  /** Offloaded threads whose listing events are still only in their blob. */
  const runsAway = sql<{ readonly thread_id: string }>`
    SELECT thread_id FROM fork_thread_history
    WHERE restored_at IS NULL AND expired_at IS NULL AND runs_local IS NULL
  `.pipe(Effect.map((rows) => rows.map((row) => ThreadId.make(row.thread_id))));

  /** Puts back only the listing events of a verified bundle; the rest stays away. */
  const repairRuns = Effect.fn("ThreadHistoryStore.repairRuns")(function* (bundle: HistoryBundle) {
    const threadId = ThreadId.make(bundle.threadId);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* putBack(
          threadId,
          bundle.events.filter((row) => RUN_EVENTS.includes(row.event_type) || isListedNode(row)),
          [],
        );
        yield* sql`UPDATE fork_thread_history SET runs_local = 1 WHERE thread_id = ${threadId}`;
      }),
    );
  });

  const markExpired = Effect.fn("historyStore.markExpired")(function* (threadId: ThreadId) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`UPDATE fork_thread_history SET expired_at = ${now} WHERE thread_id = ${threadId}`;
  });

  /** Changes whenever an event commits or an effect finishes. */
  const changeMark = sql<{ readonly last: number | null; readonly pending: number }>`
    SELECT
      (SELECT max(sequence) FROM orchestration_events) AS last,
      (SELECT count(*) FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running'))
        AS pending
  `.pipe(Effect.map((rows) => `${rows[0]?.last ?? 0}:${rows[0]?.pending ?? 0}`));

  /**
   * Gives freed pages back to the disk once install-runtime.sh enabled incremental vacuum. Each
   * step of `incremental_vacuum` frees one page and the client steps a statement once, so it runs
   * once per free page, 2,000 pages (8 MB) per transaction.
   */
  const freePages = sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`.pipe(
    Effect.map((rows) => Number(rows[0]?.freelist_count ?? 0)),
  );
  const releaseFreePages = Effect.gen(function* () {
    const mode = yield* sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum`;
    if (Number(mode[0]?.auto_vacuum) !== 2) return;
    for (let free = yield* freePages, before = Infinity; free > 0 && free < before;) {
      const pages = Math.min(free, 2_000);
      yield* sql.withTransaction(
        Effect.forEach(Array.from({ length: pages }), () => sql`PRAGMA incremental_vacuum`, {
          discard: true,
        }),
      );
      before = free;
      free = yield* freePages;
    }
  });

  return {
    records,
    record,
    changeMark,
    releaseFreePages,
    candidates,
    refusal,
    collect,
    checkReplay,
    removeLocal,
    restoreLocal,
    cutThreads,
    repairCut,
    runsAway,
    repairRuns,
    markExpired,
  };
});

export type ThreadHistoryStore = Effect.Success<typeof make>;
