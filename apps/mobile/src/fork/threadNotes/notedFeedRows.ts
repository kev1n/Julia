/** Fork: a chat beside its thread's notes, over the phone's rows. Its rule is in client-runtime. */
import {
  backgroundTurnRows,
  isBackgroundRun,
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

/** A helper that failed, or a notice of something that did, such as the checks of a pull request. */
const tellsFailure = (row: Row) =>
  row.type === "activity-group" &&
  row.activities.some(
    ({ projectedItem: { item } }) =>
      (item.type === "subagent" && item.status === "failed") ||
      (item.type === "notification" && item.outcome === "failed"),
  );

const noticeOf = (row: Row) => {
  const first = row.type === "activity-group" ? row.activities[0] : undefined;
  return first?.projectedItem.item.type === "notification" ? first.runId : undefined;
};

const roleOf = (row: Row): TurnRowRole<ThreadFeedMessage> =>
  row.type === "message"
    ? { is: "message", message: row.message }
    : row.type === "run-fold"
      ? { is: "fold", runId: row.runId }
      : { is: "other", kept: tellsFailure(row) || isKept(row), noticeOf: noticeOf(row) };

const runOf = (row: Row) =>
  row.type === "message"
    ? row.message.runId
    : row.type === "activity-group"
      ? (row.activities[0]?.runId ?? null)
      : null;

/** Whether the run that is live now was started by something other than a person. */
export const isBackgroundWork = (rows: ReadonlyArray<Row>, run: ThreadFeedLatestRun | null) =>
  run !== null && isAnswering(run) && isBackgroundRun(rows, run.runId, runOf, roleOf);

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
