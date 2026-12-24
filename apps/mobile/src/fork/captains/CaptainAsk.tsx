/**
 * Fork: a captain's open questions in its own chat (FORK.md "Captains"). The question stands at the
 * end of the feed and the message box under it answers it, until the user turns the box into an
 * ordinary one. The two boxes never share a word: each keeps its own.
 */
import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import type { AskBox as AskBoxState } from "@t3tools/client-runtime/state/ask-drafts";
import { type Ask, isAnswerable } from "@t3tools/client-runtime/state/asks";
import type { CaptainEntry } from "@t3tools/client-runtime/state/captains";
import {
  type Answered,
  type BoxMode,
  settledBoxMode,
} from "@t3tools/client-runtime/state/need-queue";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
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
import { View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";

import type { ComposerEditorHandle } from "../../components/ComposerEditor";
import type { ThreadFeedRow } from "../../features/threads/pending-thread-feed";
import { useGlobalVoiceInput } from "../../features/voice-input/VoiceInputProvider";
import { useStableCallback } from "../../lib/useStableCallback";
import { useComposerDraft } from "../../state/use-composer-drafts";
import { AskBox } from "./AskBox";
import { AskQuestion, QuietButton, useRoomOverKeyboard } from "./AskQuestion";
import { newestAnswers } from "./captainFeedRows";
import { useCaptainOfChat } from "./captainsState";
import { Exchange, Said, SaidWords, useReplyColor } from "./Texts";
import { useNeedQueue } from "./useNeedQueue";

interface CaptainAsk {
  readonly entry: CaptainEntry;
  readonly ask: Ask | null;
  readonly box: AskBoxState | null;
  /** The message box answers `ask`; else it writes to the captain. */
  readonly answering: boolean;
  /** The box that answers has the keyboard: it is open here, or the user went to the question. */
  readonly takesKeys: boolean;
  /** Questions wait, and the user put off every one. */
  readonly allPutOff: boolean;
  readonly hasNext: boolean;
  /** What the question rests on is shown. */
  readonly told: boolean;
  readonly tell: () => void;
  /** Makes the message box answer the question, with the keyboard or without. */
  readonly take: (keyboard: boolean) => void;
  readonly leave: () => void;
  readonly skip: () => void;
  readonly drop: () => void;
  readonly goAgain: () => void;
  /** How high the question may be; unset while the keyboard is closed. */
  readonly room: number | undefined;
  readonly onBoxHeight: (height: number) => void;
  /** Puts pictures in the ordinary message box and shows it. */
  readonly takePictures: (uris: ReadonlyArray<string>) => void;
}

/** What the thread screen itself needs, which holds while the user types. */
interface CaptainScreen {
  readonly answering: boolean;
  /** Its end grows with the question, but not with what "Tell me more" adds, which is read from its start. */
  readonly followsEnd: boolean;
  readonly composerRef: RefObject<ComposerEditorHandle | null> | null;
}

/** What the thread screen tells about itself. */
interface ChatScreen {
  readonly draftMode?: unknown;
  readonly selectedThreadDetailRef: ScopedThreadRef | null;
  readonly composerDraftKey: string | null;
  readonly queuedRunEdit: object | null;
  readonly activePendingApproval: object | null;
  readonly activePendingUserInput: object | null;
  /** The captain's own run asks one plain question, which its chat shows. */
  readonly asksPlainly?: boolean;
  readonly onNativePasteImages: (uris: ReadonlyArray<string>) => Promise<unknown>;
}

/** "1 running" above the message box. */
const PILL_HEIGHT = 52;

const NO_CAPTAIN: CaptainScreen = { answering: false, followsEnd: false, composerRef: null };

const CaptainAskContext = createContext<CaptainAsk | null>(null);
const AnsweredContext = createContext<ReadonlyArray<Answered> | null>(null);
const CaptainScreenContext = createContext(NO_CAPTAIN);

/** What the user answered in this captain's chat; null in any other. It holds while they type. */
export const useAnsweredHere = () => use(AnsweredContext);
export const useCaptainScreen = () => use(CaptainScreenContext);

/** What the ordinary message box holds that a user put there. */
function useMessageIn(draftKey: string | null): string {
  const { attachments, context, text } = useComposerDraft(draftKey);
  const records = context?.records.length ?? 0;
  return text.trim() === "" && attachments.length === 0 && records === 0
    ? ""
    : JSON.stringify([text, attachments.length, records]);
}

export function CaptainAskProvider({
  screen,
  children,
}: {
  readonly screen: ChatScreen;
  readonly children: ReactNode;
}) {
  const entry = useCaptainOfChat(screen.draftMode ? null : screen.selectedThreadDetailRef);
  const here = entry?.key ?? "";
  const queue = useNeedQueue({
    captain: here,
    // What else the captain's own run waits for, an approval or a form, shows as in any chat. Its
    // list entry can come before the request itself and stay after it.
    skips: (need) =>
      need.type === "thread" &&
      need.thread.id === entry?.thread.id &&
      need.ask.type !== "sentence" &&
      !(need.ask.type === "question" && screen.asksPlainly === true),
  });
  const ask = entry === null ? null : queue.ask;
  const isWriting = queue.box !== null && queue.box.words !== "";
  // A form that comes while the user writes an answer waits for them to finish.
  const held =
    screen.queuedRunEdit !== null ||
    ((screen.activePendingApproval !== null || screen.activePendingUserInput !== null) &&
      !isWriting);
  const [boxes, setBoxes] = useState<Readonly<Record<string, BoxMode>>>({});
  const [takenKey, setTakenKey] = useState<string | null>(null);
  const [toldKey, setToldKey] = useState<string | null>(null);
  const mode = boxes[here];
  const setMode = (next: BoxMode, place = here) =>
    setBoxes((all) => (all[place] === next ? all : { ...all, [place]: next }));
  const asks = ask !== null;
  const answerable = ask !== null && isAnswerable(ask);
  const answering = answerable && mode === "answer";
  const told = ask !== null && toldKey === ask.askKey;

  const message = useMessageIn(entry === null ? null : screen.composerDraftKey);
  const voice = useGlobalVoiceInput();
  const dictates =
    voice.ownerKey === screen.composerDraftKey && voiceInputBlocksSubmission(voice.state);
  const settle = useStableCallback(
    (place: string, now: { asks: boolean; answerable: boolean; held: boolean }) =>
      setMode(settledBoxMode(mode, { ...now, inUse: () => message !== "" || dictates }), place),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- decides before paint whose the message box is, once for each time a captain begins to ask
  useLayoutEffect(() => {
    settle(here, { asks, answerable, held });
  }, [here, asks, answerable, held, settle]);
  // A citation or a picture goes to the ordinary message box, which then has to show.
  const [seenMessage, setSeenMessage] = useState(message);
  if (message !== seenMessage) {
    setSeenMessage(message);
    if (answering && message !== "") setMode("message");
  }

  const composerRef = useRef<ComposerEditorHandle>(null);
  const keyboardOpen = useKeyboardState((keyboard) => keyboard.isVisible);
  // One that is open as the chat opens belongs to the screen before it, such as search.
  const [keyboardIsHere, setKeyboardIsHere] = useState(!keyboardOpen);
  if (!keyboardOpen && !keyboardIsHere) setKeyboardIsHere(true);
  const [composerTakesKeys, setComposerTakesKeys] = useState(false);
  // The box that answers goes, on the cross or after the last answer, and the keyboard stays open.
  const [wasAnswering, setWasAnswering] = useState(answering);
  if (answering !== wasAnswering) {
    setWasAnswering(answering);
    setComposerTakesKeys(!answering && keyboardOpen);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the open keyboard to the ordinary editor once it shows again
  useEffect(() => {
    if (!composerTakesKeys) return;
    const frame = requestAnimationFrame(() => {
      setComposerTakesKeys(false);
      composerRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [composerTakesKeys]);

  const [boxHeight, setBoxHeight] = useState(0);
  const room = useRoomOverKeyboard(boxHeight + (entry?.runningCount ? PILL_HEIGHT : 0));

  const value: CaptainAsk | null =
    entry === null
      ? null
      : {
          entry,
          ask,
          box: queue.box,
          answering,
          takesKeys: (keyboardOpen && keyboardIsHere) || (ask !== null && takenKey === ask.askKey),
          allPutOff: ask === null && queue.open.length > 0,
          hasNext: queue.hasNext,
          told,
          tell: () => setToldKey(ask?.askKey ?? null),
          take: (keyboard) => {
            setTakenKey(keyboard ? (ask?.askKey ?? null) : null);
            setMode("answer");
          },
          leave: () => {
            setTakenKey(null);
            setMode("message");
          },
          skip: queue.skip,
          drop: queue.drop,
          goAgain: queue.goAgain,
          room,
          onBoxHeight: setBoxHeight,
          takePictures: (uris) => {
            setTakenKey(null);
            setMode("message");
            void screen.onNativePasteImages(uris);
          },
        };
  const answered = queue.answered.filter(({ captain }) => captain === here);
  return (
    <CaptainAskContext value={value}>
      <AnsweredContext value={entry === null ? null : answered}>
        <CaptainScreenContext
          value={entry === null ? NO_CAPTAIN : { answering, followsEnd: !told, composerRef }}
        >
          {children}
        </CaptainScreenContext>
      </AnsweredContext>
    </CaptainAskContext>
  );
}

/** On its own, so that a key typed into the box does not go through the rows. */
function JustAnswered({ rows }: { readonly rows: ReadonlyArray<ThreadFeedRow> }) {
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
export function CaptainChatEnd({ rows }: { readonly rows: ReadonlyArray<ThreadFeedRow> }) {
  const gt = useGT();
  const chat = use(CaptainAskContext);
  const answered = use(AnsweredContext);
  const color = useReplyColor();
  if (chat === null || answered === null) return null;
  const { ask, box, entry } = chat;
  const isSilent = rows.length === 0 && answered.length === 0 && ask === null && !chat.allPutOff;
  return (
    <View className="gap-3.5 px-1" testID="captain-end">
      <JustAnswered rows={rows} />
      {ask && box ? (
        <AskQuestion
          key={ask.askKey}
          ask={ask}
          box={box}
          here={entry.key}
          told={chat.told}
          onTell={chat.tell}
          // The reply waits in the box; the keyboard would hide the others.
          onPick={(option) => {
            box.pick(option);
            if (!chat.answering) chat.take(false);
          }}
          onSkip={chat.skip}
          onDrop={chat.drop}
          hasNext={chat.hasNext}
          room={chat.answering ? chat.room : undefined}
          onOpen={isAnswerable(ask) && !chat.answering ? () => chat.take(true) : undefined}
        />
      ) : null}
      {chat.allPutOff ? (
        <View className="-mr-2 items-end">
          <QuietButton label={gt`Go through them again`} onPress={chat.goAgain} />
        </View>
      ) : null}
      {isSilent ? (
        <Said by={entry.captain} color={color}>
          <SaidWords text={gt`I look after this: ${{ role: entry.captain.role }}`} />
        </Said>
      ) : null}
    </View>
  );
}

/** The box that answers a captain's question, in the place of the thread's own. */
export function CaptainAskBox(props: {
  readonly bottomInset: number;
  readonly contentMaxWidth: number | undefined;
  readonly onHeightChange: (height: number) => void;
  readonly onFocusChange: (focused: boolean) => void;
}) {
  const chat = use(CaptainAskContext);
  if (!chat?.answering || !chat.ask || !chat.box) return null;
  return (
    <AskBox
      key={chat.ask.askKey}
      {...props}
      ask={chat.ask}
      box={chat.box}
      autoFocus={chat.takesKeys}
      onHeightChange={(height) => {
        chat.onBoxHeight(height);
        props.onHeightChange(height);
      }}
      onLeave={chat.leave}
      onPasteImages={chat.takePictures}
    />
  );
}
