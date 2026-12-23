/**
 * Fork: a captain's chat as texts (FORK.md "Captains"). Of a turn it keeps what the user wrote, what
 * the crew told, and the last thing the captain said; the work behind that opens from the portrait.
 */
import { withoutClosingLines } from "@t3tools/shared/closingLine";
import type { RunId } from "@t3tools/contracts";

import type { MessagesTimelineRow } from "../../components/chat/MessagesTimeline.logic";
import type { ChatMessage } from "../../types";

type MessageRow = Extract<MessagesTimelineRow, { kind: "message" }>;

/** One object per message, so that an unchanged row stays unchanged. */
const texts = new WeakMap<ChatMessage, ChatMessage>();

/** What the captain said, without the closing lines that Needs you and the count above read. */
function textOf(message: ChatMessage): ChatMessage {
  const known = texts.get(message);
  if (known) return known;
  const text = withoutClosingLines(message.text);
  const said = text === message.text ? message : { ...message, text };
  texts.set(message, said);
  return said;
}

interface CaptainChatState {
  readonly runningRunId: RunId | null;
  readonly pendingApprovalRequestIds: ReadonlySet<string>;
}

/** What is neither said nor work: it failed, or it waits for the user. */
function isKept(row: MessagesTimelineRow, chat: CaptainChatState): boolean {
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

/** The row of each turn's last reply. A turn without a run ends where the user speaks next. */
function lastReplies(rows: ReadonlyArray<MessagesTimelineRow>): ReadonlySet<string> {
  const byTurn = new Map<string, string>();
  let part = 0;
  for (const row of rows) {
    if (row.kind !== "message") continue;
    if (row.message.role === "user") part += 1;
    else byTurn.set(row.message.runId ?? `part ${part}`, row.id);
  }
  return new Set(byTurn.values());
}

export function captainRows(
  rows: ReadonlyArray<MessagesTimelineRow>,
  chat: CaptainChatState,
): MessagesTimelineRow[] {
  const replies = lastReplies(rows);
  const kept: MessagesTimelineRow[] = [];
  let fold: Extract<MessagesTimelineRow, { kind: "turn-fold" }> | null = null;
  let day = "";
  const say = (row: MessageRow) => {
    const rowDay = new Date(row.createdAt).toDateString();
    kept.push(rowDay === day ? row : { ...row, startsDay: true });
    day = rowDay;
  };
  for (const row of rows) {
    if (row.kind === "turn-fold") {
      // It goes once a reply takes it over. Work that led to no reply keeps its own way in.
      fold = row;
      kept.push(row);
      continue;
    }
    if (row.kind !== "message") {
      if (fold?.expanded || isKept(row, chat)) kept.push(row);
      continue;
    }
    if (row.message.role === "user") {
      fold = null;
      // Nobody wrote the text a schedule wakes the captain with.
      if (row.message.scheduledTaskId === undefined) say(row);
      continue;
    }
    if (!replies.has(row.id)) {
      if (fold?.expanded) kept.push(row);
      continue;
    }
    const { runId } = row.message;
    if (runId !== null && runId === chat.runningRunId) continue;
    const work = fold;
    if (work) kept.splice(kept.indexOf(work), 1);
    const message = textOf(row.message);
    // A turn with nothing to tell says nothing.
    if (message.text.trim() === "" && message !== row.message) continue;
    say({
      ...row,
      message,
      ...(row.assistantMetaBelow
        ? { showAssistantMeta: true, showAssistantCopyButton: true, assistantMetaBelow: false }
        : {}),
      ...(work ? { captainWork: { foldId: work.runId, shown: work.expanded } } : {}),
    });
  }
  return kept;
}
