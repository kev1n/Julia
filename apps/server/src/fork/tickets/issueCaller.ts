/**
 * Fork: who the ticket service is told is calling (FORK.md "Tickets"). It hides some tickets from
 * agents that do not run on Claude, so nothing the user's own screens read may reach an agent.
 */
import type { IssueTrackerKind, ThreadIssueLink } from "@t3tools/contracts";
import { TICKETS_KIND } from "@t3tools/issue-tracker-tickets/shared/ticketLinks";
import {
  calledFor,
  type IssueCaller,
  IssueTrackerCaller,
  UNKNOWN_AGENT,
} from "@t3tools/source-control-core/server/IssueTrackerCaller";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { IssueService } from "../../issue/IssueService.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";

/** What a header can carry as it is; anything else names nobody. */
const HEADER_WORD = /^[\x21-\x7e]{1,300}$/;
const word = (value: string | undefined) =>
  value !== undefined && HEADER_WORD.test(value) ? value : "unknown";

export function callerOf(
  scope: Pick<McpInvocationScope, "environmentId" | "thread" | "client">,
): IssueCaller {
  const { thread, client } = scope;
  const from = thread
    ? { environmentId: scope.environmentId, threadId: thread.threadId }
    : client?.senderThread;
  return {
    agent: word(thread ? thread.driver : client?.driver),
    thread: word(from && `${from.environmentId}/${from.threadId}`),
  };
}

export const calledByUser = <S extends object>(service: S): S =>
  calledFor(service, Effect.succeed("user"));

/** For the MCP tools: the calling thread, or an agent nobody knows. */
export const calledByAgent = <S extends object>(service: S): S =>
  calledFor(
    service,
    Effect.serviceOption(McpInvocationContext).pipe(
      Effect.map(Option.match({ onNone: () => UNKNOWN_AGENT, onSome: callerOf })),
    ),
  );

/** Shares a read only among the user's own screens where the answer depends on who asks. */
export const readShared = <A, E>(
  tracker: IssueTrackerKind,
  read: Effect.Effect<A, E>,
  share: (read: Effect.Effect<A, E>) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.flatMap(IssueTrackerCaller, (caller) =>
    tracker !== TICKETS_KIND
      ? share(read)
      : caller === "user"
        ? // Said again here, since the cache decides which fiber runs the read.
          share(Effect.provideService(read, IssueTrackerCaller, caller))
        : read,
  );

/**
 * A thread's links keep the title from when they were made, perhaps by the user. A ticket's title is
 * asked for again as this agent, and what it may not see is only its key.
 */
export const linksForAgent = (
  issues: Pick<IssueService["Service"], "linkMetadata">,
  links: ReadonlyArray<ThreadIssueLink>,
): Effect.Effect<ReadonlyArray<ThreadIssueLink>> =>
  Effect.forEach(
    links,
    (link) =>
      link.tracker !== TICKETS_KIND
        ? Effect.succeed(link)
        : issues.linkMetadata(link).pipe(
            Effect.map(({ title }) => ({ ...link, title })),
            Effect.orElseSucceed(() => ({ ...link, title: link.displayKey })),
          ),
    { concurrency: 4 },
  );
