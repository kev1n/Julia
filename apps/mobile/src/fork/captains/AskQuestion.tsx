import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AskBox } from "@t3tools/client-runtime/state/ask-drafts";
import type { AskOption } from "@t3tools/client-runtime/state/ask-options";
import type { Ask } from "@t3tools/client-runtime/state/asks";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { markdownProseDirection } from "@t3tools/shared/textDirection";
import { T, useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { type LayoutChangeEvent, Pressable, ScrollView, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { useMarkdownPreviewStyles } from "../../features/files/FileMarkdownPreview";
import { ChildApproval } from "../../features/threads/ChildThreadApprovals";
import { useOpenLinkedThread } from "../../features/threads/useOpenLinkedThread";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { askAnswers } from "./answerAsk";
import { Said, SaidWords, useReplyColor } from "./Texts";

export function QuietButton(props: {
  readonly label: ReactNode;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={props.disabled}
      onPress={props.onPress}
      className="min-h-[44px] justify-center px-2 active:opacity-70"
    >
      <Text className="text-sm text-foreground-muted">{props.label}</Text>
    </Pressable>
  );
}

function More({ text, link }: { readonly text: string; readonly link: Ask["moreLink"] }) {
  const styles = useMarkdownPreviewStyles();
  const openLink = useOpenPullRequest();
  return (
    <View className="gap-2">
      <SelectableMarkdownText
        markdown={text}
        textStyle={styles.nativeTextStyle}
        writingDirection={markdownProseDirection(text)}
        onLinkPress={(href) => void openLink(href)}
      />
      {link ? (
        <Pressable
          accessibilityRole="link"
          hitSlop={8}
          onPress={() => void tryOpenWebLink(link.url)}
          className="self-start active:opacity-70"
        >
          <Text className="text-sm text-foreground-muted underline">{link.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** The way to the thread that asks, for what its own sentence does not say. */
function OpenThread({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const open = useOpenLinkedThread();
  return (
    <QuietButton
      label={<T>Open the chat</T>}
      onPress={() =>
        open({ environmentId: String(thread.environmentId), threadId: String(thread.id) })
      }
    />
  );
}

/** The words for a question that is over go nowhere by themselves. */
function OverChoices(props: {
  readonly ask: Ask;
  readonly box: AskBox;
  readonly hasNext: boolean;
  readonly onDrop: () => void;
}) {
  const gt = useGT();
  const { ask, box, onDrop } = props;
  const { chat } = ask;
  const send = async (thread: EnvironmentThreadShell) => {
    if (await box.pass((words) => askAnswers.toChat(thread, words))) onDrop();
  };
  return (
    <View className="-mr-2 items-end">
      <Text accessibilityLiveRegion="polite" className="px-2 text-sm text-foreground-muted">
        {gt`This no longer waits for an answer.`}
      </Text>
      <View className="flex-row flex-wrap justify-end gap-x-2">
        <QuietButton
          label={props.hasNext ? gt`Next question` : gt`Discard draft`}
          disabled={box.sending}
          onPress={onDrop}
        />
        {chat && box.words.trim() !== "" ? (
          <QuietButton
            label={gt`Send to ${{ name: ask.by.name }}`}
            disabled={box.sending}
            onPress={() => void send(chat)}
          />
        ) : null}
      </View>
    </View>
  );
}

/** The bar at the top of a screen, and the space above and below the question. */
const AROUND_QUESTION = 64 + 32;
/** Less than one reply would not show that there are more. */
const LEAST_REPLIES = 72;

/** How high a question may be while the keyboard is open, over what `below` it is as high. */
export function useRoomOverKeyboard(below: number): number | undefined {
  const keyboard = useKeyboardState((state) => (state.isVisible ? state.height : 0));
  const { height } = useSafeAreaFrame();
  const { top } = useSafeAreaInsets();
  return keyboard === 0 ? undefined : height - top - AROUND_QUESTION - keyboard - below;
}

/**
 * Fork: one thing a captain waits for, as its text with the replies it offers under it. A reply that
 * is picked goes into the message box with what it leads to, and leaves with the button.
 */
export function AskQuestion(props: {
  readonly ask: Ask;
  readonly box: AskBox;
  readonly onPick: (option: AskOption) => void;
  readonly onSkip: () => void;
  /** Leaves a question that is over, with what was written for it. */
  readonly onDrop: () => void;
  readonly hasNext: boolean;
  /** Set where the message box does not answer it now, but can. */
  readonly onOpen?: (() => void) | undefined;
  /** What it rests on is shown. */
  readonly told: boolean;
  readonly onTell: () => void;
  readonly onToldLayout?: (event: LayoutChangeEvent) => void;
  /** Where it is higher than this, the question stays and what is under it scrolls. */
  readonly room?: number | undefined;
  /** The key of the captain in whose chat it stands. */
  readonly here?: string;
}) {
  const { ask, box, onOpen, told } = props;
  const { approvals, by, options, thread } = ask;
  const color = useReplyColor();
  const offers = options.length > 0 && ask.onAnswer !== null;
  const ref = thread && scopeThreadRef(thread.environmentId, thread.id);
  return (
    <View className="gap-3.5" style={{ maxHeight: props.room }} testID="ask">
      <View className="pr-4">
        <Said by={by} color={color} onPress={onOpen}>
          <SaidWords text={ask.question} selectable={!onOpen} />
        </Said>
      </View>
      {told || offers ? (
        <ScrollView
          className="shrink grow-0"
          style={props.room === undefined ? undefined : { minHeight: LEAST_REPLIES }}
          contentContainerClassName="gap-3.5"
          scrollEnabled={props.room !== undefined}
          nestedScrollEnabled
          keyboardShouldPersistTaps="always"
          onLayout={told ? props.onToldLayout : undefined}
        >
          {told ? (
            <View className="pr-4">
              <Said by={by} color={color}>
                <More text={ask.more} link={ask.moreLink} />
              </Said>
            </View>
          ) : null}
          {offers ? (
            <View className="items-end gap-2 pl-10">
              {options.map((option) => {
                const selected = box.picked?.value === option.value;
                return (
                  <Pressable
                    key={option.value}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: box.sending, selected }}
                    disabled={box.sending}
                    onPress={() => props.onPick(option)}
                    className={cn(
                      "min-h-[44px] justify-center rounded-[20px] border px-3.5 py-2.5 active:opacity-70",
                      selected ? "border-primary-text bg-subtle-strong" : "border-border",
                    )}
                  >
                    <Text className="text-base text-primary-text">{option.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </ScrollView>
      ) : null}
      {ref && approvals.length > 0 ? (
        // The card brings margins for its place above a message box.
        <View className="-mx-3.5">
          {approvals.map((approval) => (
            <ChildApproval
              key={approval.requestId}
              entry={{ thread: ref, title: thread.title, approval }}
            />
          ))}
        </View>
      ) : null}
      {ask.isOver ? (
        <OverChoices ask={ask} box={box} hasNext={props.hasNext} onDrop={props.onDrop} />
      ) : (
        <View className="-mr-2 flex-row flex-wrap justify-end gap-x-2">
          {ask.more && !told ? (
            <QuietButton label={<T>Tell me more</T>} onPress={props.onTell} />
          ) : null}
          {ref && scopedThreadKey(ref) !== props.here ? <OpenThread thread={thread} /> : null}
          <QuietButton label={<T>Not now</T>} disabled={box.sending} onPress={props.onSkip} />
        </View>
      )}
    </View>
  );
}
