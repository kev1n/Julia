/**
 * Fork: a captain's open questions in its own chat (FORK.md "Captains"). The question stands at the
 * end of the timeline and the message box under it answers it, until the user turns the box into an
 * ordinary one. The two boxes never share a word: each keeps its own.
 */
import type { AskBox as AskBoxState } from "@t3tools/client-runtime/state/ask-drafts";
import { type Ask, isAnswerable } from "@t3tools/client-runtime/state/asks";
import type { CaptainEntry } from "@t3tools/client-runtime/state/captains";
import {
  type Answered,
  type BoxMode,
  settledBoxMode,
} from "@t3tools/client-runtime/state/need-queue";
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
import { newestAnswers } from "./captainRows";
import { useCaptainOfChat } from "./captainsState";
import { useNeedQueue } from "./useNeedQueue";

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
  readonly drop: () => void;
  readonly hasNext: boolean;
  /** Puts pictures in the ordinary message box and shows it. */
  readonly takePictures: (files: File[]) => void;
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
  /** The user edits a queued message in the ordinary message box. */
  readonly composerEdits: boolean;
  /** The ordinary message box shows a form or an approval. */
  readonly composerAsks: boolean;
  /** The captain's own run waits for one plain question, and the message box shows no form for it. */
  readonly asksPlainly: boolean;
  readonly children: ReactNode;
}) {
  const { composerAsks, composerEdits, composerRef, draftTarget } = props;
  const entry = useCaptainOfChat(props.threadRef);
  const here = entry?.key ?? "";
  const queue = useNeedQueue({
    captain: here,
    // What else the captain's own run waits for, an approval or a form, shows as in any chat. Its
    // list entry can come before the request itself and stay after it.
    skips: (need) =>
      need.type === "thread" &&
      need.thread.id === entry?.thread.id &&
      need.ask.type !== "sentence" &&
      !(need.ask.type === "question" && props.asksPlainly),
  });
  const ask = entry === null ? null : queue.ask;
  // A form that comes while the user writes an answer waits for them to finish.
  const isWriting = queue.box !== null && queue.box.words !== "";
  const composerHeld = composerEdits || (composerAsks && !isWriting);
  const field = useRef<AskBoxHandle>(null);
  const [boxes, setBoxes] = useState<Readonly<Record<string, BoxMode>>>({});
  const mode = boxes[here];
  const setMode = (next: BoxMode, place = here) =>
    setBoxes((all) => (all[place] === next ? all : { ...all, [place]: next }));
  const asks = ask !== null;
  const answerable = ask !== null && isAnswerable(ask);
  const answering = answerable && mode === "answer";

  const settle = useStableCallback(
    (place: string, now: { asks: boolean; answerable: boolean; held: boolean }) => {
      const composer = composerRef.current;
      const inUse = () =>
        messageOf(draftTarget) !== "" ||
        composer?.isVoiceInputActive() === true ||
        composer?.hasPendingAttachments() === true ||
        composer?.isModelPickerOpen() === true;
      setMode(settledBoxMode(mode, { ...now, inUse }), place);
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
          box: queue.box,
          answering,
          allPutOff: ask === null && queue.open.length > 0,
          hasNext: queue.hasNext,
          take: () => {
            setMode("answer");
            field.current?.focus();
          },
          leave: () => {
            flushSync(() => setMode("message"));
            composerRef.current?.focusAtEnd();
          },
          skip: queue.skip,
          drop: queue.drop,
          takePictures: (files) => {
            flushSync(() => setMode("message"));
            composerRef.current?.addDroppedFiles(files);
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

/** On its own, so that a key typed into the box does not go through the rows. */
function JustAnswered({ rows }: { rows: ReadonlyArray<MessagesTimelineRow> }) {
  const answered = use(AnsweredContext);
  return (
    <>
      {newestAnswers(rows, answered ?? []).map((each) => (
        <Exchange {...each} key={each.key} />
      ))}
    </>
  );
}

/** The end of a captain's chat: what was just answered, the question, or who it is if nobody spoke. */
export function CaptainChatEnd({ rows }: { rows: ReadonlyArray<MessagesTimelineRow> }) {
  const gt = useGT();
  const chat = use(CaptainAskContext);
  const answered = use(AnsweredContext);
  if (chat === null || answered === null) return null;
  const { ask, box, entry } = chat;
  const by = { name: entry.captain.name, face: entry.captain.face };
  const isSilent = rows.length === 0 && answered.length === 0 && ask === null && !chat.allPutOff;
  return (
    <div
      className={cn(
        "chat-content-lane flex flex-col gap-4 pb-2 empty:hidden",
        rows.at(-1)?.kind === "working" && "pt-3",
      )}
      data-testid="captain-end"
    >
      <JustAnswered rows={rows} />
      {ask && box ? (
        <AskQuestion
          key={ask.askKey}
          ask={ask}
          box={box}
          here={entry.key}
          onPick={(option) => {
            box.pick(option);
            // Enter then sends it.
            chat.take();
          }}
          onSkip={chat.skip}
          onDrop={chat.drop}
          hasNext={chat.hasNext}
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
          <Words text={gt`I look after this: ${{ role: entry.captain.role }}`} />
        </Said>
      ) : null}
    </div>
  );
}

/**
 * Above the ordinary message box of a captain's chat: how much of its crew is at work, and the box
 * that answers its question, which then stands where the ordinary one did.
 */
export function CaptainBox({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const chat = use(CaptainAskContext);
  const field = use(AskBoxContext);
  if (chat === null || threadRef === null) return null;
  const { ask, box, answering } = chat;
  return (
    <>
      <CaptainPill threadRef={threadRef} runningCount={chat.entry.runningCount} />
      <div data-captain-box className={answering ? "[&+div]:hidden" : undefined}>
        {answering && ask && box ? (
          <AskBox
            key={ask.askKey}
            ref={field}
            ask={ask}
            box={box}
            onLeave={chat.leave}
            onPictures={chat.takePictures}
          />
        ) : null}
      </div>
    </>
  );
}
