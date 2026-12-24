/**
 * Fork: `t3_thread_triage`, with which an agent catalogs a thread by urgency,
 * importance and stage. See FORK.md "Thread triage".
 */
import { OrchestrationV2DispatchCommandResult } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadTriageLevel, ThreadTriageStage } from "@t3tools/contracts/threadTriage";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import type { toolkitRegistration } from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { dispatchFailure, newCommandId, readThread } from "../../mcp/threadAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";

const ThreadTriageTool = Tool.make("t3_thread_triage", {
  description:
    "Catalog a thread for the user's thread list. Omit `threadId` for this thread. `stage`: doing (you are working), waiting_on_user (it needs the user), shipping (merging or deploying), done, waiting (nothing to do until time passes; you check back later). A run starting sets doing; your reply's last line sets waiting_on_user or done. Call again only for shipping or waiting.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    urgency: ThreadTriageLevel,
    importance: ThreadTriageLevel,
    stage: ThreadTriageStage,
  }),
  success: OrchestrationV2DispatchCommandResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Catalog a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadTriageToolkit = Toolkit.make(ThreadTriageTool);

const handlers = McpToolAccess.toLayer(ThreadTriageToolkit, {
  t3_thread_triage: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { threads, projection } = yield* readThread(input.threadId);
        const result = yield* threads
          .dispatch({
            type: "thread.metadata.update",
            commandId: yield* newCommandId(),
            threadId: projection.thread.id,
            triage: { urgency: input.urgency, importance: input.importance, stage: input.stage },
          })
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
  ),
});

/** McpHttpServer passes its `toolkitRegistration`, as for the fleet toolkit. */
export const layer = (register: typeof toolkitRegistration) =>
  register(ThreadTriageToolkit, handlers);
