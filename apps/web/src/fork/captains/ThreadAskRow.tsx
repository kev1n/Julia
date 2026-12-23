import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { askOptions } from "@t3tools/client-runtime/state/ask-options";
import type { ThreadAsk } from "@t3tools/client-runtime/state/captains";
import type { ThreadNeed } from "@t3tools/client-runtime/state/needs-you";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useMessages } from "gt-react";

import { ChildApproval } from "../../components/chat/ChildThreadApprovals";
import { RelativeTime } from "../../components/RelativeTime";
import { Button, InlineButton } from "../../components/ui/button";
import { environmentThreadDetails } from "../../state/threads";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { answerQuestion, answerSentence } from "./answerAsk";
import { AskCard, type AskAnswer } from "./AskCard";
import { askText } from "./captainsState";

function useOpenThread(row: ThreadNeed) {
  const navigate = useNavigate();
  return () =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(row.thread.environmentId, row.thread.id)),
    });
}

/** The way to the thread that asks. A captain's own asks stand right under its name. */
function AskedBy({ row, onOpen }: { row: ThreadNeed; onOpen: () => void }) {
  const isCaptain = row.captain?.thread.id === row.thread.id;
  const m = useMessages();
  const title = isCaptain ? m(msg("Open chat")) : row.thread.title;
  return (
    <InlineButton className="min-w-0 shrink" tone="muted" onClick={onOpen}>
      <span className="truncate" dir={textDirection(title)}>
        {title}
      </span>
    </InlineButton>
  );
}

const answerWords = (answer: AskAnswer) =>
  "option" in answer ? answer.option.value : answer.words;

const askedAt = ({ thread }: ThreadNeed) =>
  thread.pendingUserInputAt ?? thread.latestRun?.completedAt ?? thread.updatedAt;

function SentenceAsk({ row, ask }: AskRowProps<Extract<ThreadAsk, { type: "sentence" }>>) {
  const onOpen = useOpenThread(row);
  return (
    <AskCard
      who={<AskedBy row={row} onOpen={onOpen} />}
      age={<RelativeTime timestamp={askedAt(row)} />}
      question={ask.text}
      details=""
      options={[]}
      allowWords
      onAnswer={(answer) => answerSentence(row.thread, ask, answerWords(answer))}
    />
  );
}

interface AskRowProps<Ask> {
  readonly row: ThreadNeed;
  readonly ask: Ask;
}

/** A question or an approval that holds a run. The thread's detail, read while the row shows, has its words. */
function RequestAsk({ row, ask }: AskRowProps<ThreadAsk>) {
  const m = useMessages();
  const onOpen = useOpenThread(row);
  const ref = scopeThreadRef(row.thread.environmentId, row.thread.id);
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(ref));
  const request = ask.type === "question" ? pending?.userInputs[0] : undefined;
  // Several questions, or a choice of several options, are answered in the thread's own form.
  const question =
    request?.questions.length === 1 && !request.questions[0]!.multiSelect
      ? request.questions[0]!
      : null;
  const approvals = ask.type === "approval" ? (pending?.approvals ?? []) : [];
  return (
    <AskCard
      who={<AskedBy row={row} onOpen={onOpen} />}
      age={<RelativeTime timestamp={request?.createdAt ?? askedAt(row)} />}
      question={
        request ? request.questions.map((each) => each.question).join("\n\n") : askText(ask, m)
      }
      details=""
      options={question ? askOptions(question.options) : []}
      allowWords={question !== null && question.allowCustomAnswer !== false}
      onAnswer={
        request && question
          ? (answer) => answerQuestion(row.thread, request, answerWords(answer))
          : null
      }
    >
      {approvals.map((approval) => (
        <ChildApproval
          key={approval.requestId}
          entry={{ thread: ref, title: row.thread.title, approval }}
        />
      ))}
      {question === null && approvals.length === 0 ? (
        <Button size="sm" variant="outline" className="self-start" onClick={onOpen}>
          <T>Open thread</T>
        </Button>
      ) : null}
    </AskCard>
  );
}

export function ThreadAskRow({ row }: { row: ThreadNeed }) {
  return row.ask.type === "sentence" ? (
    <SentenceAsk row={row} ask={row.ask} />
  ) : (
    <RequestAsk row={row} ask={row.ask} />
  );
}
