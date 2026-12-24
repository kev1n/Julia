/** Fork: sends the user's answer to one ask; every other ask stays (FORK.md "Captains"). */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { ThreadAsk } from "@t3tools/client-runtime/state/captains";
import type { OutsideNeed } from "@t3tools/client-runtime/state/needs-you";
import type { ThreadPendingUserInput } from "@t3tools/client-runtime/state/thread-requests";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { CommandId } from "@t3tools/contracts";
import { getMessages, msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { newMessageId, randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { threadEnvironment } from "../../state/threads";
import type { AskAnswer } from "./useAsk";
import { forkAsks } from "./captainsState";

async function reportAnswer(result: AtomCommandResult<unknown, unknown>): Promise<boolean> {
  if (result._tag === "Success") return true;
  if (isAtomCommandInterrupted(result)) return false;
  const m = await getMessages();
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Your answer was not sent")),
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
    }),
  );
  return false;
}

/** The server sends it to the thread with its question and keeps the thread's other asks. */
export async function answerSentence(
  thread: EnvironmentThreadShell,
  ask: Extract<ThreadAsk, { type: "sentence" }>,
  answer: string,
): Promise<boolean> {
  return reportAnswer(
    await runAtomCommand(
      appAtomRegistry,
      forkAsks.answerThreadAsk,
      {
        environmentId: thread.environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          threadId: thread.id,
          ask: { kind: ask.kind, text: ask.text },
          answer,
        },
      },
      { reportFailure: false },
    ),
  );
}

export async function answerOutside(need: OutsideNeed, answer: AskAnswer): Promise<boolean> {
  return reportAnswer(
    await runAtomCommand(
      appAtomRegistry,
      forkAsks.answerOutsideAsk,
      {
        environmentId: need.environmentId,
        input: {
          sourceId: need.source.id,
          askId: need.ask.id,
          ...("option" in answer ? { optionId: answer.option.value } : { text: answer.words }),
        },
      },
      { reportFailure: false },
    ),
  );
}

/** Answers a question that holds the thread's run, when it asks one thing. */
export async function answerQuestion(
  thread: EnvironmentThreadShell,
  request: ThreadPendingUserInput,
  answer: string,
): Promise<boolean> {
  const question = request.questions[0]!;
  return reportAnswer(
    await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.respondToUserInput,
      {
        environmentId: thread.environmentId,
        input: {
          threadId: thread.id,
          requestId: request.requestId,
          answers: { [question.id]: answer },
        },
      },
      { reportFailure: false },
    ),
  );
}

/** Sends words that no question takes any more as an ordinary message. */
export async function sendToChat(thread: EnvironmentThreadShell, text: string): Promise<boolean> {
  return reportAnswer(
    await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.startTurn,
      {
        environmentId: thread.environmentId,
        input: {
          threadId: thread.id,
          message: { messageId: newMessageId(), role: "user", text, attachments: [] },
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
        },
      },
      { reportFailure: false },
    ),
  );
}
