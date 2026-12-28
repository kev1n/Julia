/**
 * Fork: a captain's chat in the thread feed: its replies as soft grey bubbles with the portrait, the
 * user's messages as accent bubbles, crew reports as single lines (FORK.md "Captains"). Which rows
 * there are is captainFeedRows.ts. Everything here leaves any other thread as it is.
 */
import { isByPerson } from "@t3tools/client-runtime/state/captain-rows";
import { answeredAsk, isCrewReport } from "@t3tools/client-runtime/state/crew-reports";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import type { Captain } from "@t3tools/contracts/captain";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react-native";
import { createContext, use, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { ScopedVariables } from "uniwind";

import { AppText as Text } from "../../components/ui/AppText";
import { CollapsibleUserMessageBody } from "../../features/threads/CollapsibleUserMessageBody";
import type { GroupedThreadFeedRow } from "../../features/threads/pending-thread-feed";
import { MarkdownImageAvailableWidthContext } from "../../features/threads/ThreadMarkdownImage";
import { useDeferredWork } from "../../features/threads/useDeferredWork";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useNowMinuteMs } from "../../lib/clock";
import { themeColorWithAlpha, type MobileThemeVariables } from "../../lib/mobileTheme";
import type { NativeMarkdownTextStyle } from "../../native/SelectableMarkdownText.types";
import { PageCard, usePageCards } from "../pages/PageCard";
import type { RevealInFeed } from "../pages/revealInFeed";
import { WorkingMark } from "./CaptainPortrait";
import { useCaptainRecordOfChat } from "./captainsState";
import { CrewEvents } from "./CrewEvents";
import { BUBBLE_PADDING, Exchange, Portrait, REPLY_INDENT, replyColorOf, Said } from "./Texts";
import { Typing } from "./Typing";

/** The row's own margin on both sides, and room on the right that tells a reply from a message. */
const REPLY_MARGIN = 16;

interface MarkdownStyles {
  readonly user: { readonly nativeTextStyle: NativeMarkdownTextStyle };
  readonly assistant: { readonly nativeTextStyle: NativeMarkdownTextStyle };
}

export interface CaptainFeed {
  readonly captain: Captain;
  readonly bubbleWidth: number;
  readonly accent: string;
  readonly replyColor: string;
  readonly markdownStyles: MarkdownStyles;
  /** The colours of what a bubble holds beside its text, for the accent behind them. */
  readonly variables: Readonly<Record<string, string>>;
  /** The same for a reply, whose bubble is grey. */
  readonly replyVariables: Readonly<Record<string, string>>;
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
  return {
    captain,
    bubbleWidth: Math.max(0, contentWidth - REPLY_INDENT - REPLY_MARGIN),
    accent,
    replyColor: replyColorOf(theme),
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
    replyVariables: { "--color-user-bubble-foreground-muted": theme["--color-foreground-muted"] },
  };
}

type Row = GroupedThreadFeedRow;

const messageOf = (row: Row) => (row.type === "message" ? row.message : null);

const isReply = (row: Row) => row.type === "sent-message" || messageOf(row)?.role === "assistant";

/** The user's own words, not what an agent, a schedule or a guest sent in their place. */
function isOwnMessage(row: Row): boolean {
  const message = messageOf(row);
  return (
    message?.role === "user" &&
    isByPerson(message) &&
    resolveUserMessagePresentation(message).attribution === null
  );
}

/** What a row of a captain's chat is drawn with instead of the feed's own values. */
export function captainRowStyle(feed: CaptainFeed | null, row: Row) {
  if (feed === null) return undefined;
  if (isOwnMessage(row))
    return {
      userBubbleColor: feed.accent,
      markdownStyles: feed.markdownStyles,
      hidesActions: true,
    };
  if (isReply(row)) return { markdownContentWidth: feed.bubbleWidth - BUBBLE_PADDING * 2 };
  return undefined;
}

interface Reply {
  readonly feed: CaptainFeed;
  readonly rowId: string;
  /** Opens what is behind the reply; null for one of the texts that led to it. */
  readonly portrait: { readonly open: boolean; readonly onPress: () => void } | null;
  /** False where the reply above or below shows it for both. */
  readonly named: boolean;
  readonly faced: boolean;
}

const ReplyContext = createContext<Reply | null>(null);
/** Whether a reply shows its time and its buttons: in a captain's chat, with what is behind it. */
const ActionsContext = createContext(true);
export const useShowsActions = () => use(ActionsContext);

export const CaptainRowActions = (props: { readonly children: ReactNode }) =>
  useShowsActions() ? props.children : null;

interface CaptainFeedRowProps {
  readonly feed: CaptainFeed | null;
  readonly row: Row;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onToggleWork: (runId: RunId) => void;
  readonly children: ReactNode;
}

function CaptainReply(props: CaptainFeedRowProps & { readonly feed: CaptainFeed }) {
  const { feed, row } = props;
  const gt = useGT();
  const [actionsOpen, setActionsOpen] = useState(false);
  const work = row.type === "message" ? row.captainWork : undefined;
  const deferred = useDeferredWork({
    fold: work && {
      runId: work.runIds[0]!,
      expanded: work.open,
      deferredWorkItemIds: work.unloaded,
    },
    environmentId: props.environmentId,
    threadId: props.threadId,
    onToggle: () => work?.runIds.forEach(props.onToggleWork),
  });
  const open = work ? work.open : actionsOpen;
  const reply: Reply = {
    feed,
    rowId: row.id,
    named: row.type !== "message" || row.unnamed !== true,
    faced: row.type !== "message" || row.faceless !== true,
    portrait:
      work || row.terminalAssistant || row.type === "sent-message"
        ? { open, onPress: work ? deferred.toggle : () => setActionsOpen(!open) }
        : null,
  };
  return (
    <ReplyContext value={reply}>
      <ActionsContext value={open}>
        <View style={{ paddingLeft: REPLY_INDENT }}>
          {deferred.loading ? (
            <View className="mb-2 items-start">
              <WorkingMark />
            </View>
          ) : deferred.failed ? (
            <Pressable accessibilityRole="button" onPress={deferred.toggle} className="mb-2 px-1">
              <Text className="text-sm text-foreground-muted">
                {gt`Couldn't load work. Tap to retry.`}
              </Text>
            </Pressable>
          ) : null}
          {props.children}
        </View>
      </ActionsContext>
    </ReplyContext>
  );
}

function dressed(props: CaptainFeedRowProps & { readonly feed: CaptainFeed }): ReactNode {
  const { feed, row, children } = props;
  if (isReply(row)) return <CaptainReply {...props} />;
  // One with a label is a message on its way, which has not reached the captain.
  if (row.type === "thinking" && row.label === undefined)
    return <Typing face={feed.captain.face} color={feed.replyColor} />;
  if (row.type === "activity-group" || row.type === "work-toggle")
    return <View style={{ paddingLeft: REPLY_INDENT }}>{children}</View>;
  const message = messageOf(row);
  if (message === null) return children;
  if (isCrewReport(message) || resolveUserMessagePresentation(message).attribution === "agent")
    return (
      <CrewEvents message={message} environmentId={props.environmentId}>
        {children}
      </CrewEvents>
    );
  const answered = answeredAsk(message);
  if (answered)
    return (
      <View className="mb-3 px-1">
        <Exchange by={feed.captain} {...answered} />
      </View>
    );
  return isOwnMessage(row) ? (
    <ScopedVariables variables={feed.variables}>{children}</ScopedVariables>
  ) : (
    children
  );
}

function Day({ at }: { readonly at: string }) {
  const locale = useFormattingLocale();
  const nowMs = useNowMinuteMs();
  const day = new Date(at);
  const midnight = (time: Date | number) => new Date(time).setHours(0, 0, 0, 0);
  const ago = Math.round((midnight(nowMs) - midnight(day)) / 86_400_000);
  return (
    <Text className="pb-3 pt-1 text-center text-xs text-foreground-muted">
      {ago === 0 ? (
        <T>Today</T>
      ) : ago === 1 ? (
        <T>Yesterday</T>
      ) : (
        day.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric" })
      )}
    </Text>
  );
}

/** Dresses a row of a captain's chat. `children` is the row as any other chat draws it. */
export function CaptainFeedRow(props: CaptainFeedRowProps) {
  const { feed, row } = props;
  if (feed === null) return props.children;
  return (
    <>
      {row.type === "message" && row.startsDay ? <Day at={row.createdAt} /> : null}
      {dressed({ ...props, feed })}
    </>
  );
}

function ReplyPortrait({ reply }: { readonly reply: Reply }) {
  const gt = useGT();
  const portrait = <Portrait face={reply.feed.captain.face} />;
  if (reply.portrait === null) return portrait;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={reply.portrait.open ? gt`Hide the work` : gt`Show the work`}
      accessibilityState={{ expanded: reply.portrait.open }}
      hitSlop={8}
      onPress={reply.portrait.onPress}
      className="active:opacity-70"
    >
      {portrait}
    </Pressable>
  );
}

/** The bubble around a reply's words, beside the portrait. Its actions stay under it. */
export function CaptainReplyBubble(props: {
  readonly imageWidth: number;
  readonly wide: boolean;
  /** Tells apart the bubbles of one reply that has cards between them. */
  readonly foldId?: string;
  readonly children: ReactNode;
}) {
  const reply = use(ReplyContext);
  const [open, setOpen] = useState(false);
  const words = (
    <MarkdownImageAvailableWidthContext value={props.imageWidth}>
      {props.children}
    </MarkdownImageAvailableWidthContext>
  );
  if (reply === null) return words;
  const { feed } = reply;
  const { fontFamily, fontSize } = feed.markdownStyles.assistant.nativeTextStyle;
  return (
    <View style={{ marginLeft: -REPLY_INDENT }}>
      <Said
        by={feed.captain}
        color={feed.replyColor}
        maxWidth={feed.bubbleWidth}
        wide={props.wide}
        named={reply.named}
        portrait={reply.faced ? <ReplyPortrait reply={reply} /> : <View />}
      >
        <ScopedVariables variables={feed.replyVariables}>
          <CollapsibleUserMessageBody
            foldKey={`captain\0${reply.rowId}${props.foldId ?? ""}`}
            availableWidth={props.imageWidth}
            typographyKey={`${fontFamily}:${fontSize}`}
            collapsible
            expanded={open}
            onToggle={() => setOpen(!open)}
            bubbleColor={feed.replyColor}
          >
            {words}
          </CollapsibleUserMessageBody>
        </ScopedVariables>
      </Said>
    </View>
  );
}

/** A card in place of a bubble; in any other chat it is only the card. */
function CardBubble({ children }: { readonly children: ReactNode }) {
  const reply = use(ReplyContext);
  if (reply === null) return children;
  const { feed } = reply;
  return (
    <View style={{ marginLeft: -REPLY_INDENT }}>
      <Said
        by={feed.captain}
        color={feed.replyColor}
        maxWidth={feed.bubbleWidth}
        wide
        bare
        named={reply.named}
        portrait={reply.faced ? <ReplyPortrait reply={reply} /> : <View />}
      >
        {children}
      </Said>
    </View>
  );
}

function CardOrLink(props: {
  readonly url: string;
  readonly rowId: string;
  readonly reveal: RevealInFeed;
  readonly link: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return props.link;
  return (
    <CardBubble>
      <PageCard
        url={props.url}
        rowId={props.rowId}
        reveal={props.reveal}
        onFailed={() => setFailed(true)}
      />
    </CardBubble>
  );
}

/**
 * Fork: a message's text as `children` draws it, or in a final message with cards its texts and the
 * cards between them, in a captain's chat under one name and beside one portrait.
 */
export function WithPageCards(props: {
  readonly message: Parameters<typeof usePageCards>[0];
  readonly rowId: string;
  readonly reveal: RevealInFeed;
  readonly children: (text: string, foldId: string) => ReactNode;
}) {
  const { children, message, rowId } = props;
  const reply = use(ReplyContext);
  const parts = usePageCards(message);
  if (parts === null) return children(message.text, "");
  return parts.map((part, index) => (
    <ReplyContext
      // The parts of a finished message stay as they are.
      // oxlint-disable-next-line react/no-array-index-key
      key={index}
      value={
        reply && {
          ...reply,
          named: reply.named && index === 0,
          faced: reply.faced && index === parts.length - 1,
        }
      }
    >
      <View style={{ marginTop: index === 0 ? 0 : 6 }}>
        {part.kind === "text" ? (
          children(part.text, `\0${index}`)
        ) : (
          <CardOrLink
            key={part.url}
            url={part.url}
            rowId={rowId}
            reveal={props.reveal}
            link={children(`<${part.url}>`, `\0${index}`)}
          />
        )}
      </View>
    </ReplyContext>
  ));
}
