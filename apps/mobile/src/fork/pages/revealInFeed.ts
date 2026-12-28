import type { LegendListRef } from "@legendapp/list/react-native";
import type { RefObject } from "react";
import type { ViewInstance } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import type { SharedValue } from "react-native-reanimated";

const MARGIN = 12;

/** Takes the top and the bottom of what to show, in the window. */
export type RevealInFeed = (top: number, bottom: number) => void;

/**
 * Fork: scrolls the feed until a stretch of the window stands between the header and the message box,
 * which rides on the keyboard. The system does this for the app's own fields, not for a page's.
 */
export function revealIn(
  feed: {
    readonly listRef: RefObject<LegendListRef | null>;
    readonly viewportRef: RefObject<ViewInstance | null>;
    readonly topInset: number;
    /** What the message box covers of the feed's end. */
    readonly endInset: SharedValue<number>;
    /** How much less than the keyboard's height the message box rises. */
    readonly keyboardOffset: number;
  },
  top: number,
  bottom: number,
): void {
  // It is asked again once the keyboard is there.
  if (!KeyboardController.isVisible()) return;
  const rise = Math.max(0, KeyboardController.state().height - feed.keyboardOffset);
  feed.viewportRef.current?.measureInWindow((_x, viewTop, _width, height) => {
    const from = viewTop + feed.topInset + MARGIN;
    const to = viewTop + height - rise - feed.endInset.get() - MARGIN;
    const delta = bottom > to ? bottom - to : top < from ? top - from : 0;
    const list = feed.listRef.current;
    if (delta === 0 || !list) return;
    const offset = Math.max(0, list.getState().scroll + delta);
    void list.scrollToOffset({ offset, animated: true });
  });
}
