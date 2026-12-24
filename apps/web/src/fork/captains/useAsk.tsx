import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type AskOption,
  askOptions,
  isPlainQuestion,
} from "@t3tools/client-runtime/state/ask-options";
import { shellKey, type ThreadAsk } from "@t3tools/client-runtime/state/captains";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { Need, OutsideNeed, ThreadNeed } from "@t3tools/client-runtime/state/needs-you";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { ChildApproval } from "../../components/chat/ChildThreadApprovals";
import { InlineButton } from "../../components/ui/button";
import type { MessageResolver } from "../../i18n/messages";
import { environmentThreadDetails } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { answerOutside, answerQuestion, answerSentence } from "./answerAsk";
import { askText } from "./captainsState";

export type AskAnswer = { readonly option: AskOption } | { readonly words: string };

/** Who speaks: a captain, or a thread or source without one, which has no face. */
export interface Speaker {
  readonly name: string;
  readonly face: string | null;
}

/** Fork: what one need asks, and how it is answered, for a chat to show. */
export interface Ask {
  /** Names the question; words written for one never go to the next. */
  readonly askKey: string;
  readonly needKey: string;
  readonly by: Speaker;
  readonly question: string;
  /** What it rests on, told when the user asks. */
  readonly more: string;
  readonly moreLink?: ReactNode;
  readonly options: ReadonlyArray<AskOption>;
  readonly allowWords: boolean;
  /** Null where only the thread itself can answer. */
  readonly onAnswer: ((answer: AskAnswer) => Promise<boolean>) | null;
  /** Whose chat takes a picture, or words for a question that is over; null for a source without one. */
  readonly chat: EnvironmentThreadShell | null;
  /** The thread's detail, which has the words, is not here yet. */
  readonly isLoading?: boolean;
  /** It was answered or withdrawn elsewhere while the user wrote. */
  readonly isOver?: boolean;
  /** Another way to answer or to read on, beside "Not now". */
  readonly aside?: ReactNode;
  readonly children?: ReactNode;
}

/** Whether it has a message box: it can be answered there, or still has the user's words in it. */
export const isAnswerable = (ask: Ask): boolean =>
  ask.isOver === true || (ask.onAnswer !== null && (ask.allowWords || ask.options.length > 0));

/** Who asks: the captain, else the thread or the source itself. */
export const speakerOf = (need: Need): Speaker =>
  need.captain
    ? { name: need.captain.captain.name, face: need.captain.captain.face }
    : { name: need.type === "thread" ? need.thread.title : need.source.label, face: null };

const chatOf = (need: Need) =>
  need.captain?.thread ?? (need.type === "thread" ? need.thread : null);

const answerWords = (answer: AskAnswer) =>
  "option" in answer ? answer.option.value : answer.words;

function outsideAsk(need: OutsideNeed): Ask {
  const { ask, source } = need;
  return {
    askKey: need.key,
    needKey: need.key,
    by: speakerOf(need),
    chat: chatOf(need),
    question: ask.question,
    more: [ask.detail, ask.context].filter(Boolean).join("\n\n"),
    moreLink: ask.link ? (
      <a
        href={ask.link}
        target="_blank"
        rel="noreferrer"
        className="mt-2 inline-block text-xs text-muted-foreground underline hover:text-foreground"
      >
        {source.label}
      </a>
    ) : null,
    options: askOptions(
      (ask.options ?? []).map(({ id, label, detail, recommended }) => ({
        value: id,
        label,
        description: detail,
        recommended,
      })),
    ),
    allowWords: ask.allowText,
    onAnswer: (answer) => answerOutside(need, answer),
  };
}

/** The way to the thread that asks, for what its own sentence does not say. */
function OpenThread({ thread }: Pick<ThreadNeed, "thread">) {
  const navigate = useNavigate();
  return (
    <InlineButton
      tone="muted"
      onClick={() =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
        })
      }
    >
      <T>Open the chat</T>
    </InlineButton>
  );
}

function sentenceAsk(need: ThreadNeed, ask: Extract<ThreadAsk, { type: "sentence" }>): Ask {
  return {
    askKey: need.key,
    needKey: need.key,
    by: speakerOf(need),
    chat: chatOf(need),
    question: ask.text,
    more: "",
    options: [],
    allowWords: true,
    onAnswer: (answer) => answerSentence(need.thread, ask, answerWords(answer)),
  };
}

/** A question or an approval that holds a run. */
function requestAsk(
  need: ThreadNeed,
  pending: PendingThreadRequests | null,
  m: MessageResolver,
): Ask {
  const { ask, thread } = need;
  const request = ask.type === "question" ? pending?.userInputs[0] : undefined;
  const question = request && isPlainQuestion(request) ? request.questions[0]! : null;
  const approvals = ask.type === "approval" ? (pending?.approvals ?? []) : [];
  return {
    askKey: `${need.key}:${request?.requestId ?? ""}`,
    isLoading: pending === null,
    needKey: need.key,
    by: speakerOf(need),
    chat: chatOf(need),
    question: request
      ? request.questions.map((each) => each.question).join("\n\n")
      : askText(ask, m),
    more: "",
    options: question ? askOptions(question.options) : [],
    allowWords: question !== null && question.allowCustomAnswer !== false,
    onAnswer:
      request && question ? (answer) => answerQuestion(thread, request, answerWords(answer)) : null,
    children: approvals.map((approval) => (
      <ChildApproval
        key={approval.requestId}
        entry={{
          thread: scopeThreadRef(thread.environmentId, thread.id),
          title: thread.title,
          approval,
        }}
      />
    )),
  };
}

const NOTHING_PENDING = Atom.make((): PendingThreadRequests | null => null);

/**
 * What `need` asks. What holds a thread's run has its words in the thread's detail, which is read
 * while it shows. `chat` is the key of the chat that shows it, which needs no way to itself.
 */
export function useAsk(need: Need | null, chat: string | null = null): Ask | null {
  const m = useMessages();
  const held = need?.type === "thread" && need.ask.type !== "sentence" ? need.thread : null;
  const pending = useAtomValue(
    held === null
      ? NOTHING_PENDING
      : environmentThreadDetails.pendingRequestsAtom(scopeThreadRef(held.environmentId, held.id)),
  );
  if (need === null) return null;
  if (need.type === "outside") return outsideAsk(need);
  const ask =
    need.ask.type === "sentence" ? sentenceAsk(need, need.ask) : requestAsk(need, pending, m);
  return shellKey(need.thread) === chat
    ? ask
    : { ...ask, aside: <OpenThread thread={need.thread} /> };
}
