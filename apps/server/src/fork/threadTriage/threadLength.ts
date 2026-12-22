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

/** The prompts the user typed in the thread, whether `runId` answered one, and whether a scheduled task started it. */
const countTypedPrompts = Effect.fn("fork.threadTriage.countTypedPrompts")(function* (
  threadId: ThreadId,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [counted] = yield* sql<{
    readonly prompts: number;
    readonly answered: number | null;
    readonly scheduled: number | null;
  }>`
    WITH prompt AS (
      SELECT run_id, created_at, message_id,
        json_extract(payload_json, '$.scheduledTaskId') IS NOT NULL AS scheduled,
        ${isTypedPrompt(sql)} AS typed
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} AND role = 'user'
    )
    SELECT
      count(*) FILTER (WHERE typed) AS prompts,
      max(run_id = ${runId}) FILTER (WHERE typed) AS answered,
      (SELECT scheduled FROM prompt ORDER BY created_at, message_id LIMIT 1) AS scheduled
    FROM prompt
  `;
  return counted;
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
  const counted = yield* countTypedPrompts(threadId, runId);
  if (!counted?.answered || counted.scheduled) return;
  const reached = counted.prompts - (counted.prompts % PROMPTS_PER_SPLIT);
  if (reached === 0) return;
  // The ids carry the multiple, so a replay or a later run is answered by the first receipt.
  const id = `fork:thread-length:${threadId}:${reached}`;
  yield* threads.sendToThread({
    projectId,
    commandId: CommandId.make(id),
    threadId,
    messageId: MessageId.make(id),
    text: splitRequest(counted.prompts),
    attachments: [],
    mode: "queue",
    createdBy: "user",
    creationSource: "server",
  });
});

export const layer = afterCompletedRuns("split", askToSplit);
