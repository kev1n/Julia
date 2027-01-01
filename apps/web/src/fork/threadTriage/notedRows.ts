/** Fork: a chat beside its thread's notes, over the web's rows. Its rule is in client-runtime. */
import {
  backgroundTurnRows,
  isBackgroundRun,
  type TurnRowRole,
} from "@t3tools/client-runtime/state/background-turns";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import type { RunId } from "@t3tools/contracts/baseSchemas";

import type { MessagesTimelineRow } from "../../components/chat/MessagesTimeline.logic";
import type { WorkLogEntry } from "../../session-logic";
import type { ChatMessage } from "../../types";
import { isKept } from "../captains/captainRows";

/** A helper that failed, or a notice of something that did, such as the checks of a pull request. */
const tellsFailure = (row: MessagesTimelineRow) => {
  const items =
    row.kind === "event"
      ? [row.projectedItem, ...(row.subagents ?? [])]
      : row.kind === "work"
        ? row.groupedEntries.flatMap(({ projectedItem }) => projectedItem ?? [])
        : [];
  return items.some(
    ({ item }) =>
      (item.type === "subagent" && item.status === "failed") ||
      (item.type === "notification" && item.outcome === "failed"),
  );
};

const noticeOf = (entry: WorkLogEntry | undefined) =>
  entry?.itemType === "notification" ? entry.runId : undefined;

/** The newest run when something other than a person started it, else null. */
export function newestBackgroundRunId(
  rows: ReadonlyArray<ThreadStructureVisibleTurnItem>,
): RunId | null {
  const roleOf = ({ item }: ThreadStructureVisibleTurnItem) =>
    item.type === "user_message"
      ? ({ is: "message", message: { ...item, role: "user" } } as const)
      : item.type === "notification"
        ? ({ is: "other", kept: false, noticeOf: item.runId } as const)
        : null;
  const startsRun = ({ type }: ThreadStructureVisibleTurnItem["item"]) =>
    type === "user_message" || type === "notification";
  const runId = rows.findLast(({ item }) => startsRun(item))?.item.runId ?? null;
  return isBackgroundRun(rows, runId, ({ item }) => item.runId, roleOf) ? runId : null;
}

export function notedRows(
  rows: ReadonlyArray<MessagesTimelineRow>,
  chat: {
    readonly runningRunId: RunId | null;
    readonly openRunIds: ReadonlySet<RunId>;
    readonly pendingApprovalRequestIds: ReadonlySet<string>;
    readonly showAll: boolean;
    readonly foldLabel: (count: number) => string;
  },
): MessagesTimelineRow[] {
  return backgroundTurnRows(rows, {
    ...chat,
    roleOf: (row): TurnRowRole<ChatMessage> =>
      row.kind === "message"
        ? { is: "message", message: row.message }
        : row.kind === "turn-fold"
          ? { is: "fold", runId: row.runId }
          : {
              is: "other",
              kept: tellsFailure(row) || isKept(row, chat),
              noticeOf: row.kind === "work" ? noticeOf(row.groupedEntries[0]) : undefined,
            },
    say: (row, message) => (row.kind === "message" ? { ...row, message } : row),
    foldRow: ({ runId, count, open }, first) => ({
      kind: "turn-fold",
      id: `turn-fold:${runId}`,
      createdAt: first.createdAt ?? "",
      runId,
      label: chat.foldLabel(count),
      expanded: open,
    }),
  });
}
