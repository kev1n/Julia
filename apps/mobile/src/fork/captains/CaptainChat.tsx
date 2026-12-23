import { useNavigation } from "@react-navigation/native";
import type { Captain, ScopedThreadRef } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { Keyboard, Pressable, View } from "react-native";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { AskCount, CaptainPortrait, WorkingMark } from "./CaptainPortrait";
import {
  needsByCaptainAtom,
  needText,
  NO_NEEDS,
  useCaptainOfChat,
  useCaptainRecordOfChat,
} from "./captainsState";

/** Fork: a captain's portrait and name in place of the thread's title and its menu. */
export function CaptainTitle(props: {
  readonly captain: Captain;
  /** Only what stands in the way, such as a lost connection. */
  readonly status: string;
}) {
  return (
    <View className="flex-row items-center gap-2.5">
      <CaptainPortrait face={props.captain.face} size={34} radius={10} />
      <View className="min-w-0 shrink">
        <Text textRole="title" numberOfLines={1} className="text-header-foreground">
          {props.captain.name}
        </Text>
        {props.status ? (
          <Text textRole="label" numberOfLines={1} className="text-foreground-muted">
            {props.status}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const useOpenCrew = (ref: ScopedThreadRef | null) => {
  const navigation = useNavigation();
  return () => {
    if (ref === null) return;
    Keyboard.dismiss();
    navigation.navigate("CaptainCrew", {
      environmentId: String(ref.environmentId),
      threadId: String(ref.threadId),
    });
  };
};

/** Fork: the captain of the chat a header stands over, with its button to the crew. */
export function useCaptainHeader(
  ref: ScopedThreadRef,
): { readonly captain: Captain; readonly crewAction: AppBarAction } | null {
  const gt = useGT();
  const captain = useCaptainRecordOfChat(ref);
  const onPress = useOpenCrew(ref);
  return captain === null
    ? null
    : {
        captain,
        crewAction: { accessibilityLabel: gt`Show crew`, icon: "person.2", onPress },
      };
}

/** "Message Ops" for a captain's message box; null leaves the usual words. */
export function useCaptainPlaceholder(ref: ScopedThreadRef | null): string | null {
  const gt = useGT();
  const name = useCaptainRecordOfChat(ref)?.name;
  return name === undefined ? null : gt`Message ${{ name }}`;
}

const PILL_CLASS =
  "mx-4 mb-2 min-h-[44px] max-w-full flex-row items-center gap-2 self-center rounded-full border border-border bg-card px-3.5 active:opacity-70";

/**
 * Fork: above a captain's message box, how many asks wait and the first of them, else how much of
 * its crew is at work. Nothing in any other thread.
 */
export function CaptainPill({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const openCrew = useOpenCrew(threadRef);
  const entry = useCaptainOfChat(threadRef);
  const needs = useAtomValue(
    needsByCaptainAtom,
    (byCaptain) => (entry === null ? undefined : byCaptain.get(entry.key)) ?? NO_NEEDS,
  );
  if (entry === null) return null;
  const first = needs[0];
  if (first)
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          Keyboard.dismiss();
          navigation.navigate("NeedsYou", { captain: entry.key });
        }}
        className={PILL_CLASS}
      >
        <AskCount count={needs.length} />
        <Text numberOfLines={1} className="shrink text-sm text-primary-text">
          {needText(first, m)}
        </Text>
      </Pressable>
    );
  if (entry.runningCount === 0) return null;
  return (
    <Pressable accessibilityRole="button" onPress={openCrew} className={PILL_CLASS}>
      <WorkingMark />
      <Text className="text-sm tabular-nums text-foreground">
        {gt`${{ count: entry.runningCount }} running`}
      </Text>
      <SymbolView name="chevron.right" size={14} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}
