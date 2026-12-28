import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  cardParts,
  firstCardHeight,
  holdRow,
  letRowGo,
  mayHaveCards,
  type PageField,
  rememberCardHeight,
  showsCards,
} from "@t3tools/client-runtime/state/fork-pages";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View, type ViewInstance } from "react-native";
import { KeyboardEvents } from "react-native-keyboard-controller";

import { useThreadShell } from "../../state/entities";
import { pagesAtom } from "./pagesState";
import type { RevealInFeed } from "./revealInFeed";
import { originOf, PageWebView, useLeavePage, usePageLook } from "./PageWebView";

/** The rows with a card that was in use. The list keeps them mounted, or what is typed would be lost. */
export const keptCardRowsAtom = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);

/**
 * The texts and cards of an agent's final message to the user; null for any other, and for one
 * without a card.
 */
export function usePageCards(message: {
  readonly text: string;
  /** Whether it ends its turn, and that turn is over. */
  readonly isFinal: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): ReturnType<typeof cardParts> {
  const { pages } = useAtomValue(pagesAtom);
  const { environmentId, text, threadId } = message;
  const mayHave = message.isFinal && mayHaveCards(pages, text);
  const thread = useThreadShell(mayHave ? { environmentId, threadId } : null);
  return mayHave && thread !== null && showsCards(thread) ? cardParts(pages, text) : null;
}

/** Fork: one page of the user's own app, as high as it is itself (FORK.md "Outside pages"). */
export function PageCard(props: {
  readonly url: string;
  readonly rowId: string;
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
  const [scrolls, setScrolls] = useState(false);
  const [ready, setReady] = useState(false);
  // A page is laid out in whole pixels, so in a frame of 324.4 its right edge would be cut off.
  const [width, setWidth] = useState<number | null>(null);
  const holds = useRef(false);
  const hold = () => {
    if (!holds.current) setKeptRows((rows) => holdRow(rows, rowId));
    holds.current = true;
  };
  const release = useEffectEvent(() => {
    if (holds.current) setKeptRows((rows) => letRowGo(rows, rowId));
    holds.current = false;
  });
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
    <View
      ref={frame}
      collapsable={false}
      style={{ height }}
      onLayout={({ nativeEvent }) => setWidth(Math.floor(nativeEvent.layout.width))}
    >
      {ready ? null : <View className="absolute inset-0 rounded-[20px] bg-subtle" />}
      {width === null ? null : (
        <View style={{ width, height }}>
          <PageWebView
            url={url}
            look={look}
            origins={new Set(pages.map((page) => originOf(page.url)))}
            onLeave={leavePage}
            onFailed={props.onFailed}
            onReady={() => setReady(true)}
            card={{
              scrolls,
              onHeight: (next) => {
                rememberCardHeight(url, next.height);
                setHeight(next.height);
                setScrolls(next.scrolls);
              },
              onField: (next) => {
                field.current = next;
                hold();
                showField();
              },
            }}
          />
        </View>
      )}
    </View>
  );
}
