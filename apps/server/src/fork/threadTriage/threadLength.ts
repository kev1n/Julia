/**
 * Fork: long threads go wrong more often, so at every 25th prompt the user typed in a thread the
 * server asks its agent once to split it. See FORK.md "Thread triage".
 */
import {
  CommandId,
  IDLE_COMPACTION_TEXT,
  isDelegatedAppThread,
  isListedThreadLineage,
  MessageId,
  type OrchestrationV2DomainEvent,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { afterCompletedRuns, isOpenThread } from "./triageNudge.ts";

const PROMPTS_PER_SPLIT = 25;

export const splitRequest = (prompts: number) =>
  `This thread has reached ${prompts} prompts, and long threads go wrong more often. Split it now. First write where it stands on at most one page, for someone who has not read it: the goal, what is live, what is open, what the user decided and ruled out, and the links. Then start one new thread per open outcome with \`t3_thread_launch\`, each with that page and its one outcome as the first message, after pushing any work it needs. Reply here with the links. If the only thing open is a step or two from finished, finish it here instead and say so.`;

/**
 * A row of `orchestration_v2_projection_messages` that the user typed: on the web, desktop or phone,
 * not `/compact` and not the notice Resume sends.
 */
export const isTypedPrompt = (sql: SqlClient.SqlClient) => sql`(
  role = 'user'
  AND json_extract(payload_json, '$.createdBy') = 'user'
  AND json_extract(payload_json, '$.creationSource') IN ('web', 'mobile')
  AND json_extract(payload_json, '$.scheduledTaskId') IS NULL
  AND json_extract(payload_json, '$.notification') IS NULL
  AND trim(json_extract(payload_json, '$.text')) NOT LIKE ${`${IDLE_COMPACTION_TEXT}%`}
)`;

/**
 * The first and the last of the prompts that `runId` answered, numbered over all the user typed in
 * the thread, and whether a scheduled task started it.
 */
const answeredPrompts = Effect.fn("fork.threadTriage.answeredPrompts")(function* (
  threadId: ThreadId,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [answered] = yield* sql<{
    readonly first: number | null;
    readonly last: number | null;
    readonly scheduled: number | null;
  }>`
    WITH typed AS (
      SELECT run_id, row_number() OVER (ORDER BY created_at, message_id) AS number
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} AND ${isTypedPrompt(sql)}
    )
    SELECT min(number) AS first, max(number) AS last, (
      SELECT json_extract(payload_json, '$.scheduledTaskId') IS NOT NULL
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} AND role = 'user'
      ORDER BY created_at, message_id LIMIT 1
    ) AS scheduled
    FROM typed WHERE run_id = ${runId}
  `;
  return answered;
});

export const askToSplit = Effect.fn("fork.threadTriage.askToSplit")(function* (
  event: Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }>,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { threadId, id: runId } = event.payload;
  const shell = yield* threads.getThreadShell(threadId);
  if (shell === null) return;
  const { projectId } = shell;
  const { thread } = yield* threads.getProjectThreadRecords({ projectId, threadId }, []);
  if (!isListedThreadLineage(thread.lineage) || isDelegatedAppThread(thread)) return;
  if (!isOpenThread(thread)) return;
  const answered = yield* answeredPrompts(threadId, runId);
  if (!answered?.first || !answered.last || answered.scheduled) return;
  // Only the run that reaches a multiple asks, so a thread long past one is asked at its next.
  const reached = answered.last - (answered.last % PROMPTS_PER_SPLIT);
  if (reached < answered.first) return;
  // The ids carry the multiple, so a replay is answered by the first receipt.
  const id = `fork:thread-length:${threadId}:${reached}`;
  yield* threads.sendToThread({
    projectId,
    commandId: CommandId.make(id),
    threadId,
    messageId: MessageId.make(id),
    text: splitRequest(reached),
    attachments: [],
    mode: "queue",
    createdBy: "user",
    creationSource: "server",
  });
});

export const layer = afterCompletedRuns("split", askToSplit);
