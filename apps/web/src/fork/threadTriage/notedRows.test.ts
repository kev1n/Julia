import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import type { MessagesTimelineRow } from "../../components/chat/MessagesTimeline.logic";
import { notedRows } from "./notedRows";

const createdAt = "2026-01-05T12:00:00.000Z";
const message = (run: string, role: "user" | "assistant", text: string, wokenBy = {}) =>
  ({
    kind: "message",
    id: `${run}-${role}`,
    createdAt,
    message: {
      id: MessageId.make(`${run}-${role}`),
      role,
      text,
      runId: RunId.make(run),
      ...wokenBy,
      createdAt,
    },
  }) as unknown as MessagesTimelineRow;
const helper = (status: "failed" | "completed") =>
  ({
    kind: "event",
    id: `helper-${status}`,
    createdAt,
    projectedItem: { item: { type: "subagent", status } },
  }) as unknown as MessagesTimelineRow;

it("keeps a background turn whose helper failed in sight", () => {
  const shown = (status: "failed" | "completed") =>
    notedRows(
      [
        message("1", "user", "ship it"),
        message("1", "assistant", "On it."),
        message("2", "user", "helper done", { createdBy: "agent", creationSource: "server" }),
        helper(status),
        message("2", "assistant", "A helper reported."),
        message("3", "assistant", "Live."),
      ],
      {
        runningRunId: null,
        openRunIds: new Set(),
        pendingApprovalRequestIds: new Set(),
        showAll: false,
        foldLabel: (count) => `${count} updates`,
      },
    ).map((row) => row.id);
  expect(shown("completed")).not.toContain("helper-completed");
  expect(shown("failed")).toEqual(expect.arrayContaining(["helper-failed", "2-assistant"]));
});
