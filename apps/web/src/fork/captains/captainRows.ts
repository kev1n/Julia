/** Fork: a captain's chat as texts, over the web's rows. Its rule is in client-runtime. */
import {
  captainRows as textRows,
  type CaptainRowRole,
} from "@t3tools/client-runtime/state/captain-rows";
import { answeredAsk } from "@t3tools/client-runtime/state/crew-reports";
import type { RunId } from "@t3tools/contracts";

import type { MessagesTimelineRow } from "../../components/chat/MessagesTimeline.logic";
import type { ChatMessage } from "../../types";
import type { Answered } from "./useNeedQueue";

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

/**
 * Where each answer stands: above the first message that came after it, else at the end. An answer
 * that the captain itself was sent has a row of its own once it arrived, which takes its place.
 */
export function placeAnswers(
  rows: ReadonlyArray<MessagesTimelineRow>,
  answered: ReadonlyArray<Answered>,
): { readonly above: ReadonlyMap<string, ReadonlyArray<Answered>>; readonly newest: Answered[] } {
  const above = new Map<string, Answered[]>();
  const newest: Answered[] = [];
  for (const each of answered) {
    const later = rows.filter((row) => row.kind === "message" && row.createdAt > each.after);
    const arrived = later.some((row) => {
      const said = row.kind === "message" ? answeredAsk(row.message) : null;
      return said?.question === each.question && said.answer === each.answer;
    });
    if (arrived) continue;
    const next = later[0];
    if (next === undefined) newest.push(each);
    else above.set(next.id, [...(above.get(next.id) ?? []), each]);
  }
  return { above, newest };
}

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
  const { above } = placeAnswers(texts, chat.answered);
  if (above.size === 0) return texts;
  return texts.map((row) =>
    row.kind === "message" && above.has(row.id)
      ? { ...row, answeredAbove: above.get(row.id) }
      : row,
  );
}
