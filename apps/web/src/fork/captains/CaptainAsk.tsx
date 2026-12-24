/**
 * Fork: a captain's open questions in its own chat (FORK.md "Captains"). The question stands at the
 * end of the timeline and the message box under it answers it, until the user turns the box into an
 * ordinary one. The two boxes never share a word: each keeps its own.
 */
import { type AskBox as AskBoxState, askBox } from "@t3tools/client-runtime/state/ask-drafts";
import type { CaptainEntry } from "@t3tools/client-runtime/state/captains";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import type { MessagesTimelineRow } from "../../components/chat/MessagesTimeline.logic";
import { InlineButton } from "../../components/ui/button";
import {
  composerDraftHasUserContent,
  type DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import type { ComposerHandleRef } from "../../composerHandleContext";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { AskBox, type AskBoxHandle, AskQuestion, Exchange, Said, Words } from "./AskChat";
import { CaptainPill } from "./CaptainChat";
import "./captainComposer.css";
import { placeAnswers } from "./captainRows";
import { useCaptainOfChat } from "./captainsState";
import { type Ask, isAnswerable, useAsk } from "./useAsk";
import { type Answered, useNeedQueue } from "./useNeedQueue";

interface CaptainAsk {
  readonly entry: CaptainEntry;
  readonly ask: Ask | null;
  readonly box: AskBoxState | null;
  /** The message box answers `ask`; else it writes to the captain. */
  readonly answering: boolean;
  /** Questions wait, and the user put off every one. */
  readonly allPutOff: boolean;
  /** Makes the message box answer the question. */
  readonly take: () => void;
  readonly leave: () => void;
  readonly skip: () => void;
  readonly goAgain: () => void;
}

const CaptainAskContext = createContext<CaptainAsk | null>(null);
const AnsweredContext = createContext<ReadonlyArray<Answered> | null>(null);
const AskBoxContext = createContext<RefObject<AskBoxHandle | null> | null>(null);

/** What the user answered in this captain's chat; null in any other. It holds while they type. */
export const useAnsweredHere = () => use(AnsweredContext);

/** The box that answers a question, while one stands in for the ordinary message box. */
export const useAskBoxHere = () => use(AskBoxContext);

/** What the ordinary message box holds that a user put there. */
const messageOf = (target: ScopedThreadRef | DraftId) => {
  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  return composerDraftHasUserContent(draft)
    ? JSON.stringify([
        draft!.prompt,
        draft!.images.length + draft!.files.length,
        draft!.terminalContexts.length + draft!.previewAnnotations.length,
        draft!.reviewComments.length + draft!.threadContexts.length,
        draft!.environmentContexts.length,
        draft!.replyTo !== null,
      ])
    : "";
};

export function CaptainAskProvider(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly composerRef: ComposerHandleRef;
  readonly draftTarget: ScopedThreadRef | DraftId;
  /** The ordinary message box shows a form, an approval or an edit of its own. */
  readonly composerHeld: boolean;
  /** That form asks what the captain's own run waits for. */
  readonly asksInComposer: boolean;
  readonly children: ReactNode;
}) {
  const { composerHeld, composerRef, draftTarget } = props;
  const entry = useCaptainOfChat(props.threadRef);
  const here = entry?.key ?? "";
  const queue = useNeedQueue(
    here,
    (need) =>
      need.captain?.key === here &&
      // An approval of the captain's own run, or a form it asks to fill in, shows as in any chat.
      !(
        need.type === "thread" &&
        need.thread === entry?.thread &&
        (need.ask.type === "approval" || (need.ask.type === "question" && props.asksInComposer))
      ),
  );
  const need = entry === null ? null : queue.current;
  const ask = useAsk(need, here);
  const field = useRef<AskBoxHandle>(null);
  const [boxes, setBoxes] = useState<Readonly<Record<string, "answer" | "message" | undefined>>>(
    {},
  );
  const mode = boxes[here];
  const setMode = (next: "answer" | "message" | undefined, place = here) =>
    setBoxes((all) => (all[place] === next ? all : { ...all, [place]: next }));
  const asks = ask !== null;
  const answerable = ask !== null && isAnswerable(ask);
  const answering = answerable && mode === "answer";

  // A first question takes the box only while the user has nothing in it, so that no word or
  // recording goes elsewhere than where it began.
  const settle = useStableCallback(
    (place: string, now: { asks: boolean; answerable: boolean; held: boolean }) => {
      if (!now.asks) return setMode(undefined, place);
      if (now.held) return setMode("message", place);
      if (!now.answerable || mode !== undefined) return;
      const composer = composerRef.current;
      const inUse =
        messageOf(draftTarget) !== "" ||
        composer?.isVoiceInputActive() === true ||
        composer?.hasPendingAttachments() === true ||
        composer?.isModelPickerOpen() === true;
      setMode(inUse ? "message" : "answer", place);
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- decides before paint whose the message box is, which the composer's imperative state has a say in
  useLayoutEffect(() => {
    settle(here, { asks, answerable, held: composerHeld });
  }, [here, asks, answerable, composerHeld, settle]);

  // A dropped file, a citation or a reply goes to the ordinary message box, which then has to show.
  const showMessage = useStableCallback(() => setMode("message"));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the ordinary draft, which other parts of the chat write to while its box is away
  useEffect(() => {
    if (!answering) return;
    let before = messageOf(draftTarget);
    return useComposerDraftStore.subscribe(() => {
      const now = messageOf(draftTarget);
      if (now !== "" && now !== before) showMessage();
      before = now;
    });
  }, [answering, draftTarget, showMessage]);

  const value: CaptainAsk | null =
    entry === null
      ? null
      : {
          entry,
          ask,
          box:
            ask === null || need === null
              ? null
              : askBox(queue.drafts, {
                  ...ask,
                  send: ask.onAnswer,
                  onAnswered: (said) => queue.onAnswered(need, said),
                }),
          answering,
          allPutOff: queue.current === null && queue.open.length > 0,
          take: () => {
            setMode("answer");
            field.current?.focus();
          },
          leave: () => {
            flushSync(() => setMode("message"));
            composerRef.current?.focusAtEnd();
          },
          skip: () => {
            if (need) queue.onSkip(need);
          },
          goAgain: queue.goAgain,
        };
  const answered = queue.answered.filter(({ captain }) => captain === here);
  return (
    <CaptainAskContext value={value}>
      <AnsweredContext value={entry === null ? null : answered}>
        <AskBoxContext value={field}>{props.children}</AskBoxContext>
      </AnsweredContext>
    </CaptainAskContext>
  );
}

/** The end of a captain's chat: what was just answered, the question, or who it is if nobody spoke. */
export function CaptainChatEnd({ rows }: { rows: ReadonlyArray<MessagesTimelineRow> }) {
  const gt = useGT();
  const chat = use(CaptainAskContext);
  const answered = use(AnsweredContext);
  if (chat === null || answered === null) return null;
  const { newest } = placeAnswers(rows, answered);
  const { ask, box, entry } = chat;
  const by = { name: entry.captain.name, face: entry.captain.face };
  const isSilent = rows.length === 0 && newest.length === 0 && ask === null && !chat.allPutOff;
  return (
    <div
      className={cn(
        "chat-content-lane flex flex-col gap-4 pb-2 empty:hidden",
        rows.at(-1)?.kind === "working" && "pt-3",
      )}
      data-testid="captain-end"
    >
      {newest.map((each) => (
        <Exchange {...each} key={each.key} />
      ))}
      {ask && box ? (
        <AskQuestion
          key={ask.askKey}
          ask={ask}
          box={box}
          onPick={(option) => {
            box.pick(option);
            // Enter then sends it.
            chat.take();
          }}
          onSkip={chat.skip}
          onOpen={isAnswerable(ask) && !chat.answering ? chat.take : undefined}
        />
      ) : null}
      {chat.allPutOff ? (
        <div className="flex justify-end text-xs">
          <InlineButton tone="muted" onClick={chat.goAgain}>
            <T>Go through them again</T>
          </InlineButton>
        </div>
      ) : null}
      {isSilent ? (
        <Said by={by}>
          <Words text={gt`What I look after: ${{ role: entry.captain.role }}`} />
        </Said>
      ) : null}
    </div>
  );
}

/**
 * Above the ordinary message box of a captain's chat: how much of its crew is at work, and the box
 * that answers its question. The stylesheet makes the box after it slim, or takes it away.
 */
export function CaptainBox({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const chat = use(CaptainAskContext);
  const field = use(AskBoxContext);
  if (chat === null || threadRef === null) return null;
  const { ask, box, answering } = chat;
  return (
    <>
      <CaptainPill threadRef={threadRef} runningCount={chat.entry.runningCount} />
      <div data-captain-box={answering ? "answer" : "message"}>
        {answering && ask && box ? (
          <AskBox key={ask.askKey} ref={field} ask={ask} box={box} onLeave={chat.leave} />
        ) : null}
      </div>
    </>
  );
}
