/** Fork: a chat beside its thread's notes, over the web's rows. Its rule is in client-runtime. */
import {
  backgroundTurnRows,
  type TurnRowRole,
} from "@t3tools/client-runtime/state/background-turns";
import type { RunId } from "@t3tools/contracts/baseSchemas";

import type { MessagesTimelineRow } from "../../components/chat/MessagesTimeline.logic";
import type { ChatMessage } from "../../types";
import { isKept } from "../captains/captainRows";

const hasFailedHelper = (row: MessagesTimelineRow) =>
  row.kind === "event" &&
  [row.projectedItem, ...(row.subagents ?? [])].some(
    ({ item }) => item.type === "subagent" && item.status === "failed",
  );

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
          : { is: "other", kept: hasFailedHelper(row) || isKept(row, chat) },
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
