/** Fork: sends the user's answer to one ask; every other ask stays (FORK.md "Captains"). */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { AskOption } from "@t3tools/client-runtime/state/ask-options";
import type { ThreadAsk } from "@t3tools/client-runtime/state/captains";
import type { OutsideNeed } from "@t3tools/client-runtime/state/needs-you";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ThreadPendingUserInput } from "@t3tools/client-runtime/state/thread-requests";
import { CommandId } from "@t3tools/contracts";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadEnvironment } from "../../state/threads";
import { forkAsks } from "./captainsState";

export type AskAnswer = { readonly option: AskOption } | { readonly words: string };

/** Sends an answer and says whether it arrived; a failure has already been shown. */
export type SendAnswer = (answer: AskAnswer) => Promise<boolean>;

const answerWords = (answer: AskAnswer) =>
  "option" in answer ? answer.option.value : answer.words;

async function reportAnswer(result: AtomCommandResult<unknown, unknown>): Promise<boolean> {
  if (result._tag === "Success") return true;
  if (isAtomCommandInterrupted(result)) return false;
  const m = await getMessages();
  Dialog.alert(
    m(msg("Your answer was not sent")),
    thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
  );
  return false;
}

/** The server sends it to the thread with its question and keeps the thread's other asks. */
export const answerSentence =
  (
    thread: EnvironmentThreadShell,
    ask: Extract<ThreadAsk, { readonly type: "sentence" }>,
  ): SendAnswer =>
  async (answer) =>
    reportAnswer(
      await runAtomCommand(
        appAtomRegistry,
        forkAsks.answerThreadAsk,
        {
          environmentId: thread.environmentId,
          input: {
            commandId: CommandId.make(uuidv4()),
            threadId: thread.id,
            ask: { kind: ask.kind, text: ask.text },
            answer: answerWords(answer),
          },
        },
        { reportFailure: false },
      ),
    );

export const answerOutside =
  (need: OutsideNeed): SendAnswer =>
  async (answer) =>
    reportAnswer(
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

/** Answers a question that holds the thread's run, when it asks one thing. */
export const answerQuestion =
  (thread: EnvironmentThreadShell, request: ThreadPendingUserInput): SendAnswer =>
  async (answer) =>
    reportAnswer(
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.respondToUserInput,
        {
          environmentId: thread.environmentId,
          input: {
            threadId: thread.id,
            requestId: request.requestId,
            answers: { [request.questions[0]!.id]: answerWords(answer) },
          },
        },
        { reportFailure: false },
      ),
    );
