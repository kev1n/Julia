import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  cardParts,
  firstCardHeight,
  MAX_CARD_HEIGHT,
  type PageField,
  rememberCardHeight,
} from "@t3tools/client-runtime/state/fork-pages";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View, type ViewInstance } from "react-native";
import { KeyboardEvents } from "react-native-keyboard-controller";

import type { GroupedThreadFeedRow } from "../../features/threads/pending-thread-feed";
import { pagesAtom } from "./pagesState";
import type { RevealInFeed } from "./revealInFeed";
import { originOf, PageWebView, useLeavePage, usePageLook } from "./PageWebView";

/** The rows with a card that was in use. The list keeps them mounted, or what is typed would be lost. */
export const keptCardRowsAtom = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);

/** The texts and cards of a captain's own final message; null for any other, and for one without a card. */
export function usePageCards(row: GroupedThreadFeedRow): ReturnType<typeof cardParts> {
  const { pages } = useAtomValue(pagesAtom);
  return row.type === "message" && row.captainReply === true
    ? cardParts(pages, row.message.text)
    : null;
}

/** Fork: one page of the user's own app, as high as it is itself (FORK.md "Outside pages"). */
export function PageCard(props: {
  readonly url: string;
  readonly rowId: string;
  readonly placeholderColor: string;
  readonly reveal: RevealInFeed;
  readonly onFailed: () => void;
}) {
  const { rowId, url } = props;
  const look = usePageLook();
  const leavePage = useLeavePage();
  const { pages } = useAtomValue(pagesAtom);
  const setKeptRows = useAtomSet(keptCardRowsAtom);
  const frame = useRef<ViewInstance>(null);
  const field = useRef<PageField | null>(null);
  const [height, setHeight] = useState(() => firstCardHeight(url));
  const [ready, setReady] = useState(false);
  const keep = () => setKeptRows((rows) => (rows.includes(rowId) ? rows : [...rows, rowId]));
  const release = useEffectEvent(() => setKeptRows((rows) => rows.filter((id) => id !== rowId)));
  const showField = () => {
    const typedIn = field.current;
    if (typedIn === null) return;
    frame.current?.measureInWindow((_x, top) =>
      props.reveal(top + typedIn.top, top + typedIn.bottom),
    );
  };
  const onKeyboard = useEffectEvent(showField);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the keyboard opens after the page's field has the focus, and only the system says when
  useEffect(() => {
    const shown = KeyboardEvents.addListener("keyboardDidShow", () => onKeyboard());
    const hidden = KeyboardEvents.addListener("keyboardDidHide", () => {
      field.current = null;
    });
    return () => {
      shown.remove();
      hidden.remove();
      release();
    };
  }, []);
  return (
    <View ref={frame} collapsable={false} style={{ height }} onTouchStart={keep}>
      {ready ? null : (
        <View
          className="absolute inset-0 rounded-[20px]"
          style={{ backgroundColor: props.placeholderColor, opacity: 0.6 }}
        />
      )}
      <PageWebView
        url={url}
        look={look}
        origins={new Set(pages.map((page) => originOf(page.url)))}
        onLeave={leavePage}
        onFailed={props.onFailed}
        onReady={() => setReady(true)}
        card={{
          scrolls: height >= MAX_CARD_HEIGHT,
          onHeight: (next) => {
            rememberCardHeight(url, next);
            setHeight(next);
          },
          onField: (next) => {
            field.current = next;
            keep();
            showField();
          },
        }}
      />
    </View>
  );
}
