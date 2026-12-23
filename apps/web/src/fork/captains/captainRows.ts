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

/** What is neither said nor work: it failed, or it waits for the user. */
function isKept(row: MessagesTimelineRow): boolean {
  switch (row.kind) {
    case "work":
      return row.groupedEntries.some(
        ({ projectedItem }) =>
          projectedItem?.item.type === "error" && projectedItem.item.status === "failed",
      );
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

export function captainRows(
  rows: ReadonlyArray<MessagesTimelineRow>,
  runningRunId: RunId | null,
): MessagesTimelineRow[] {
  const work = new Map<RunId, "hidden" | "shown">();
  const lastReply = new Map<RunId | null, string>();
  for (const row of rows) {
    if (row.kind === "turn-fold") work.set(row.runId, row.expanded ? "shown" : "hidden");
    if (row.kind === "message" && row.message.role === "assistant")
      lastReply.set(row.message.runId, row.id);
  }
  const kept: MessagesTimelineRow[] = [];
  let shownRunId: RunId | null = null;
  let day = "";
  const say = (row: MessageRow) => {
    const rowDay = new Date(row.createdAt).toDateString();
    kept.push(rowDay === day ? row : { ...row, startsDay: true });
    day = rowDay;
  };
  for (const row of rows) {
    if (row.kind === "turn-fold") {
      shownRunId = row.expanded ? row.runId : null;
      continue;
    }
    if (row.kind !== "message") {
      if (shownRunId !== null || isKept(row)) kept.push(row);
      continue;
    }
    const { runId, role } = row.message;
    if (runId !== shownRunId) shownRunId = null;
    if (role === "user") {
      // Nobody wrote the text a schedule wakes the captain with.
      if (row.message.scheduledTaskId === undefined || shownRunId !== null) say(row);
      continue;
    }
    if (lastReply.get(runId) !== row.id) {
      if (shownRunId !== null) kept.push(row);
      continue;
    }
    if (runId !== null && runId === runningRunId) continue;
    const message = textOf(row.message);
    // A turn with nothing to tell says nothing.
    if (message.text.trim() === "" && message !== row.message) continue;
    const captainWork = runId === null ? undefined : work.get(runId);
    say({
      ...row,
      message,
      ...(row.assistantMetaBelow
        ? { showAssistantMeta: true, showAssistantCopyButton: true, assistantMetaBelow: false }
        : {}),
      ...(captainWork ? { captainWork } : {}),
    });
  }
  return kept;
}
