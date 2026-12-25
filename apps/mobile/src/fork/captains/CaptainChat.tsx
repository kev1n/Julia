import { useNavigation } from "@react-navigation/native";
import type { Captain } from "@t3tools/contracts/captain";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { Keyboard, Pressable, View } from "react-native";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { CaptainPortrait, WorkingMark } from "./CaptainPortrait";
import { useCaptainOfChat, useCaptainRecordOfChat } from "./captainsState";
import { Said, SaidWords, useReplyColor } from "./Texts";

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

/** Fork: above a captain's message box, how much of its crew is at work. */
export function CaptainPill({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const openCrew = useOpenCrew(threadRef);
  const count = useCaptainOfChat(threadRef)?.runningCount ?? 0;
  if (count === 0) return null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={openCrew}
      className="mx-4 mb-2 min-h-[44px] max-w-full flex-row items-center gap-2 self-center rounded-full border border-border bg-card px-3.5 active:opacity-70"
    >
      <WorkingMark />
      <Text className="text-sm tabular-nums text-foreground">{gt`${{ count }} running`}</Text>
      <SymbolView name="chevron.right" size={14} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}

/** Fork: who a captain is, in a chat where nobody spoke yet. */
export function CaptainIntro({ captain }: { readonly captain: Captain }) {
  const gt = useGT();
  const color = useReplyColor();
  return (
    <View className="px-1" testID="captain-intro">
      <Said by={captain} color={color}>
        <SaidWords text={gt`I look after this: ${{ role: captain.role }}`} />
      </Said>
    </View>
  );
}
