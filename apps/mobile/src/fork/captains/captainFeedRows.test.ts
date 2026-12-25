import { captainChatToolCalls } from "@t3tools/client-runtime/state/captain-rows";
import {
  buildThreadFeed,
  deriveThreadFeedPresentation,
  messageFoldRunId,
  type ThreadFeedLatestRun,
} from "@t3tools/client-runtime/work-log/thread-feed";
import {
  MessageId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { captainFeedRows, hiddenRunId } from "./captainFeedRows";

const threadId = ThreadId.make("ops");
const run = RunId.make("run-1");
const at = "2026-01-05T12:00:00.000Z";

const base = (id: string, runId = run) => ({
  id: TurnItemId.make(id),
  threadId,
  runId,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "completed" as const,
  title: null,
  startedAt: DateTime.makeUnsafe(at),
  completedAt: DateTime.makeUnsafe(at),
  updatedAt: DateTime.makeUnsafe(at),
});
const wrote = (id: string, text: string, scheduledTaskId?: string): OrchestrationV2TurnItem => ({
  ...base(id),
  type: "user_message",
  messageId: MessageId.make(id),
  createdBy: "user",
  creationSource: "mobile",
  inputIntent: "turn_start",
  text,
  attachments: [],
  ...(scheduledTaskId ? { scheduledTaskId: ScheduledTaskId.make(scheduledTaskId) } : {}),
});
const said = (id: string, text: string): OrchestrationV2TurnItem => ({
  ...base(id),
  type: "assistant_message",
  messageId: MessageId.make(id),
  text,
  streaming: false,
});
const ran = (
  id: string,
  status: "completed" | "failed" = "completed",
): OrchestrationV2TurnItem => ({
  ...base(id),
  type: "command_execution",
  status,
  input: "ls",
  output: "",
  exitCode: status === "failed" ? 1 : 0,
});
const turn = [
  wrote("asked", "is it stuck?"),
  said("looking", "Let me look."),
  ran("command"),
  said("reply", "It was. Fixed.\n\nNothing needed from you."),
];

const latest = (status: ThreadFeedLatestRun["status"]): ThreadFeedLatestRun => ({
  runId: run,
  status,
  startedAt: at,
  completedAt: status === "running" ? null : at,
});

/** The rows of a captain's chat, over the feed that any chat on the phone has. */
function rowsOf(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  {
    openRunIds = [] as ReadonlyArray<RunId>,
    latestRunId = run,
    status = "completed" as ThreadFeedLatestRun["status"],
    toolCalls = "showAll" as ToolCallVisibility,
  } = {},
) {
  const feed = buildThreadFeed(
    items.map((item, position) => ({
      position,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item: { ...item, ordinal: position },
    })),
  );
  const workingSince = status === "running" ? at : null;
  const rows = deriveThreadFeedPresentation(
    feed,
    { ...latest(status), runId: latestRunId },
    new Set(openRunIds),
    new Set(),
    workingSince,
    false,
    undefined,
    { toolCallVisibility: captainChatToolCalls(true, toolCalls), revealedMessageId: null },
  );
  const show = () =>
    captainFeedRows(rows, {
      latestRun: { ...latest(status), runId: latestRunId },
      workingSince,
      openRunIds: new Set(openRunIds),
    });
  return {
    feed,
    rows,
    show,
    shown: show().map((row) => (row.type === "message" ? row.message.text : row.type)),
  };
}

it("shows a turn's last reply without its closing line, and its work only when opened", () => {
  const closed = rowsOf(turn);
  expect(closed.shown).toEqual(["is it stuck?", "It was. Fixed."]);
  // The list draws a row again when it is another object.
  expect(closed.show()).toEqual(closed.show());
  expect(closed.show().at(-1)).toBe(closed.show().at(-1));
  expect(closed.show().at(-1)).toMatchObject({ captainWork: { runIds: [run], open: false } });
  // The day stands above its first text only.
  expect(closed.show().map((row) => row.startsDay === true)).toEqual([true, false]);
  expect(rowsOf(turn, { openRunIds: [run] }).shown).toEqual([
    "is it stuck?",
    "Let me look.",
    "activity-group",
    "It was. Fixed.",
  ]);
});

it("opens the work where tool calls are hidden", () => {
  const toolCalls = "zen";
  expect(rowsOf(turn, { toolCalls }).show().at(-1)).toMatchObject({
    captainWork: { runIds: [run] },
  });
  expect(rowsOf(turn, { toolCalls, openRunIds: [run] }).shown).toContain("activity-group");
});

it("shows what no person wrote with the work it led to, and replies in a row as one speaker's", () => {
  const next = RunId.make("run-2");
  const told = {
    ...wrote("told", "From a script: the build is red."),
    runId: next,
    createdBy: "agent",
    creationSource: "mcp",
  } as OrchestrationV2TurnItem;
  const items = [
    ...turn,
    told,
    { ...ran("look"), runId: next },
    { ...said("red", "It is red."), runId: next },
  ];
  const marks = (open: ReadonlyArray<RunId>) =>
    rowsOf(items, { openRunIds: open, latestRunId: next })
      .show()
      .map((row) =>
        row.type === "message"
          ? [row.message.text, row.unnamed !== true, row.faceless !== true]
          : row.type,
      );
  expect(marks([])).toEqual([
    ["is it stuck?", true, true],
    ["It was. Fixed.", true, false],
    ["It is red.", false, true],
  ]);
  expect(marks([next])).toEqual([
    ["is it stuck?", true, true],
    ["It was. Fixed.", true, true],
    ["From a script: the build is red.", true, true],
    "activity-group",
    ["It is red.", false, true],
  ]);
});

it("shows what search finds in a message that is left out, once its turn is open", () => {
  const next = RunId.make("run-2");
  const told = {
    ...wrote("told", "From a script: the build is red."),
    runId: next,
    createdBy: "agent",
    creationSource: "mcp",
  } as OrchestrationV2TurnItem;
  const items = [
    ...turn,
    told,
    { ...ran("look"), runId: next },
    { ...said("quiet", "Nothing needed from you."), runId: next },
  ];
  const closed = rowsOf(items, { latestRunId: next });
  expect(closed.shown).toEqual(["is it stuck?", "It was. Fixed."]);
  expect(hiddenRunId(closed.feed, "asked")).toBeNull();
  for (const id of ["told", "quiet"]) {
    const openRunIds = [hiddenRunId(closed.feed, id)!];
    const open = rowsOf(items, { latestRunId: next, openRunIds });
    expect(open.show().map((row) => row.type === "message" && row.message.id)).toContain(id);
  }
});

it("opens the work right before a left-out reply of a run that was steered", () => {
  const steer = { ...wrote("steer", "and the other one"), inputIntent: "steer" };
  const items = [
    wrote("asked", "fix it"),
    ran("first"),
    steer as OrchestrationV2TurnItem,
    ran("second"),
    said("quiet", "Nothing needed from you."),
  ];
  const { feed, rows } = rowsOf(items);
  const open = rowsOf(items, { openRunIds: [messageFoldRunId(feed, "quiet", rows)!] });
  const ids = open.show().map((row) => {
    if (row.type === "message") return row.message.id;
    return row.type === "activity-group" ? row.activities[0]!.projectedItem.item.id : row.type;
  });
  expect(ids).toEqual(["asked", "run-fold", "steer", "second", "quiet"]);
});

it("types while the captain works, and shows nothing for a turn that has nothing to tell", () => {
  expect(rowsOf(turn, { status: "running" }).shown).toEqual(["is it stuck?", "thinking"]);
  expect(
    rowsOf([
      wrote("woken", "Look at the queue", "nightly"),
      said("quiet", "Nothing needed from you."),
    ]).shown,
  ).toEqual([]);
});

it("keeps what failed and what asks the user something, not a command that only failed", () => {
  const items: OrchestrationV2TurnItem[] = [
    wrote("asked", "deploy it"),
    ran("command", "failed"),
    {
      ...base("crash"),
      type: "error",
      status: "failed",
      failure: { class: "provider_error", message: "The provider stopped." },
    } as unknown as OrchestrationV2TurnItem,
    {
      ...base("key"),
      type: "secret_request",
      status: "waiting",
      label: "Deploy key",
      reason: "To deploy",
    } as unknown as OrchestrationV2TurnItem,
  ];
  const kept = rowsOf(items, { status: "failed" })
    .show()
    .map((row) =>
      row.type === "activity-group" ? row.activities[0]!.projectedItem.item.id : row.type,
    );
  expect(kept).toEqual(["message", "run-fold", "crash", "key"]);
});
