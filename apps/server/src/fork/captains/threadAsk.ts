/**
 * Fork: the user answers one of a thread's stored asks. The thread gets the answer with its
 * question; the other asks stay, since this is no message the user typed in the thread
 * (`isTypedPrompt`), which would clear them all.
 */
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { type ForkAnswerThreadAskInput, ForkAskError } from "@t3tools/contracts/forkAsks";
import { type ThreadTriage } from "@t3tools/contracts/threadTriage";
import * as Effect from "effect/Effect";

import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { withoutAsk } from "./crewRules.ts";

function answerText(
  triage: ThreadTriage,
  { ask, answer }: Pick<ForkAnswerThreadAskInput, "ask" | "answer">,
): string {
  const open = withoutAsk(triage, ask).needs ?? [];
  return [
    `You asked (${ask.kind}): ${ask.text}`,
    `The user's answer: ${answer}`,
    ...(open.length === 0
      ? []
      : [
          `Still waiting for an answer, so repeat them when you end your turn:\n${open
            .map(({ kind, text }) => `- Needs you (${kind}): ${text}`)
            .join("\n")}`,
        ]),
  ].join("\n\n");
}

export const answerThreadAsk = Effect.fn("captains.answerThreadAsk")(
  function* (input: ForkAnswerThreadAskInput) {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const { commandId, threadId, ask } = input;
    const shell = yield* threads.getThreadShell(threadId);
    if (shell?.triage == null || shell.deletedAt !== null) {
      return yield* new ForkAskError({ message: "This thread asks nothing." });
    }
    const isOpen = shell.triage.needs?.some(
      ({ kind, text }) => kind === ask.kind && text === ask.text,
    );
    if (!isOpen) {
      // A retry whose first try got through; the ask is gone because it was answered.
      if (yield* threads.hasReceipt(commandId)) return {};
      return yield* new ForkAskError({ message: "This ask is no longer open." });
    }
    yield* threads.sendToThread({
      projectId: shell.projectId,
      commandId,
      threadId,
      messageId: MessageId.make(`message:${commandId}`),
      text: answerText(shell.triage, input),
      attachments: [],
      mode: "auto",
      createdBy: "user",
      creationSource: "server",
    });
    yield* threads.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make(`${commandId}:answered`),
      threadId,
      triageAnswered: ask,
    });
    return {};
  },
  Effect.mapError((error) =>
    error._tag === "ForkAskError" ? error : new ForkAskError({ message: error.message }),
  ),
);
