/**
 * Fork: work a restart would cut off, from projections: the query of
 * `fork/scripts/live-work.sh` plus thread ids (liveWork.test.ts checks they agree). Background work
 * counts only while its provider session is live; a held queued message survives a restart. A
 * thread between two turns of a merge or deploy, and a one-off wake-up due soon, count too.
 */
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export interface LiveWorkItem {
  readonly kind: string;
  readonly threadId: string;
  readonly title: string;
  readonly what: string;
}

export const liveWork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<LiveWorkItem>`
    WITH live_provider_threads AS (
      SELECT pt.provider_thread_id, pt.thread_id, pt.payload_json
      FROM orchestration_v2_projection_provider_threads AS pt
      JOIN orchestration_v2_projection_provider_sessions AS session
        ON session.provider_session_id = pt.provider_session_id
      WHERE session.status NOT IN ('stopped', 'error')
    ),
    work(kind, thread_id, what) AS (
      SELECT 'run ' || status, thread_id, ''
      FROM orchestration_v2_projection_runs
      WHERE status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
        AND NOT (status = 'queued' AND json_extract(payload_json, '$.queueHeld') IS 1)
      UNION ALL
      SELECT json_extract(task.value, '$.kind'), live.thread_id,
        coalesce(json_extract(task.value, '$.description'), json_extract(task.value, '$.taskId'))
      FROM live_provider_threads AS live,
        json_each(CASE WHEN json_valid(live.payload_json) THEN live.payload_json ELSE '{}' END,
          '$.pendingBackgroundTasks') AS task
      UNION ALL
      SELECT item.type, item.thread_id, coalesce(json_extract(item.payload_json, '$.title'), '')
      FROM orchestration_v2_projection_turn_items AS item
      LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = item.run_id
      JOIN live_provider_threads AS live
        ON live.provider_thread_id = coalesce(item.provider_thread_id, run.provider_thread_id)
      WHERE item.type IN ('command_execution', 'dynamic_tool', 'subagent')
        AND item.status IN ('pending', 'running', 'waiting')
        AND coalesce(run.status, '') <> 'rolled_back'
        AND NOT (item.type = 'subagent'
          AND json_extract(item.payload_json, '$.origin') = 'app_owned'
          AND json_extract(item.payload_json, '$.childThreadId') IS NOT NULL)
      UNION ALL
      SELECT 'wake', turn.thread_id, ''
      FROM orchestration_v2_projection_provider_turns AS turn
      JOIN live_provider_threads AS live ON live.provider_thread_id = turn.provider_thread_id
      WHERE turn.status = 'running' AND turn.run_attempt_id IS NULL
      UNION ALL
      -- Between two turns of a merge or deploy. A thread quiet for an hour most likely
      -- forgot its mark: nine in ten of 1,259 pauses inside one were shorter (2026-12-23).
      SELECT 'between turns', thread.thread_id,
        CASE WHEN json_extract(thread.payload_json, '$.triage.stage') = 'shipping'
          THEN 'merging or deploying' ELSE 'pull request checks' END
      FROM orchestration_v2_projection_threads AS thread
      WHERE thread.deleted_at IS NULL AND thread.archived_at IS NULL
        AND json_extract(thread.payload_json, '$.settledOverride') IS NOT 'settled'
        AND (
          json_extract(thread.payload_json, '$.triage.stage') = 'shipping'
          OR EXISTS (
            SELECT 1 FROM json_each(thread.payload_json, '$.pullRequests') AS link
            WHERE json_extract(link.value, '$.watch.checksPending') = 1
          )
        )
        AND (
          SELECT max(julianday(run.completed_at)) FROM orchestration_v2_projection_runs AS run
          WHERE run.thread_id = thread.thread_id
            -- A cancelled queued message ends too, but no turn ever started.
            AND json_extract(run.payload_json, '$.startedAt') IS NOT NULL
        ) > julianday('now', '-1 hour')
      UNION ALL
      -- A one-off wake-up due within the hour. Repeating ones are always due soon.
      SELECT 'wake-up', coalesce(task.thread_id, ''), task.title
      FROM scheduled_tasks AS task
      WHERE task.enabled = 1
        AND json_extract(task.schedule_json, '$.type') = 'once'
        AND julianday(task.next_run_at)
          BETWEEN julianday('now', '-10 minutes') AND julianday('now', '+1 hour')
    )
    SELECT work.kind AS kind, work.thread_id AS threadId,
      coalesce(thread.title, work.thread_id) AS title,
      replace(replace(work.what, char(10), ' '), char(9), ' ') AS what
    FROM work
    LEFT JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = work.thread_id
  `;
});

/**
 * The T3 threads a provider session belongs to: an agent's shell knows only its
 * provider's id for itself (`CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`), which
 * T3 records as the provider thread's native id.
 */
export const threadsOfProviderSession = Effect.fn("liveWork.threadsOfProviderSession")(function* (
  nativeId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly threadId: string }>`
      SELECT DISTINCT thread_id AS threadId
      FROM orchestration_v2_projection_provider_threads
      WHERE thread_id IS NOT NULL
        AND CASE WHEN json_valid(payload_json)
          THEN json_extract(payload_json, '$.nativeThreadRef.nativeId') END = ${nativeId}
    `;
  return rows.map((row) => row.threadId);
});
