/** Fork: a captain's chat as texts, over the web's rows. Its rule is in client-runtime. */
import {
  captainRows as textRows,
  type CaptainRowRole,
} from "@t3tools/client-runtime/state/captain-rows";
import { type Answered, placeAnswers } from "@t3tools/client-runtime/state/need-queue";
import type { RunId } from "@t3tools/contracts";

import type { MessagesTimelineRow } from "../../components/chat/MessagesTimeline.logic";
import type { ChatMessage } from "../../types";

interface CaptainChatState {
  readonly runningRunId: RunId | null;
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

export function captainRows(
  rows: ReadonlyArray<MessagesTimelineRow>,
  chat: CaptainChatState,
): MessagesTimelineRow[] {
  const roleOf = (row: MessagesTimelineRow): CaptainRowRole<ChatMessage> =>
    row.kind === "message"
      ? { is: "message", message: row.message }
      : row.kind === "turn-fold"
        ? { is: "fold", open: row.expanded }
        : { is: "other", kept: isKept(row, chat) };
  const texts = textRows(rows, {
    runningRunId: chat.runningRunId,
    openFoldLoads: true,
    roleOf,
    say: (row, { message, startsDay, work }) =>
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
            ...(work?.kind === "turn-fold"
              ? { captainWork: { foldId: work.runId, shown: work.expanded } }
              : {}),
          },
  });
  const { above } = placeAnswers(texts, chat.answered, messageOf);
  if (above.size === 0) return texts;
  return texts.map((row) =>
    row.kind === "message" && above.has(row.id)
      ? { ...row, answeredAbove: above.get(row.id) }
      : row,
  );
}
