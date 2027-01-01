/** Fork: a chat beside its thread's notes, over the phone's rows. Its rule is in client-runtime. */
import {
  backgroundTurnRows,
  type TurnRowRole,
} from "@t3tools/client-runtime/state/background-turns";
import type {
  ThreadFeedLatestRun,
  ThreadFeedMessage,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type { RunId } from "@t3tools/contracts/baseSchemas";

import type { PendingThreadFeedEntry } from "../../features/threads/pending-thread-feed";
import { isAnswering, isKept } from "../captains/captainFeedRows";

type Row = PendingThreadFeedEntry;

const hasFailedHelper = (row: Row) =>
  row.type === "activity-group" &&
  row.activities.some(
    ({ projectedItem: { item } }) => item.type === "subagent" && item.status === "failed",
  );

const roleOf = (row: Row): TurnRowRole<ThreadFeedMessage> =>
  row.type === "message"
    ? { is: "message", message: row.message }
    : row.type === "run-fold"
      ? { is: "fold", runId: row.runId }
      : { is: "other", kept: hasFailedHelper(row) || isKept(row) };

/** The list draws a row again when it is another object, so an unchanged one stays the same. */
const said = new WeakMap<ThreadFeedMessage, { readonly from: Row; readonly row: Row }>();

function say(row: Row, message: ThreadFeedMessage): Row {
  if (row.type !== "message") return row;
  const known = said.get(message);
  if (known?.from === row) return known.row;
  const next = { ...row, message };
  said.set(message, { from: row, row: next });
  return next;
}

export function notedFeedRows(
  rows: ReadonlyArray<Row>,
  chat: {
    readonly latestRun: ThreadFeedLatestRun | null;
    readonly openRunIds: ReadonlySet<RunId>;
    /** A jump to a message shows the chat whole. */
    readonly showAll: boolean;
    readonly foldLabel: (count: number) => string;
  },
): ReadonlyArray<Row> {
  const { latestRun, foldLabel, ...rest } = chat;
  return backgroundTurnRows(rows, {
    ...rest,
    runningRunId: latestRun && isAnswering(latestRun) ? latestRun.runId : null,
    roleOf,
    say,
    foldRow: ({ runId, count, open }, first) => ({
      type: "run-fold",
      id: `run-fold:${runId}`,
      createdAt: first.createdAt,
      runId,
      label: foldLabel(count),
      expanded: open,
    }),
  });
}
