import { askBox, type AskDraftStore } from "@t3tools/client-runtime/state/ask-drafts";
import type { AskOption } from "@t3tools/client-runtime/state/ask-options";
import { markdownProseDirection } from "@t3tools/shared/textDirection";
import { T, useGT } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ComposerSurface } from "../../components/ComposerSurface";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useMarkdownPreviewStyles } from "../../features/files/FileMarkdownPreview";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import type { SendAnswer } from "./answerAsk";
import { Said, type Speaker, useReplyColor } from "./Texts";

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

function More(props: {
  readonly text: string;
  readonly link: { readonly label: string; readonly url: string } | null;
}) {
  const { link, text } = props;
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

/**
 * Keeps the end of the chat in view, or the start of what "Tell me more" added, until the user
 * scrolls. `place` names what is shown, so that the next question is not held where this one was.
 */
function useReadingPlace(place: string, told: boolean) {
  const list = useRef<ScrollViewInstance>(null);
  const toldAt = useRef(0);
  const offset = useRef(0);
  const height = useRef(0);
  const movedAt = useRef<string | null>(null);
  const settle = () => {
    if (movedAt.current === place) return;
    if (told) list.current?.scrollTo({ y: toldAt.current, animated: false });
    else list.current?.scrollToEnd({ animated: false });
  };
  return {
    scrollProps: {
      ref: list,
      scrollEventThrottle: 16,
      onScrollBeginDrag: () => {
        movedAt.current = place;
      },
      onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
        offset.current = nativeEvent.contentOffset.y;
      },
      onContentSizeChange: settle,
      // The keyboard takes its room from the top, so what stood above the box still does.
      onLayout: ({ nativeEvent }: LayoutChangeEvent) => {
        const lost = height.current - nativeEvent.layout.height;
        height.current = nativeEvent.layout.height;
        if (movedAt.current !== place) settle();
        else list.current?.scrollTo({ y: Math.max(0, offset.current + lost), animated: false });
      },
    },
    onToldLayout: ({ nativeEvent }: LayoutChangeEvent) => {
      toldAt.current = nativeEvent.layout.y;
      settle();
    },
  };
}

/**
 * Fork: one thing a captain waits for, as a chat: its text, the replies it offers and a message box.
 * A reply that is picked goes into the box with what it leads to, and leaves with the button.
 */
export function AskChat(props: {
  /** Names the question; words written for one never go to the next. */
  readonly askKey: string;
  readonly needKey: string;
  readonly drafts: AskDraftStore;
  readonly by: Speaker;
  readonly question: string;
  /** What it rests on, told when the user asks. */
  readonly more: string;
  readonly moreLink: { readonly label: string; readonly url: string } | null;
  readonly options: ReadonlyArray<AskOption>;
  readonly allowWords: boolean;
  /** Null where only the thread itself can answer. */
  readonly send: SendAnswer | null;
  readonly onAnswered: (said: { readonly question: string; readonly answer: string }) => void;
  readonly onSkip: () => void;
  /** What was asked and answered before it. */
  readonly earlier: ReactNode;
  /** Another way to answer or to read on, beside "Not now". */
  readonly aside?: ReactNode;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
  const color = useReplyColor();
  const { by, options } = props;
  const ask = askBox(props.drafts, props);
  const { picked, sending } = ask;
  const [toldKey, setToldKey] = useState<string | null>(null);
  const told = toldKey === props.askKey;
  const { scrollProps, onToldLayout } = useReadingPlace(`${props.askKey}:${told}`, told);
  return (
    <View className="flex-1" testID="ask">
      <ScreenScrollView
        {...scrollProps}
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "flex-end",
          gap: 14,
          paddingHorizontal: 16,
          paddingVertical: 16,
        }}
      >
        {props.earlier}
        <View className="pr-4">
          <Said by={by} color={color}>
            <Text selectable className="text-base text-foreground">
              {props.question}
            </Text>
          </Said>
        </View>
        {told ? (
          <View className="pr-4" onLayout={onToldLayout}>
            <Said by={by} color={color}>
              <More text={props.more} link={props.moreLink} />
            </Said>
          </View>
        ) : null}
        {props.children}
        {options.length > 0 && props.send ? (
          <View className="items-end gap-2 pl-10">
            {options.map((option) => (
              <Pressable
                key={option.value}
                accessibilityRole="button"
                accessibilityState={{
                  disabled: sending,
                  selected: picked?.value === option.value,
                }}
                disabled={sending}
                onPress={() => ask.pick(option)}
                className={cn(
                  "min-h-[44px] justify-center rounded-[20px] border px-3.5 py-2.5 active:opacity-70",
                  picked?.value === option.value
                    ? "border-primary-text bg-subtle-strong"
                    : "border-border",
                )}
              >
                <Text className="text-base text-primary-text">{option.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <View className="-mr-2 flex-row flex-wrap justify-end gap-x-2">
          {props.more && !told ? (
            <QuietButton label={<T>Tell me more</T>} onPress={() => setToldKey(props.askKey)} />
          ) : null}
          {props.aside}
          <QuietButton label={<T>Not now</T>} disabled={sending} onPress={props.onSkip} />
        </View>
      </ScreenScrollView>
      {props.send && (props.allowWords || options.length > 0) ? (
        <View
          className="px-3 pt-1"
          style={{ paddingBottom: keyboardVisible ? 8 : Math.max(insets.bottom, 12) }}
        >
          <ComposerSurface animateLayout={false} style={{ borderRadius: 27 }}>
            {picked?.description ? (
              <ScrollView
                className="max-h-[120px] px-4 pt-3"
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
              >
                <Text className="text-sm text-foreground-muted">{picked.description}</Text>
              </ScrollView>
            ) : null}
            <View className="flex-row items-end pl-1">
              <AppTextInput
                multiline
                accessibilityLabel={gt`Your answer`}
                placeholder={gt`Message ${{ name: by.name }}`}
                value={ask.words}
                editable={props.allowWords && !sending}
                onChangeText={ask.write}
                className="max-h-[140px] min-h-[52px] flex-1 border-0 bg-transparent px-3 py-3.5"
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Send answer`}
                accessibilityState={{ disabled: !ask.canSend, busy: sending }}
                disabled={!ask.canSend}
                onPress={ask.send}
                className="size-[52px] items-center justify-center active:opacity-70"
              >
                <View
                  className={cn(
                    "size-[36px] items-center justify-center rounded-full",
                    ask.canSend ? "bg-primary" : "bg-subtle-strong",
                  )}
                >
                  <SymbolView
                    name="arrow.up"
                    size={20}
                    tintColorClassName={
                      ask.canSend ? "accent-primary-foreground" : "accent-foreground-muted"
                    }
                  />
                </View>
              </Pressable>
            </View>
          </ComposerSurface>
        </View>
      ) : null}
    </View>
  );
}
