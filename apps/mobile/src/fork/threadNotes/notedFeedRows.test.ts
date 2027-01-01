import type { ThreadFeedMessage } from "@t3tools/client-runtime/work-log/thread-feed";
import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import type { PendingThreadFeedEntry } from "../../features/threads/pending-thread-feed";
import { notedFeedRows } from "./notedFeedRows";

const at = "2026-01-05T12:00:00.000Z";
const message = (run: string, by: "user" | "agent", text: string) =>
  ({
    type: "message",
    id: `${run}-${by}`,
    createdAt: at,
    message: {
      id: MessageId.make(`${run}-${by}`),
      role: by === "agent" ? "assistant" : "user",
      text,
      runId: RunId.make(run),
      streaming: false,
      createdAt: at,
      updatedAt: at,
    } as ThreadFeedMessage,
  }) as PendingThreadFeedEntry;

it("folds background turns on the phone and keeps an unchanged row the same object", () => {
  const rows = [
    message("1", "user", "ship it"),
    message("1", "agent", "Queued.\n\nNeeds you (money): Pay?"),
    message("2", "agent", "Merged."),
    message("3", "agent", "Live."),
  ];
  const chat = {
    latestRun: null,
    openRunIds: new Set<RunId>(),
    showAll: false,
    foldLabel: (count: number) => `${count} updates`,
  };
  const shown = notedFeedRows(rows, chat);
  expect(
    shown.map((row) =>
      row.type === "message" ? row.message.text : row.type === "run-fold" ? row.label : row.type,
    ),
  ).toEqual(["ship it", "Queued.", "1 updates", "Live."]);
  expect(notedFeedRows(rows, chat)[1]).toBe(shown[1]);
});
