import type { AskOption } from "@t3tools/client-runtime/state/ask-options";
import { T, useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { SendAnswer } from "./answerAsk";
import { WorkingMark } from "./CaptainPortrait";

/** The ask the field above the keyboard writes to. */
export interface AskReply {
  readonly key: string;
  readonly question: string;
  readonly send: SendAnswer;
}

/** What the page keeps for each of its asks, since a row that scrolls far away is taken down. */
export interface AskRowState {
  readonly sending: boolean;
  /** Words that are written and not sent. */
  readonly draft: string;
  readonly onSend: (key: string, send: () => Promise<boolean>) => void;
  readonly onReply: (reply: AskReply) => void;
}

function Details({ text }: { readonly text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <View className="gap-1">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="min-h-[40px] flex-row items-center gap-1.5 self-start pr-4 active:opacity-70"
      >
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={14}
          tintColorClassName="accent-foreground-muted"
        />
        <Text className="text-sm text-foreground-muted">
          <T>Details</T>
        </Text>
      </Pressable>
      {open ? (
        <Text selectable className="text-sm leading-normal text-foreground-secondary">
          {text}
        </Text>
      ) : null}
    </View>
  );
}

/** A whole-width button with its explanation inside, so a thumb hits it and nothing is cut. */
function OptionButton(props: {
  readonly option: AskOption;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const { option } = props;
  const tone = option.recommended ? "text-primary-foreground" : "text-foreground";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "min-h-[48px] justify-center gap-0.5 rounded-[18px] px-4 py-3 active:opacity-70",
        option.recommended ? "bg-primary" : "bg-grouped-card",
      )}
    >
      <Text className={cn("font-t3-medium text-base", tone)}>{option.label}</Text>
      {option.recommended || option.description ? (
        <Text className={cn("text-sm opacity-80", tone)}>
          {option.recommended ? (
            <Text className={cn("font-t3-medium text-sm", tone)}>
              <T>Recommended</T>
            </Text>
          ) : null}
          {option.recommended && option.description ? ". " : null}
          {option.description}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** Fork: one thing that waits on the user, with everything needed to answer it in place. */
export function AskCard(props: {
  readonly askKey: string;
  readonly state: AskRowState;
  /** Who asks, where the heading above does not already say it. */
  readonly who: ReactNode;
  readonly age: ReactNode;
  readonly question: string;
  /** What it rests on, folded until asked for. */
  readonly details: string;
  readonly options: ReadonlyArray<AskOption>;
  readonly allowWords: boolean;
  /** Null where only the thread itself can answer. */
  readonly send: SendAnswer | null;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const { askKey, send, state, question } = props;
  const placeholder = props.options.length > 0 ? gt`Or answer in your own words` : gt`Your answer`;
  return (
    <View
      testID="ask"
      className="gap-3 border-b border-border px-4 pb-5 pt-3"
      style={{ opacity: state.sending ? 0.5 : 1 }}
    >
      <View className="gap-1">
        <View className="min-h-[32px] flex-row items-center gap-3">
          <View className="min-w-0 flex-1 flex-row">{props.who}</View>
          {state.sending ? (
            <WorkingMark />
          ) : (
            <Text className="text-xs tabular-nums text-foreground-muted">{props.age}</Text>
          )}
        </View>
        <Text selectable className="text-base text-foreground">
          {question}
        </Text>
        {props.details ? <Details text={props.details} /> : null}
      </View>
      {props.children}
      {send
        ? props.options.map((option) => (
            <OptionButton
              key={option.value}
              option={option}
              disabled={state.sending}
              onPress={() => state.onSend(askKey, () => send({ option }))}
            />
          ))
        : null}
      {send && props.allowWords ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={state.draft || placeholder}
          disabled={state.sending}
          onPress={() => state.onReply({ key: askKey, question, send })}
          className="min-h-[48px] justify-center rounded-[18px] border border-input-border bg-input px-4 py-3 active:opacity-70"
        >
          <Text
            className={cn("text-base", state.draft ? "text-foreground" : "text-placeholder")}
            numberOfLines={3}
          >
            {state.draft || placeholder}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
