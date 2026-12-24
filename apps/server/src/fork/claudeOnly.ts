/**
 * Fork: a thread tagged `claude-only` holds text that must not reach another model, such as
 * customers' mail. Its turns run only on Claude, other threads' agents read it only when they run on
 * Claude, and T3's own writing models never get its messages. Forks and helper threads copy the tag.
 */
import { CLAUDE_ONLY_TAG, type ThreadTag } from "@t3tools/contracts/threadTags";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";

type Tagged = Pick<OrchestrationV2AppThread, "tags">;

export const isClaudeOnly = (thread: Tagged): boolean =>
  thread.tags?.includes(CLAUDE_ONLY_TAG) === true;

export const isClaudeDriver = (driver: string | undefined): boolean => driver === "claudeAgent";

/** The tags a thread started by `thread`'s agent gets: its prompt holds what that agent read. */
export const claudeOnlyTags = (thread: Tagged | undefined) =>
  thread !== undefined && isClaudeOnly(thread) ? { tags: [CLAUDE_ONLY_TAG] } : {};

/** The tags of a launched thread: those its starter asks for, and its starter's own claude-only. */
export const launchTags = (
  starter: Tagged | undefined,
  asked: ReadonlyArray<ThreadTag> | undefined,
): { readonly tags?: ReadonlyArray<ThreadTag> } => {
  const tags = [...new Set([...(claudeOnlyTags(starter).tags ?? []), ...(asked ?? [])])];
  return tags.length === 0 ? {} : { tags };
};

/** Said before the launch, since the orchestrator would refuse its first message. */
export const refuseClaudeOnlyOffClaude = (thread: Tagged, driver: string | undefined) =>
  isClaudeOnly(thread) && driver !== undefined && !isClaudeDriver(driver)
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `A thread tagged ${CLAUDE_ONLY_TAG} runs only on Claude. No thread was created. Pass a Claude model in modelSelection.`,
        }),
      )
    : Effect.void;

/** The title as threads on other models may see it; a mail thread's title names the customer. */
export const publicTitle = (thread: Tagged & { readonly title: string }): string =>
  isClaudeOnly(thread) ? "Claude-only thread" : thread.title;

/** Whether the caller runs on Claude. A caller whose model is unknown, such as an outside client, does not. */
export const runsOnClaude = (scope: Pick<McpInvocationScope, "thread" | "client">): boolean =>
  isClaudeDriver(scope.thread?.driver ?? scope.client?.driver);

export const isHiddenFrom = (
  scope: Pick<McpInvocationScope, "thread" | "client">,
  thread: Tagged & { readonly id: ThreadId },
): boolean => isClaudeOnly(thread) && !runsOnClaude(scope) && scope.thread?.threadId !== thread.id;

export const refuseHidden = (
  scope: Pick<McpInvocationScope, "thread" | "client">,
  thread: Tagged & { readonly id: ThreadId },
) =>
  isHiddenFrom(scope, thread)
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `Thread ${thread.id} is tagged ${CLAUDE_ONLY_TAG}: only agents running on Claude may read it. Do not look for its content elsewhere.`,
        }),
      )
    : Effect.void;

export const CLAUDE_ONLY_REFUSAL = `This thread is tagged ${CLAUDE_ONLY_TAG}, so it runs only on Claude. Pick a Claude model, or remove the tag first.`;
