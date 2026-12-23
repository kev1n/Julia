import { MessageId, RunId, ScheduledTaskId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import type { MessagesTimelineRow } from "../../components/chat/MessagesTimeline.logic";
import type { ChatMessage } from "../../types";
import { captainRows } from "./captainRows";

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
const fold = (expanded: boolean): MessagesTimelineRow => ({
  kind: "turn-fold",
  id: "fold",
  createdAt: at,
  runId: run,
  label: "Worked for 2m",
  expanded,
});
const turn = (expanded: boolean) => [
  message("asked", "user", "is it stuck?"),
  fold(expanded),
  message("looking", "assistant", "Let me look."),
  message("said", "assistant", "It was. Fixed.\n\nNothing needed from you."),
];
const shown = (rows: ReadonlyArray<MessagesTimelineRow>, running: RunId | null = null) =>
  captainRows(rows, running).map((row) => (row.kind === "message" ? row.message.text : row.kind));

it("shows a turn's last message without its closing line, and the work only when opened", () => {
  expect(shown(turn(false))).toEqual(["is it stuck?", "It was. Fixed."]);
  expect(shown(turn(true))).toEqual(["is it stuck?", "Let me look.", "It was. Fixed."]);
  expect(captainRows(turn(false), null).at(-1)).toMatchObject({ captainWork: "hidden" });
});

it("says nothing while the captain works, and nothing for a turn that has nothing to tell", () => {
  expect(shown(turn(false), run)).toEqual(["is it stuck?"]);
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
  const last = () => captainRows(rows, null).at(-1) as { message: ChatMessage };
  expect(last().message).toBe(last().message);
});
