/**
 * Fork: what waits on the user as a question that a chat can show and answer, for the web and the
 * phone (FORK.md "Captains"). Each client draws it and reports a failure its own way.
 */
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { type AskOption, askOptions, isPlainQuestion } from "./askOptions.ts";
import type { ThreadAsk } from "./captains.ts";
import type { createForkAskAtoms } from "./forkAsks.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { Need, OutsideNeed, ThreadNeed } from "./needsYou.ts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "./runtime.ts";
import type { createThreadEnvironmentAtoms } from "./threadCommands.ts";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "./threadRequests.ts";

export type AskAnswer = { readonly option: AskOption } | { readonly words: string };

/** Who speaks: a captain, or a thread or source without one, which has no face. */
export interface Speaker {
  readonly name: string;
  readonly face: string | null;
}

/** What one need asks, and how it is answered. */
export interface Ask {
  /** Names the question; words written for one never go to the next. */
  readonly askKey: string;
  readonly needKey: string;
  readonly by: Speaker;
  readonly question: string;
  /** What it rests on, told when the user asks. */
  readonly more: string;
  readonly moreLink: { readonly label: string; readonly url: string } | null;
  readonly options: ReadonlyArray<AskOption>;
  readonly allowWords: boolean;
  /** Null where only the thread itself can answer. */
  readonly onAnswer: ((answer: AskAnswer) => Promise<boolean>) | null;
  /** What the thread waits to have approved, in place of an answer. */
  readonly approvals: ReadonlyArray<ThreadPendingApproval>;
  /** The thread that asks; null for a source outside T3. */
  readonly thread: EnvironmentThreadShell | null;
  /** Whose chat takes a picture, or words for a question that is over; null for a source without one. */
  readonly chat: EnvironmentThreadShell | null;
  /** The thread's detail, which has the words, is not here yet. */
  readonly isLoading?: boolean;
  /** It was answered or withdrawn elsewhere while the user wrote. */
  readonly isOver?: boolean;
}

/** Sends an answer and says whether it arrived; a failure has already been shown. */
export interface AskAnswers {
  readonly sentence: (
    thread: EnvironmentThreadShell,
    ask: Extract<ThreadAsk, { readonly type: "sentence" }>,
    words: string,
  ) => Promise<boolean>;
  readonly outside: (need: OutsideNeed, answer: AskAnswer) => Promise<boolean>;
  readonly question: (
    thread: EnvironmentThreadShell,
    request: ThreadPendingUserInput,
    words: string,
  ) => Promise<boolean>;
  /** Sends words that no question takes any more as an ordinary message. */
  readonly toChat: (thread: EnvironmentThreadShell, words: string) => Promise<boolean>;
}

/** Whether it has a message box: it can be answered there, or still has the user's words in it. */
export const isAnswerable = (ask: Ask): boolean =>
  ask.isOver === true || (ask.onAnswer !== null && (ask.allowWords || ask.options.length > 0));

/** Who asks: the captain, else the thread or the source itself. */
export const speakerOf = (need: Need): Speaker =>
  need.captain
    ? { name: need.captain.captain.name, face: need.captain.captain.face }
    : { name: need.type === "thread" ? need.thread.title : need.source.label, face: null };

const wordsOf = (answer: AskAnswer) => ("option" in answer ? answer.option.value : answer.words);

const askBase = (need: Need) => ({
  askKey: need.key,
  needKey: need.key,
  by: speakerOf(need),
  more: "",
  moreLink: null,
  options: [],
  allowWords: true,
  approvals: [],
  thread: need.type === "thread" ? need.thread : null,
  chat: need.captain?.thread ?? (need.type === "thread" ? need.thread : null),
});

function outsideAsk(need: OutsideNeed, answers: AskAnswers): Ask {
  const { ask, source } = need;
  return {
    ...askBase(need),
    question: ask.question,
    more: [ask.detail, ask.context].filter(Boolean).join("\n\n"),
    moreLink: ask.link ? { label: source.label, url: ask.link } : null,
    options: askOptions(
      (ask.options ?? []).map(({ id, label, detail, recommended }) => ({
        value: id,
        label,
        description: detail,
        recommended,
      })),
    ),
    allowWords: ask.allowText,
    onAnswer: (answer) => answers.outside(need, answer),
  };
}

/** A question or an approval that holds a run. */
function requestAsk(
  need: ThreadNeed,
  pending: PendingThreadRequests | null,
  answers: AskAnswers,
  standIn: string,
): Ask {
  const { ask, thread } = need;
  const request = ask.type === "question" ? pending?.userInputs[0] : undefined;
  const question = request && isPlainQuestion(request) ? request.questions[0]! : null;
  return {
    ...askBase(need),
    askKey: `${need.key}:${request?.requestId ?? ""}`,
    isLoading: pending === null,
    question: request ? request.questions.map((each) => each.question).join("\n\n") : standIn,
    options: question ? askOptions(question.options) : [],
    allowWords: question !== null && question.allowCustomAnswer !== false,
    onAnswer:
      request && question ? (answer) => answers.question(thread, request, wordsOf(answer)) : null,
    approvals: ask.type === "approval" ? (pending?.approvals ?? []) : [],
  };
}

/** The thread whose detail has the words of what `need` asks; null when the need has them. */
export const heldThread = (need: Need | null): EnvironmentThreadShell | null =>
  need?.type === "thread" && need.ask.type !== "sentence" ? need.thread : null;

/**
 * What `need` asks. `pending` is what `heldThread` waits for, and `standIn` what to say until that
 * is known.
 */
export function askOf(
  need: Need,
  pending: PendingThreadRequests | null,
  answers: AskAnswers,
  standIn: string,
): Ask {
  if (need.type === "outside") return outsideAsk(need, answers);
  const { ask, thread } = need;
  return ask.type === "sentence"
    ? {
        ...askBase(need),
        question: ask.text,
        onAnswer: (answer) => answers.sentence(thread, ask, wordsOf(answer)),
      }
    : requestAsk(need, pending, answers, standIn);
}

/** The server keeps the thread's other asks, and sends an answer with its question. */
export function createAskAnswers<R, E>(client: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly forkAsks: ReturnType<typeof createForkAskAtoms<R, E>>;
  readonly threads: Pick<
    ReturnType<typeof createThreadEnvironmentAtoms<R, E>>,
    "respondToUserInput" | "startTurn"
  >;
  readonly newId: () => string;
  readonly onFailure: (error: unknown) => Promise<void>;
}): AskAnswers {
  const { forkAsks, newId, registry, threads } = client;
  const quietly = { reportFailure: false };
  const arrived = async (result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) await client.onFailure(squashAtomCommandFailure(result));
    return false;
  };
  return {
    sentence: async ({ environmentId, id }, ask, answer) => {
      const input = {
        commandId: CommandId.make(newId()),
        threadId: id,
        ask: { kind: ask.kind, text: ask.text },
        answer,
      };
      return arrived(
        await runAtomCommand(registry, forkAsks.answerThreadAsk, { environmentId, input }, quietly),
      );
    },
    outside: async ({ environmentId, source, ask }, answer) => {
      const input = {
        sourceId: source.id,
        askId: ask.id,
        ...("option" in answer ? { optionId: answer.option.value } : { text: answer.words }),
      };
      return arrived(
        await runAtomCommand(
          registry,
          forkAsks.answerOutsideAsk,
          { environmentId, input },
          quietly,
        ),
      );
    },
    question: async ({ environmentId, id }, request, answer) => {
      const input = {
        threadId: id,
        requestId: request.requestId,
        answers: { [request.questions[0]!.id]: answer },
      };
      return arrived(
        await runAtomCommand(
          registry,
          threads.respondToUserInput,
          { environmentId, input },
          quietly,
        ),
      );
    },
    toChat: async ({ environmentId, id, runtimeMode, interactionMode }, text) => {
      const input = {
        threadId: id,
        message: {
          messageId: MessageId.make(newId()),
          role: "user" as const,
          text,
          attachments: [],
        },
        runtimeMode,
        interactionMode,
      };
      return arrived(
        await runAtomCommand(registry, threads.startTurn, { environmentId, input }, quietly),
      );
    },
  };
}
