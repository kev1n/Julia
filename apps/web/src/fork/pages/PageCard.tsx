import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  cardParts,
  firstCardHeight,
  rememberCardHeight,
} from "@t3tools/client-runtime/state/fork-pages";
import * as Atom from "effect/reactivity/Atom";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import type { TimelineRow } from "../../components/chat/timelineRowContext";
import { isElectron } from "../../env";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { PageIframe, PageWebview } from "./PageFrame";
import { pagesAtom } from "./pagesState";

/** The rows with a card that was in use. The list keeps them mounted, or what is typed would be lost. */
export const keptCardRowsAtom = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);

interface Cards {
  readonly rowId: string;
  readonly parts: NonNullable<ReturnType<typeof cardParts>>;
}

export const PageCardsContext = createContext<Cards | null>(null);

/** The cards in a captain's own final message; null for any other row, and for one without a card. */
export function usePageCards(row: TimelineRow): Cards | null {
  const { pages } = useAtomValue(pagesAtom);
  // The desktop guards the pages' partition in its main window only (DesktopWindow.ts).
  const isUnguarded = useOwnerWindow() !== window && isElectron;
  if (row.kind !== "message" || row.captainReply !== true || isUnguarded) return null;
  const parts = cardParts(pages, row.message.text);
  return parts && { rowId: row.id, parts };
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
  const cardRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(() => firstCardHeight(url));
  const [ready, setReady] = useState(false);
  const setKeptRows = useAtomSet(keptCardRowsAtom);
  const keep = useEffectEvent(() =>
    setKeptRows((rows) => (rows.includes(rowId) ? rows : [...rows, rowId])),
  );
  const release = useEffectEvent(() => setKeptRows((rows) => rows.filter((id) => id !== rowId)));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page of another origin does not say that it is typed in; the app sees only that its frame has the focus
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    holdInPlace(card);
    const { ownerDocument } = card;
    const view = ownerDocument.defaultView;
    const check = () => {
      if (card.contains(ownerDocument.activeElement)) keep();
    };
    view?.addEventListener("blur", check);
    ownerDocument.addEventListener("focusin", check);
    // From one frame straight to the next the window hears nothing. A row is let go only by a scroll.
    ownerDocument.addEventListener("scroll", check, { capture: true, passive: true });
    return () => {
      view?.removeEventListener("blur", check);
      ownerDocument.removeEventListener("focusin", check);
      ownerDocument.removeEventListener("scroll", check, { capture: true });
      release();
    };
  }, []);
  const Frame = isElectron ? PageWebview : PageIframe;
  return (
    <div
      ref={cardRef}
      data-page-card
      className="relative w-full"
      style={{ height }}
      onPointerEnter={() => keep()}
    >
      {ready ? null : <div className="absolute inset-0 rounded-2xl bg-message/60" />}
      <Frame
        url={url}
        label={new URL(url).host}
        onFailed={onFailed}
        onReady={() => setReady(true)}
        onHeight={(next) => {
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

const Bubble = ({ children }: { readonly children: ReactNode }) => (
  <div className="w-fit max-w-full rounded-2xl bg-message px-3.5 py-2.5">{children}</div>
);

/** Fork: a message's text, or in a captain's final message its texts as bubbles and the cards between them. */
export function MarkdownWithPageCards(props: ComponentProps<typeof ChatMarkdown>) {
  const cards = use(PageCardsContext);
  if (cards === null) return <ChatMarkdown {...props} />;
  return cards.parts.map((part, index) => (
    <div
      // The parts of a finished message stay as they are.
      // oxlint-disable-next-line react/no-array-index-key
      key={index}
      className={cn("min-w-0", index > 0 && "mt-1.5")}
    >
      {part.kind === "text" ? (
        <Bubble>
          <ChatMarkdown {...props} text={part.text} />
        </Bubble>
      ) : (
        <CardOrLink
          key={part.url}
          url={part.url}
          rowId={cards.rowId}
          link={
            <Bubble>
              <ChatMarkdown {...props} text={`<${part.url}>`} />
            </Bubble>
          }
        />
      )}
    </div>
  ));
}
