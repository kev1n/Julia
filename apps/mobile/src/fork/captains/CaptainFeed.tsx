/**
 * Fork: a captain's chat in the thread feed: its replies as soft grey bubbles with the portrait, the
 * user's messages as accent bubbles, crew reports as single lines (FORK.md "Captains"). Everything
 * here leaves any other thread as it is.
 */
import { answeredAsk, isCrewReport } from "@t3tools/client-runtime/state/crew-reports";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import type { Captain, EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { createContext, use, type ReactNode } from "react";
import { View } from "react-native";
import { ScopedVariables } from "uniwind";

import { AppText as Text } from "../../components/ui/AppText";
import type { GroupedThreadFeedRow } from "../../features/threads/pending-thread-feed";
import { MarkdownImageAvailableWidthContext } from "../../features/threads/ThreadMarkdownImage";
import {
  flattenThemeColor,
  themeColorWithAlpha,
  themeColorWithContrast,
  type MobileThemeVariables,
} from "../../lib/mobileTheme";
import type { NativeMarkdownTextStyle } from "../../native/SelectableMarkdownText.types";
import { CaptainPortrait } from "./CaptainPortrait";
import { useCaptainRecordOfChat } from "./captainsState";
import { CrewEvents } from "./CrewEvents";

const PORTRAIT_SIZE = 30;
const PORTRAIT_GAP = 8;
const REPLY_INDENT = PORTRAIT_SIZE + PORTRAIT_GAP;
const BUBBLE_PADDING = 14;
/** The row's own margin on both sides, and room on the right that tells a reply from a message. */
const REPLY_MARGIN = 16;
/** What Android's cards keep from the page behind them (lib/mobileThemeVariables.ts). */
const REPLY_CONTRAST = 1.2;

interface MarkdownStyles {
  readonly user: { readonly nativeTextStyle: NativeMarkdownTextStyle };
  readonly assistant: { readonly nativeTextStyle: NativeMarkdownTextStyle };
}

export interface CaptainFeed {
  readonly captain: Captain;
  readonly bubbleWidth: number;
  readonly accent: string;
  /** Behind a reply: the theme's quiet surface, told apart from the page in light and dark alike. */
  readonly replyColor: string;
  readonly markdownStyles: MarkdownStyles;
  /** The colours of what a bubble holds beside its text, for the accent behind them. */
  readonly variables: Readonly<Record<string, string>>;
}

export function useCaptainFeed(
  ref: ScopedThreadRef | null,
  contentWidth: number,
  markdownStyles: MarkdownStyles,
  theme: MobileThemeVariables,
): CaptainFeed | null {
  const captain = useCaptainRecordOfChat(ref);
  if (captain === null) return null;
  const accent = theme["--color-primary"];
  const text = theme["--color-primary-foreground"];
  const page = theme["--color-screen"];
  return {
    captain,
    bubbleWidth: Math.max(0, contentWidth - REPLY_INDENT - REPLY_MARGIN),
    accent,
    replyColor: themeColorWithContrast(
      flattenThemeColor(theme["--color-subtle"], page),
      page,
      REPLY_CONTRAST,
    ),
    markdownStyles: {
      ...markdownStyles,
      user: {
        nativeTextStyle: {
          ...markdownStyles.user.nativeTextStyle,
          color: text,
          strongColor: text,
          mutedColor: text,
          linkColor: text,
          inlineCodeColor: text,
          codeColor: text,
          codeBackgroundColor: themeColorWithAlpha(text, 0.18),
          fileTextColor: text,
          quoteMarkerColor: text,
          dividerColor: text,
        },
      },
    },
    variables: {
      "--color-user-bubble": accent,
      "--color-user-bubble-foreground": text,
      "--color-user-bubble-foreground-muted": themeColorWithAlpha(text, 0.78),
      "--color-user-bubble-skill-foreground": text,
    },
  };
}

type Row = GroupedThreadFeedRow;

const messageOf = (row: Row) => (row.type === "message" ? row.message : null);

const isReply = (row: Row) => row.type === "sent-message" || messageOf(row)?.role === "assistant";

/** The user's own words, not what an agent, a schedule or a guest sent in their place. */
function isOwnMessage(row: Row): boolean {
  const message = messageOf(row);
  return message?.role === "user" && resolveUserMessagePresentation(message).attribution === null;
}

/** What a row of a captain's chat is drawn with instead of the feed's own values. */
export function captainRowStyle(feed: CaptainFeed | null, row: Row) {
  if (feed === null) return undefined;
  if (isOwnMessage(row))
    return { userBubbleColor: feed.accent, markdownStyles: feed.markdownStyles };
  if (isReply(row)) return { markdownContentWidth: feed.bubbleWidth - BUBBLE_PADDING * 2 };
  return undefined;
}

const ReplyContext = createContext<CaptainFeed | null>(null);

/** What the user answered from Needs you, with the question it answers. */
function AnsweredAsk(props: { readonly question: string; readonly answer: string }) {
  return (
    <View className="mb-3 items-end">
      <View className="max-w-[85%] gap-1 rounded-[20px] bg-primary px-3.5 py-2.5">
        <Text numberOfLines={2} className="text-xs text-primary-foreground opacity-80">
          {props.question}
        </Text>
        <Text selectable className="text-base text-primary-foreground">
          {props.answer}
        </Text>
      </View>
    </View>
  );
}

/** Dresses a row of a captain's chat. `children` is the row as any other chat draws it. */
export function CaptainFeedRow(props: {
  readonly feed: CaptainFeed | null;
  readonly row: Row;
  readonly environmentId: EnvironmentId;
  readonly children: ReactNode;
}) {
  const { feed, row, children } = props;
  if (feed === null) return children;
  if (isReply(row))
    return (
      <ReplyContext value={feed}>
        <View style={{ paddingLeft: REPLY_INDENT }}>{children}</View>
      </ReplyContext>
    );
  const message = messageOf(row);
  if (message === null) return children;
  if (isCrewReport(message) || resolveUserMessagePresentation(message).attribution === "agent")
    return (
      <CrewEvents message={message} environmentId={props.environmentId}>
        {children}
      </CrewEvents>
    );
  const answered = answeredAsk(message);
  if (answered) return <AnsweredAsk {...answered} />;
  return isOwnMessage(row) ? (
    <ScopedVariables variables={feed.variables}>{children}</ScopedVariables>
  ) : (
    children
  );
}

/** The bubble around a reply's words, beside the portrait. Its actions stay under it. */
export function CaptainReplyBubble(props: {
  readonly imageWidth: number;
  /** A table or code needs a definite width, as in the user's own bubble. */
  readonly wide: boolean;
  readonly children: ReactNode;
}) {
  const feed = use(ReplyContext);
  const words = (
    <MarkdownImageAvailableWidthContext value={props.imageWidth}>
      {props.children}
    </MarkdownImageAvailableWidthContext>
  );
  if (feed === null) return words;
  return (
    <View className="flex-row items-end" style={{ marginLeft: -REPLY_INDENT, gap: PORTRAIT_GAP }}>
      <CaptainPortrait face={feed.captain.face} size={PORTRAIT_SIZE} radius={9} />
      <View
        className="min-w-0 rounded-[20px] py-2.5"
        style={{
          backgroundColor: feed.replyColor,
          paddingHorizontal: BUBBLE_PADDING,
          maxWidth: feed.bubbleWidth,
          ...(props.wide ? { width: feed.bubbleWidth } : null),
        }}
      >
        {words}
      </View>
    </View>
  );
}
