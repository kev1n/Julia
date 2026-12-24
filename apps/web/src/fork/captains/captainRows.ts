/** Fork: a captain's chat as texts, over the web's rows. Its rule is in client-runtime. */
import {
  captainRows as textRows,
  type CaptainRowRole,
  leftOutRunId,
} from "@t3tools/client-runtime/state/captain-rows";
import { type Answered, placeAnswers } from "@t3tools/client-runtime/state/need-queue";
import type { RunId } from "@t3tools/contracts";

import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "../../components/chat/MessagesTimeline.logic";
import type { ChatMessage } from "../../types";

interface CaptainChatState {
  readonly runningRunId: RunId | null;
  /** The turns whose work the user opened. */
  readonly openRunIds: ReadonlySet<RunId>;
  readonly pendingApprovalRequestIds: ReadonlySet<string>;
  /** What the user answered in this chat; the answers go to whoever asked, so no row has them. */
  readonly answered: ReadonlyArray<Answered>;
}

/** What is neither said nor work: it failed, or it waits for the user. */
function isKept(
  row: Exclude<MessagesTimelineRow, { kind: "message" | "turn-fold" }>,
  chat: CaptainChatState,
): boolean {
  switch (row.kind) {
    case "work":
      // A command that failed is work; an error that ended or held the turn is not.
      return row.groupedEntries.some((entry) => {
        const item = entry.projectedItem?.item;
        return (
          (entry.itemType === "error" && entry.toolLifecycleStatus === "failed") ||
          entry.sourceActivityKind === "runtime.error" ||
          (item?.type === "approval_request" && chat.pendingApprovalRequestIds.has(item.requestId))
        );
      });
    case "context-compaction":
      return row.failed === true;
    case "event":
      return !["subagent", "run_interrupt_request", "run_interrupt_result"].includes(
        row.projectedItem.item.type,
      );
    case "work-live":
    case "work-toggle":
    case "thinking":
    case "viewed-images":
    case "attempt-fold":
    case "assistant-meta":
      return false;
    default:
      return true;
  }
}

const messageOf = (row: MessagesTimelineRow) => (row.kind === "message" ? row.message : null);

/** What the user answered after everything the chat shows. */
export const newestAnswers = (
  rows: ReadonlyArray<MessagesTimelineRow>,
  answered: ReadonlyArray<Answered>,
) => placeAnswers(rows, answered, messageOf).newest;

/** The turn to open for a message that only its work shows. */
export function hiddenRunId(
  entries: ReadonlyArray<TimelineEntry>,
  entryId: string,
  foldOf: ReadonlyMap<string, RunId> | null,
): RunId | undefined {
  let at = entries.findIndex(({ id }) => id === entryId);
  const entry = entries[at];
  const runId = entry?.kind === "message" ? leftOutRunId(entry.message) : null;
  if (runId === null) return undefined;
  // A run that was steered has a fold for each part; a reply goes with the work right before it.
  for (; at >= 0; at -= 1) {
    const before = entries[at]!;
    const fold = foldOf?.get(before.id);
    if (fold !== undefined) return fold;
    if (before.kind === "message" && before.message.role === "user") break;
  }
  return runId;
}

export function captainRows(
  rows: ReadonlyArray<MessagesTimelineRow>,
  chat: CaptainChatState,
): MessagesTimelineRow[] {
  const roleOf = (row: MessagesTimelineRow): CaptainRowRole<ChatMessage> =>
    row.kind === "message"
      ? { is: "message", message: row.message }
      : row.kind === "turn-fold"
        ? { is: "fold", runId: row.runId, open: row.expanded }
        : { is: "other", kept: isKept(row, chat) };
  return textRows(rows, {
    ...chat,
    openFoldLoads: true,
    roleOf,
    say: (row, { message, startsDay, work, answeredAbove, named, faced }) =>
      row.kind !== "message"
        ? row
        : {
            ...row,
            message,
            ...(startsDay ? { startsDay } : {}),
            ...(row.assistantMetaBelow
              ? {
                  showAssistantMeta: true,
                  showAssistantCopyButton: true,
                  assistantMetaBelow: false,
                }
              : {}),
            ...(work ? { captainWork: work } : {}),
            ...(answeredAbove.length > 0 ? { answeredAbove } : {}),
            ...(named ? {} : { unnamed: true }),
            ...(faced ? {} : { faceless: true }),
          },
  });
}
