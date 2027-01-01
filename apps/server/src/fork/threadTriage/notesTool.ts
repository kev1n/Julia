/**
 * Fork: `t3_thread_notes`, with which an agent keeps the notes that stand beside its chat. See
 * FORK.md "Thread notes".
 */
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2DispatchCommandResult } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { CLOSING_ASK_MAX_TEXT } from "@t3tools/shared/closingLine";
import * as DateTime from "effect/DateTime";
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

const Lines = Schema.optional(Schema.Array(Schema.String));

const ThreadNotesTool = Tool.make("t3_thread_notes", {
  description:
    "Rewrite the notes the user reads beside this chat. They replace the last ones, so pass everything that still holds. The user has read nothing else: plain words, no names from your work. `about`: what this thread is for, one line. `needs`: every open ask, most urgent first; `text` is one question with what a yes does and your pick, `more` is Markdown the user opens: context, or a draft in full. `now`: what is happening. `next`: what comes, each with its date if it has one. `done`: results, newest first, with links; drop old ones.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    about: Schema.String,
    needs: Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        text: Schema.String.check(Schema.isMaxLength(CLOSING_ASK_MAX_TEXT)),
        more: Schema.optional(Schema.String),
      }),
    ),
    now: Schema.optional(Schema.String),
    next: Lines,
    done: Lines,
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
  .annotate(Tool.Title, "Rewrite a thread's notes")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ThreadNotesToolkit = Toolkit.make(ThreadNotesTool);

const handlers = McpToolAccess.toLayer(ThreadNotesToolkit, {
  t3_thread_notes: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { threads, projection } = yield* readThread(input.threadId);
        const { about, now, next = [], done = [], needs } = input;
        const result = yield* threads
          .dispatch({
            type: "thread.metadata.update",
            commandId: yield* newCommandId(),
            threadId: projection.thread.id,
            notes: {
              page: {
                about,
                ...(now ? { now } : {}),
                next,
                done,
                details: needs.flatMap(({ text, more }) =>
                  more ? [{ ask: text, text: more }] : [],
                ),
                writtenAt: DateTime.formatIso(yield* DateTime.now),
              },
              needs: needs.map(({ kind, text }) => ({ kind, text })),
            },
          })
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
  ),
});

/** McpHttpServer passes its `toolkitRegistration`, as for the fleet toolkit. */
export const layer = (register: typeof toolkitRegistration) =>
  register(ThreadNotesToolkit, handlers);
