import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import {
  backgroundTurnRows,
  isBackgroundRun,
  type TurnRowRole,
  withoutAsks,
} from "./backgroundTurns.ts";

type Message = Parameters<typeof withoutAsks>[0] & { readonly id: MessageId };
type Row =
  | { readonly id: string; readonly message: Message }
  | { readonly id: string; readonly fold: string }
  | { readonly id: string; readonly failed: true }
  | { readonly id: string; readonly notice: string; readonly failing?: true };

const message = (
  run: string,
  by: "user" | "agent" | "wake",
  text: string,
  more: Partial<Message> = {},
): { readonly id: string; readonly message: Message } => ({
  id: `${run}-${by}`,
  message: {
    id: MessageId.make(`${run}-${by}`),
    role: by === "agent" ? "assistant" : "user",
    text,
    runId: RunId.make(run),
    createdBy: by === "wake" ? "agent" : "user",
    creationSource: by === "wake" ? "server" : "web",
    ...more,
  } as Message,
});
const asks = "Needs you (money): Pay?\nNeeds you (taste): Blue?";
const chat = [
  message("1", "user", "ship it"),
  message("1", "agent", `Queued.\n\n${asks}`),
  message("2", "wake", "checks passed"),
  message("2", "agent", `Merged.\n\n${asks}`),
  // A wake-up without a row of its own.
  message("3", "agent", asks),
  message("4", "wake", "deployed"),
  message("4", "agent", `Live.\n\n${asks}`),
];

const roleOf = (row: Row): TurnRowRole<Message> =>
  "message" in row
    ? { is: "message", message: row.message }
    : "notice" in row
      ? { is: "other", kept: row.failing === true, noticeOf: RunId.make(row.notice) }
      : "failed" in row
        ? { is: "other", kept: true }
        : { is: "fold", runId: RunId.make(row.fold) };

const show = (
  rows: ReadonlyArray<Row>,
  {
    open = [],
    running = null,
    showAll = false,
  }: { open?: string[]; running?: string | null; showAll?: boolean } = {},
) =>
  backgroundTurnRows<Row, Message>(rows, {
    runningRunId: running === null ? null : RunId.make(running),
    openRunIds: new Set(open.map((id) => RunId.make(id))),
    showAll,
    roleOf,
    say: (row, said) => ({ id: row.id, message: said }),
    foldRow: ({ runId, count }) => ({ id: runId, fold: `${count} updates` }),
  }).map((row) =>
    "message" in row
      ? row.message.text
      : "failed" in row
        ? "failed"
        : "notice" in row
          ? `notice ${row.notice}`
          : row.fold,
  );

it("folds background turns but the newest, and leaves asks to the notes", () => {
  expect(show(chat)).toEqual(["ship it", "Queued.", "2 updates", "deployed", "Live."]);
  expect(show(chat, { open: ["background:2-wake"] })).toEqual([
    "ship it",
    "Queued.",
    "2 updates",
    "checks passed",
    "Merged.",
    "deployed",
    "Live.",
  ]);
  // A search or a link finds the chat as it was written.
  expect(show(chat, { showAll: true })).toEqual(chat.map((row) => row.message.text));
});

it("never folds a turn a person wrote in, one that failed or the one that runs", () => {
  const rows = [
    ...chat.slice(0, 4),
    { id: "3-failed", failed: true as const },
    message("4", "wake", "deployed"),
    message("4", "user", "is it live?"),
    message("4", "agent", "Almost."),
    message("5", "wake", "tick"),
    message("5", "agent", "Looking."),
    message("6", "wake", "tock"),
  ];
  expect(show(rows, { running: "6" })).toEqual([
    "ship it",
    "Queued.",
    "checks passed",
    "Merged.",
    "failed",
    "deployed",
    "is it live?",
    "Almost.",
    "tick",
    "Looking.",
    "tock",
  ]);
});

it("keeps a turn whose work folds under a key of its own with its prompt", () => {
  const rows = [
    message("1", "user", "ship it"),
    { id: "fold", fold: "synthetic" },
    message("1", "agent", "Done."),
  ];
  expect(show([message("0", "user", "hi"), message("0", "agent", "Hi."), ...rows])).toEqual([
    "hi",
    "Hi.",
    "ship it",
    "synthetic",
    "Done.",
  ]);
});

it("shows a person's answer that is nothing but asks", () => {
  expect(show([message("1", "user", "anything left?"), message("1", "agent", asks)])).toEqual([
    "anything left?",
    asks,
  ]);
});

it("reads imported history, which has no runs, and keeps a reply that only carries a file", () => {
  const runless = { runId: null };
  const imported = [
    message("a", "agent", "Hello.", runless),
    message("b", "user", "hi", runless),
    message("c", "agent", "Yes?", runless),
  ];
  expect(show(imported)).toEqual(["Hello.", "hi", "Yes?"]);
  const file = message("2", "agent", asks, { attachments: [{}] });
  expect(show([...chat.slice(0, 2), file])).toEqual(["ship it", "Queued.", ""]);
});

it("gives each notice the turn it starts, also after one that got no reply", () => {
  const notice = (run: string, failing = false): Row => ({
    id: `notice-${run}`,
    notice: run,
    ...(failing ? { failing: true as const } : {}),
  });
  const rows = (failing: boolean) => [
    ...chat.slice(0, 2),
    notice("2", failing),
    notice("3"),
    message("3", "agent", "Checks passed."),
    notice("4"),
    message("4", "agent", "Live."),
  ];
  expect(show(rows(false))).toEqual(["ship it", "Queued.", "2 updates", "notice 4", "Live."]);
  // One that failed stays, and keeps nothing else in sight with it.
  expect(show(rows(true))).toEqual([
    "ship it",
    "Queued.",
    "notice 2",
    "1 updates",
    "notice 4",
    "Live.",
  ]);
});

it("tells a run that a notice started from one a person wrote in", () => {
  const runOf = (row: Row) =>
    "message" in row ? row.message.runId : "notice" in row ? RunId.make(row.notice) : null;
  const rows: Row[] = [
    message("1", "user", "ship it"),
    { id: "during", notice: "1" },
    { id: "after", notice: "2" },
  ];
  const isWoken = (run: string) => isBackgroundRun(rows, RunId.make(run), runOf, roleOf);
  expect([isWoken("1"), isWoken("2"), isWoken("3")]).toEqual([false, true, false]);
});
