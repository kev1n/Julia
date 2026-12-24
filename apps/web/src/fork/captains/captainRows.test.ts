import type { Answered } from "@t3tools/client-runtime/state/need-queue";
import { MessageId, RunId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { LIMIT_FAILOVER_PROMPT } from "@t3tools/shared/automaticPrompts";
import { expect, it } from "vite-plus/test";

import type { MessagesTimelineRow } from "../../components/chat/MessagesTimeline.logic";
import type { TimelineEntry } from "../../session-logic";
import type { ChatMessage } from "../../types";
import { captainRows, hiddenRunId, newestAnswers } from "./captainRows";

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
  openRunIds: new Set<RunId>(),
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
    captainWork: { runIds: [run], open: false },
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
    captainWork: { runIds: ["run-1:steer:1"], open: false },
  });
});

const agent = { createdBy: "agent", creationSource: "mcp" } as const;
const second = RunId.make("run-2");
const textsOf = (rows: ReadonlyArray<MessagesTimelineRow>) =>
  rows.map((row) => (row.kind === "message" ? row.message.text : row.kind));

it("leaves out what no person wrote, and keeps the captain's reply to it", () => {
  const left: ReadonlyArray<[string, string, Partial<ChatMessage>]> = [
    ["fleet", '[Fleet message from box, thread "Docs"]\n\nDone.', agent],
    ["crew", "Merged.", { ...agent, senderThreadId: ThreadId.make("docs") }],
    ["report", "[Crew report: 1 thread]", { createdBy: "agent", creationSource: "server" }],
    ["woken", "Look at the queue", { scheduledTaskId: ScheduledTaskId.make("nightly") }],
    ["fork:thread-length:ops:25", "Split it now.", { createdBy: "user", creationSource: "server" }],
    ["moved", LIMIT_FAILOVER_PROMPT, { createdBy: "user", creationSource: "server" }],
  ];
  for (const [id, text, more] of left)
    expect(
      shown([message(id, "user", text, more), fold(false), message("said", "assistant", "Noted.")]),
    ).toEqual(["Noted."]);
  const people: ReadonlyArray<[string, Partial<ChatMessage>]> = [
    ["is it stuck?", { createdBy: "user", creationSource: "mobile" }],
    ["You asked (choice): Ship it?\n\nThe user's answer: Yes", { creationSource: "server" }],
  ];
  for (const [text, more] of people)
    expect(shown([message("wrote", "user", text, more)])).toEqual([text]);
});

it("opens everything that led to a reply from its one portrait", () => {
  const during = RunId.make("run-1:steer:told");
  const rows = (open: boolean) => [
    message("asked", "user", "fix it"),
    fold(open),
    message("told", "user", "The build is red.", agent),
    fold(open, during),
    message("said", "assistant", "Fixed."),
  ];
  const last = (open: boolean) => captainRows(rows(open), chat()).at(-1);
  expect(shown(rows(false))).toEqual(["fix it", "Fixed."]);
  expect(last(false)).toMatchObject({ captainWork: { runIds: [run, during], open: false } });
  expect(shown(rows(true))).toEqual([
    "fix it",
    "turn-fold",
    "The build is red.",
    "turn-fold",
    "Fixed.",
  ]);
  expect(last(true)).toMatchObject({ captainWork: { runIds: [run, during], open: true } });
});

it("opens a message that the captain answered without any work", () => {
  const rows = [
    message("told", "user", "The build is green.", agent),
    message("said", "assistant", "Good."),
  ];
  expect(shown(rows)).toEqual(["Good."]);
  expect(captainRows(rows, chat())).toMatchObject([
    { captainWork: { runIds: [run], open: false } },
  ]);
  const open = captainRows(rows, { ...chat(), openRunIds: new Set([run]) });
  expect(textsOf(open)).toEqual(["The build is green.", "Good."]);
  expect(open.at(-1)).toMatchObject({ captainWork: { runIds: [run], open: true } });
});

it("shows the name and the portrait once for replies that follow each other", () => {
  const rows = (open: boolean) => [
    message("asked", "user", "fix it"),
    message("one", "assistant", "On it."),
    message("told", "user", "The build is red.", { ...agent, runId: second }),
    fold(open, second),
    message("two", "assistant", "It is red.", { runId: second }),
    message("told again", "user", "Green.", { ...agent, runId: RunId.make("run-3") }),
    message("three", "assistant", "Green now.", { runId: RunId.make("run-3") }),
  ];
  const marks = (open: boolean) =>
    captainRows(rows(open), chat()).flatMap((row) =>
      row.kind === "message" && row.message.role === "assistant"
        ? [[row.message.text, row.unnamed !== true, row.faceless !== true]]
        : [],
    );
  expect(marks(false)).toEqual([
    ["On it.", true, false],
    ["It is red.", false, false],
    ["Green now.", false, true],
  ]);
  // With one of them open, each has the way into its own work.
  expect(marks(true).map(([, named, faced]) => [named, faced])).toEqual([
    [true, true],
    [false, true],
    [false, true],
  ]);
  const apart = [
    message("one", "assistant", "On it."),
    message("asked", "user", "and?", { runId: second }),
    message("two", "assistant", "Done.", { runId: second }),
  ];
  for (const row of captainRows(apart, chat())) expect(row).not.toMatchObject({ faceless: true });
});

it("shows what search finds in a message that is left out, once its turn is open", () => {
  const rows = [
    message("asked", "user", "fix it"),
    message("on it", "assistant", "Fixed."),
    message("told", "user", "The build is red.", { ...agent, runId: second }),
    fold(false, `${second}:steer:x`),
    message("quiet", "assistant", "Nothing needed from you.", { runId: second }),
  ];
  const entries = rows as unknown as ReadonlyArray<TimelineEntry>;
  expect(shown(rows)).toEqual(["fix it", "Fixed."]);
  expect(["asked", "on it"].map((id) => hiddenRunId(entries, id, null))).toEqual([
    undefined,
    undefined,
  ]);
  for (const id of ["told", "quiet"]) {
    const openRunIds = new Set([hiddenRunId(entries, id, null)!]);
    expect(captainRows(rows, { ...chat(), openRunIds }).map((row) => row.id)).toContain(id);
  }
});

it("opens the work right before a left-out reply of a run that was steered", () => {
  const later = RunId.make("run-1:steer:steer");
  const rows = (open: boolean) => [
    message("asked", "user", "fix it"),
    fold(false),
    message("steer", "user", "and the other one"),
    fold(open, later),
    message("look", "assistant", "Looking."),
    message("quiet", "assistant", "Nothing needed from you."),
  ];
  const entries = rows(false) as unknown as ReadonlyArray<TimelineEntry>;
  expect(hiddenRunId(entries, "quiet", new Map([["look", later]]))).toBe(later);
  const shownIds = captainRows(rows(true), { ...chat(), openRunIds: new Set([later]) });
  expect(shownIds.map(({ id }) => id)).toEqual([
    "asked",
    `fold:${run}`,
    "steer",
    `fold:${later}`,
    "look",
    "quiet",
  ]);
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
