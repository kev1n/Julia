/** Fork: a captain's chat as texts, over the phone's rows. Its rule is in client-runtime. */
import {
  captainRows,
  type CaptainRowRole,
  type CaptainText,
  leftOutRunId,
} from "@t3tools/client-runtime/state/captain-rows";
import { type Answered, placeAnswers } from "@t3tools/client-runtime/state/need-queue";
import {
  LIVE_ACTIVITY_ROW_ID,
  type ThreadFeedEntry,
  type ThreadFeedLatestRun,
  type ThreadFeedMessage,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type { RunId } from "@t3tools/contracts";

import type {
  PendingThreadFeedEntry,
  ThreadFeedRow,
} from "../../features/threads/pending-thread-feed";

type Row = PendingThreadFeedEntry;

/** What is neither said nor work: it failed, or it asks the user something. */
function isKept(row: Exclude<Row, { type: "message" | "run-fold" }>): boolean {
  switch (row.type) {
    case "activity-group":
      return row.activities.some(({ projectedItem: { item } }) => {
        switch (item.type) {
          // A command that failed is work; an error that ended or held the turn is not.
          case "error":
          case "compaction":
            return item.status === "failed";
          // An approval or a question that holds the run has its card above the message box.
          case "secret_request":
          case "feedback_request":
          case "handoff_request":
          case "link_request":
          case "proposed_plan":
            return true;
          default:
            return false;
        }
      });
    case "html-render":
    case "home-widget":
    case "sent-message":
    case "mcp-app":
      return true;
    default:
      return false;
  }
}

const roleOf = (row: Row): CaptainRowRole<ThreadFeedMessage> =>
  row.type === "message"
    ? { is: "message", message: row.message }
    : row.type === "run-fold" && row.workingSince === undefined && row.agentsOnly !== true
      ? { is: "fold", runId: row.runId, open: row.expanded, unloaded: row.deferredWorkItemIds }
      : { is: "other", kept: row.type !== "run-fold" && isKept(row) };

/** The list draws a row again when it is another object, so an unchanged one stays the same. */
const texts = new WeakMap<Row, { readonly text: CaptainText<ThreadFeedMessage>; row: Row }>();

function say(row: Row, text: CaptainText<ThreadFeedMessage>): Row {
  if (row.type !== "message") return row;
  const known = texts.get(row);
  if (
    known?.text.message === text.message &&
    known.text.startsDay === text.startsDay &&
    known.text.work === text.work &&
    known.text.named === text.named &&
    known.text.faced === text.faced &&
    known.text.answeredAbove.length === text.answeredAbove.length &&
    known.text.answeredAbove.every((each, index) => each === text.answeredAbove[index])
  )
    return known.row;
  const said: Row = {
    ...row,
    message: text.message,
    ...(text.startsDay ? { startsDay: true } : {}),
    ...(text.work ? { captainWork: text.work } : {}),
    ...(text.answeredAbove.length > 0 ? { answeredAbove: text.answeredAbove } : {}),
    ...(text.named ? {} : { unnamed: true }),
    ...(text.faced ? {} : { faceless: true }),
  };
  texts.set(row, { text, row: said });
  return said;
}

const ANSWERING = new Set(["preparing", "starting", "running"]);

const messageOf = (row: ThreadFeedRow) => (row.type === "message" ? row.message : null);

/** What the user answered after everything the chat shows. */
export const newestAnswers = (
  rows: ReadonlyArray<ThreadFeedRow>,
  answered: ReadonlyArray<Answered>,
) => placeAnswers(rows, answered, messageOf).newest;

/** The turn to open for a message that only its work shows. */
export function hiddenRunId(feed: ReadonlyArray<ThreadFeedEntry>, messageId: string) {
  const entry = feed.find((each) => each.type === "message" && each.message.id === messageId);
  return entry?.type === "message" ? leftOutRunId(entry.message) : null;
}

export function captainFeedRows(
  rows: ReadonlyArray<Row>,
  chat: {
    readonly latestRun: ThreadFeedLatestRun | null;
    readonly workingSince: string | null;
    /** The turns whose work the user opened. */
    readonly openRunIds: ReadonlySet<RunId>;
    /** What the user answered in this chat; the answers go to whoever asked, so no row has them. */
    readonly answered: ReadonlyArray<Answered>;
  },
): ReadonlyArray<Row> {
  const { latestRun, workingSince, openRunIds, answered } = chat;
  const kept = captainRows(rows, {
    runningRunId: latestRun && ANSWERING.has(latestRun.status) ? latestRun.runId : null,
    openRunIds,
    answered,
    roleOf,
    say,
  });
  // Drawn as a typing bubble. The run's own rows for its work come and go.
  if (workingSince !== null && latestRun?.status !== "preparing")
    kept.push({
      type: "thinking",
      id: LIVE_ACTIVITY_ROW_ID,
      createdAt: workingSince,
      runId: latestRun?.runId ?? null,
    });
  return kept;
}
