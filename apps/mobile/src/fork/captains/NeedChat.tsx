import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AskDraftStore } from "@t3tools/client-runtime/state/ask-drafts";
import { askOptions } from "@t3tools/client-runtime/state/ask-options";
import type { ThreadAsk } from "@t3tools/client-runtime/state/captains";
import type { Need, OutsideNeed, ThreadNeed } from "@t3tools/client-runtime/state/needs-you";
import { T, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";

import { ChildApproval } from "../../features/threads/ChildThreadApprovals";
import { useOpenLinkedThread } from "../../features/threads/useOpenLinkedThread";
import { environmentThreadDetails } from "../../state/threads";
import { answerOutside, answerQuestion, answerSentence } from "./answerAsk";
import { AskChat, QuietButton } from "./AskChat";
import { askText } from "./captainsState";
import type { Speaker } from "./Texts";

/** Who asks: the captain, else the thread or the source itself. */
export const speakerOf = (need: Need): Speaker =>
  need.captain
    ? { name: need.captain.captain.name, face: need.captain.captain.face }
    : { name: need.type === "thread" ? need.thread.title : need.source.label, face: null };

interface NeedChatProps<Asked extends Need = Need> {
  readonly need: Asked;
  readonly earlier: ReactNode;
  readonly drafts: AskDraftStore;
  readonly onAnswered: (said: { readonly question: string; readonly answer: string }) => void;
  readonly onSkip: () => void;
}

/** An ask that a machine read from outside T3, answered through the same machine. */
function OutsideAsk({ need, ...chat }: NeedChatProps<OutsideNeed>) {
  const { ask, source } = need;
  return (
    <AskChat
      {...chat}
      askKey={need.key}
      needKey={need.key}
      by={speakerOf(need)}
      question={ask.question}
      more={[ask.detail, ask.context].filter(Boolean).join("\n\n")}
      moreLink={ask.link ? { label: source.label, url: ask.link } : null}
      options={askOptions(
        (ask.options ?? []).map(({ id, label, detail, recommended }) => ({
          value: id,
          label,
          description: detail,
          recommended,
        })),
      )}
      allowWords={ask.allowText}
      send={answerOutside(need)}
    />
  );
}

/** The way to the thread that asks, for what its own sentence does not say. */
function OpenThread({ thread }: Pick<ThreadNeed, "thread">) {
  const open = useOpenLinkedThread();
  return (
    <QuietButton
      label={<T>Open the chat</T>}
      onPress={() =>
        open({ environmentId: String(thread.environmentId), threadId: String(thread.id) })
      }
    />
  );
}

/** A question or an approval that holds a run. The thread's detail, read while it shows, has its words. */
function RequestAsk({ need, ...chat }: NeedChatProps<ThreadNeed>) {
  const m = useMessages();
  const { ask, thread } = need;
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(ref));
  const request = ask.type === "question" ? pending?.userInputs[0] : undefined;
  // Several questions, or a choice of several options, are answered in the thread's own form.
  const question =
    request?.questions.length === 1 && !request.questions[0]!.multiSelect
      ? request.questions[0]!
      : null;
  const approvals = ask.type === "approval" ? (pending?.approvals ?? []) : [];
  return (
    <AskChat
      {...chat}
      askKey={`${need.key}:${request?.requestId ?? ""}`}
      needKey={need.key}
      by={speakerOf(need)}
      question={
        request ? request.questions.map((each) => each.question).join("\n\n") : askText(ask, m)
      }
      more=""
      moreLink={null}
      options={question ? askOptions(question.options) : []}
      allowWords={question !== null && question.allowCustomAnswer !== false}
      send={request && question ? answerQuestion(thread, request) : null}
      aside={<OpenThread thread={thread} />}
    >
      {approvals.length > 0 ? (
        // The card brings margins for its place above a message box.
        <View className="-mx-3.5">
          {approvals.map((approval) => (
            <ChildApproval
              key={approval.requestId}
              entry={{ thread: ref, title: thread.title, approval }}
            />
          ))}
        </View>
      ) : null}
    </AskChat>
  );
}

function SentenceAsk({
  need,
  ask,
  ...chat
}: NeedChatProps<ThreadNeed> & {
  readonly ask: Extract<ThreadAsk, { readonly type: "sentence" }>;
}) {
  return (
    <AskChat
      {...chat}
      askKey={need.key}
      needKey={need.key}
      by={speakerOf(need)}
      question={ask.text}
      more=""
      moreLink={null}
      options={[]}
      allowWords
      send={answerSentence(need.thread, ask)}
      aside={<OpenThread thread={need.thread} />}
    />
  );
}

export function NeedChat({ need, ...chat }: NeedChatProps) {
  if (need.type === "outside") return <OutsideAsk need={need} {...chat} />;
  return need.ask.type === "sentence" ? (
    <SentenceAsk need={need} ask={need.ask} {...chat} />
  ) : (
    <RequestAsk need={need} {...chat} />
  );
}
