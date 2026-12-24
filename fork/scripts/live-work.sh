#!/bin/bash
# Prints the work a T3 restart would cut off, one line per item:
#   <kind><TAB><thread title><TAB><what>
# No output means the Mac is idle. Planned restarts (deploy-when-idle.sh,
# pull-deploy.sh) wait until it prints nothing.
#
# Besides runs that are working or about to, this counts background work a
# thread left running after its turn ended: provider subagents, background
# shells and Monitors (Claude's roster), and a wake Claude started to report a
# finished task. A restart kills all of these, so they count until they end.
# A held queued message is not live: it starts only when someone sends to its
# thread or resumes the queue, and it survives a restart.
# It also counts a thread that is between two turns of something a restart should not
# land in: one merging or deploying (stage "shipping") or waiting for pull request checks
# that still run, if its last turn ended within the hour, and a one-off scheduled wake-up
# due within the hour.
# Background work only counts while its provider session is live: a stopped
# session's leftover rows are not running anything (see fork/restartWake.ts).
#
# Usage: live-work.sh [statev2.sqlite]   (default ~/.t3/userdata/statev2.sqlite)
set -euo pipefail
db="${1:-$HOME/.t3/userdata/statev2.sqlite}"
sqlite3 -readonly -separator $'\t' "$db" <<'SQL'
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
    -- A held queued message waits for someone to send or resume; a restart keeps it.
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
    -- A delegate_task child runs as its own thread; its runs count above.
    AND NOT (item.type = 'subagent'
      AND json_extract(item.payload_json, '$.origin') = 'app_owned'
      AND json_extract(item.payload_json, '$.childThreadId') IS NOT NULL)
  UNION ALL
  -- A provider turn outside any run: Claude woke the agent with a task result.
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
SELECT work.kind, coalesce(thread.title, work.thread_id), replace(replace(work.what, char(10), ' '), char(9), ' ')
FROM work
LEFT JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = work.thread_id;
SQL
