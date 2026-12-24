import type { Answered } from "@t3tools/client-runtime/state/need-queue";
import { MessageId, RunId, ScheduledTaskId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import type { MessagesTimelineRow } from "../../components/chat/MessagesTimeline.logic";
import type { ChatMessage } from "../../types";
import { captainRows, newestAnswers } from "./captainRows";

const run = RunId.make("run-1");
const at = "2026-01-05T12:00:00.000Z";

const message = (
  id: string,
  role: ChatMessage["role"],
  text: string,
  more: Partial<ChatMessage> = {},
): MessagesTimelineRow => ({
  kind: "message",
  id,
  createdAt: at,
  message: {
    id: MessageId.make(id),
    role,
    text,
    runId: run,
    streaming: false,
    createdAt: at,
    updatedAt: at,
    ...more,
  },
  showAssistantMeta: role === "assistant",
  showAssistantCopyButton: false,
  assistantCopyStreaming: false,
});
const fold = (expanded: boolean, foldId: string = run): MessagesTimelineRow => ({
  kind: "turn-fold",
  id: `fold:${foldId}`,
  createdAt: at,
  runId: RunId.make(foldId),
  label: "Worked for 2m",
  expanded,
});
const turn = (expanded: boolean) => [
  message("asked", "user", "is it stuck?"),
  fold(expanded),
  message("looking", "assistant", "Let me look."),
  message("said", "assistant", "It was. Fixed.\n\nNothing needed from you."),
];
const chat = (runningRunId: RunId | null = null) => ({
  runningRunId,
  pendingApprovalRequestIds: new Set(["held"]),
  answered: [],
});
const shown = (rows: ReadonlyArray<MessagesTimelineRow>, running: RunId | null = null) =>
  captainRows(rows, chat(running)).map((row) =>
    row.kind === "message" ? row.message.text : row.kind,
  );

it("shows a turn's last message without its closing line, and the work only when opened", () => {
  expect(shown(turn(false))).toEqual(["is it stuck?", "It was. Fixed."]);
  expect(shown(turn(true))).toEqual([
    "is it stuck?",
    "turn-fold",
    "Let me look.",
    "It was. Fixed.",
  ]);
  expect(captainRows(turn(false), chat()).at(-1)).toMatchObject({
    captainWork: { foldId: run, shown: false },
  });
});

it("says nothing while the captain works, and nothing for a turn that has nothing to tell", () => {
  // A turn gets its fold when it ends.
  const working = turn(false).filter(({ kind }) => kind !== "turn-fold");
  expect(shown(working, run)).toEqual(["is it stuck?"]);
  expect(
    shown([
      message("woken", "user", "Look at the queue", {
        scheduledTaskId: ScheduledTaskId.make("nightly"),
      }),
      message("quiet", "assistant", "Nothing needed from you."),
    ]),
  ).toEqual([]);
});

it("keeps a row's message the same object while nothing changes", () => {
  const rows = turn(false);
  const last = () => captainRows(rows, chat()).at(-1) as { message: ChatMessage };
  expect(last().message).toBe(last().message);
});

it("opens the work after a steer from its own reply, and leaves a way in where no reply came", () => {
  const steered = [
    message("asked", "user", "fix it"),
    fold(false),
    message("steer", "user", "and the other one"),
    fold(false, "run-1:steer:1"),
    message("said", "assistant", "Both fixed."),
  ];
  expect(shown(steered)).toEqual(["fix it", "turn-fold", "and the other one", "Both fixed."]);
  expect(captainRows(steered, chat()).at(-1)).toMatchObject({
    captainWork: { foldId: "run-1:steer:1", shown: false },
  });
});

it("keeps the replies of two runs whose work is in one fold", () => {
  const own = RunId.make("run-2");
  const rows = [
    message("asked", "user", "fix it"),
    fold(false),
    message("said", "assistant", "Fixed."),
    message("later", "assistant", "The check passed too.", { runId: own }),
  ];
  expect(shown(rows)).toEqual(["fix it", "Fixed.", "The check passed too."]);
});

it("keeps every reply of turns that have no run", () => {
  expect(
    shown([
      message("q1", "user", "one?", { runId: null }),
      message("a1", "assistant", "One.", { runId: null }),
      message("q2", "user", "two?", { runId: null }),
      message("a2", "assistant", "Two.", { runId: null }),
    ]),
  ).toEqual(["one?", "One.", "two?", "Two."]);
});

it("keeps what holds or ended the turn, and drops a command that only failed", () => {
  const work = (id: string, entry: object) =>
    ({
      kind: "work",
      id,
      createdAt: at,
      isExpandedToolGroup: false,
      groupedEntries: [{ id, createdAt: at, label: id, tone: "error", ...entry }],
    }) as unknown as MessagesTimelineRow;
  const rows = [
    message("asked", "user", "deploy it"),
    work("command", { itemType: "command_execution", toolLifecycleStatus: "failed" }),
    work("approval", { projectedItem: { item: { type: "approval_request", requestId: "held" } } }),
    work("crash", { sourceActivityKind: "runtime.error" }),
  ];
  expect(captainRows(rows, chat(run)).map(({ id }) => id)).toEqual(["asked", "approval", "crash"]);
});

it("keeps an answer where it was given, until its own message takes its place", () => {
  const given = (question: string, answer: string): Answered => ({
    key: question,
    captain: "ops",
    by: { name: "Ops", face: null },
    question,
    answer,
    after: at,
  });
  const later = (id: string, text: string, more: Partial<ChatMessage> = {}) => ({
    ...message(id, "user", text, more),
    createdAt: "2026-01-05T12:05:00.000Z",
  });
  const answered = [given("Ship it?", "Yes"), given("Pay?", "No")];
  const place = (rows: ReadonlyArray<MessagesTimelineRow>) => ({
    above: captainRows(rows, { ...chat(), answered }).map((row) =>
      row.kind === "message" ? (row.answeredAbove ?? []).map(({ answer }) => answer) : [],
    ),
    newest: newestAnswers(rows, answered).map(({ answer }) => answer),
  });
  const before = message("asked", "user", "is it stuck?");
  expect(place([before])).toEqual({ above: [[]], newest: ["Yes", "No"] });
  expect(place([before, later("next", "and now?")])).toEqual({
    above: [[], ["Yes", "No"]],
    newest: [],
  });
  const arrived = later("sent", "You asked (choice): Ship it?\n\nThe user's answer: Yes", {
    creationSource: "server",
  });
  expect(place([before, arrived])).toEqual({ above: [[], ["No"]], newest: [] });
});
