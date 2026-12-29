import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  cardParts,
  firstCardHeight,
  holdRow,
  letRowGo,
  mayHaveCards,
  rememberCardHeight,
  showsCards,
} from "@t3tools/client-runtime/state/fork-pages";
import * as Atom from "effect/reactivity/Atom";
import {
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { type TimelineRow, TimelineRowCtx } from "../../components/chat/timelineRowContext";
import { isElectron } from "../../env";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { useThreadShell } from "../../state/entities";
import { PageIframe, PageWebview } from "./PageFrame";
import { pagesAtom } from "./pagesState";

/** The rows with a card that was in use. The list keeps them mounted, or what is typed would be lost. */
export const keptCardRowsAtom = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);

/**
 * The texts and cards of an agent's final message to the user; null for any other row, and for one
 * without a card.
 */
export function usePageCards(row: TimelineRow): ReturnType<typeof cardParts> {
  const { pages } = useAtomValue(pagesAtom);
  const { threadRef } = use(TimelineRowCtx);
  // The desktop guards the pages' partition in its main window only (DesktopWindow.ts).
  const isUnguarded = useOwnerWindow() !== window && isElectron;
  const text =
    row.kind === "message" &&
    row.message.role === "assistant" &&
    (row.showAssistantMeta || row.assistantMetaBelow === true) &&
    !isUnguarded &&
    mayHaveCards(pages, row.message.text)
      ? row.message.text
      : null;
  const thread = useThreadShell(text === null ? null : (threadRef ?? null));
  return text !== null && thread !== null && showsCards(thread) ? cardParts(pages, text) : null;
}

const listsThatHold = new WeakSet<HTMLElement>();

/**
 * The list keeps its rows in reading order by moving their elements, and a frame that is moved loads
 * again: a web view always, an iframe in a browser without `moveBefore`. The rows are placed by their
 * styles, so one with a card can stay where it is.
 */
function holdInPlace(card: HTMLElement): void {
  let row: HTMLElement | null = card;
  while (row && row.style.position !== "absolute") row = row.parentElement;
  const list = row?.parentElement;
  if (!list || listsThatHold.has(list)) return;
  listsThatHold.add(list);
  const own: unknown = Reflect.get(list, "moveBefore");
  Object.defineProperty(list, "moveBefore", {
    configurable: true,
    value: (element: Element, before: Node | null) => {
      if (element.querySelector("[data-page-card]")) return;
      if (typeof own === "function") own.call(list, element, before);
      else list.insertBefore(element, before);
    },
  });
}

/** Fork: one page of the user's own app, as high as it is itself (FORK.md "Outside pages"). */
function PageCard(props: {
  readonly url: string;
  readonly rowId: string;
  readonly onFailed: () => void;
}) {
  const { onFailed, rowId, url } = props;
  const { pages } = useAtomValue(pagesAtom);
  const sendsDiscord = pages.some(
    (page) => page.discordSend !== undefined && new URL(page.url).origin === new URL(url).origin,
  );
  const cardRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(() => firstCardHeight(url));
  const [ready, setReady] = useState(false);
  const setKeptRows = useAtomSet(keptCardRowsAtom);
  const holdsRef = useRef(false);
  /** Keeps the row once the keyboard's focus was in the page. */
  const holdIfUsed = useEffectEvent(() => {
    const card = cardRef.current;
    if (holdsRef.current || !card?.contains(card.ownerDocument.activeElement)) return;
    holdsRef.current = true;
    setKeptRows((rows) => holdRow(rows, rowId));
  });
  const release = useEffectEvent(() => {
    if (holdsRef.current) setKeptRows((rows) => letRowGo(rows, rowId));
    holdsRef.current = false;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page of another origin does not say that it is typed in; the app sees only that its frame has the focus
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    holdInPlace(card);
    const { ownerDocument } = card;
    const view = ownerDocument.defaultView;
    const check = () => holdIfUsed();
    view?.addEventListener("blur", check);
    ownerDocument.addEventListener("focusin", check);
    card.addEventListener("pointerleave", check);
    // From one frame straight to the next the window hears nothing; a row is let go only by a scroll.
    ownerDocument.addEventListener("scroll", check, { capture: true, passive: true });
    return () => {
      view?.removeEventListener("blur", check);
      ownerDocument.removeEventListener("focusin", check);
      card.removeEventListener("pointerleave", check);
      ownerDocument.removeEventListener("scroll", check, { capture: true });
      release();
    };
  }, []);
  const Frame = isElectron ? PageWebview : PageIframe;
  return (
    <div ref={cardRef} data-page-card className="relative w-full" style={{ height }}>
      {ready ? null : <div className="absolute inset-0 rounded-2xl bg-message/60" />}
      <Frame
        url={url}
        label={new URL(url).host}
        sendsDiscord={sendsDiscord}
        onFailed={onFailed}
        onReady={() => setReady(true)}
        onHeight={({ height: next }) => {
          rememberCardHeight(url, next);
          setHeight(next);
        }}
      />
    </div>
  );
}

function CardOrLink(props: {
  readonly url: string;
  readonly rowId: string;
  readonly link: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    props.link
  ) : (
    <PageCard url={props.url} rowId={props.rowId} onFailed={() => setFailed(true)} />
  );
}

/**
 * Fork: a message's text, or in a final message with cards its texts and the cards between them. A
 * captain's chat makes a bubble of each text (CaptainTimelineRow.tsx).
 */
export function MarkdownWithPageCards({
  row,
  ...markdown
}: ComponentProps<typeof ChatMarkdown> & {
  readonly row: Extract<TimelineRow, { kind: "message" }>;
}) {
  const parts = usePageCards(row);
  if (parts === null) return <ChatMarkdown {...markdown} />;
  const say = (text: string) => (
    <div data-beside-card>
      <ChatMarkdown {...markdown} text={text} />
    </div>
  );
  return parts.map((part, index) => (
    <div
      // The parts of a finished message stay as they are.
      // oxlint-disable-next-line react/no-array-index-key
      key={index}
      className={cn("min-w-0", index > 0 && "mt-2")}
    >
      {part.kind === "text" ? (
        say(part.text)
      ) : (
        <CardOrLink key={part.url} url={part.url} rowId={row.id} link={say(`<${part.url}>`)} />
      )}
    </div>
  ));
}
