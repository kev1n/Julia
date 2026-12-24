/** Fork: the bubbles that a captain's chat and Needs you are made of (FORK.md "Captains"). */
import type { Speaker } from "@t3tools/client-runtime/state/asks";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { flattenThemeColor, themeColorWithContrast } from "../../lib/mobileTheme";
import type { MobileThemeVariables } from "../../lib/mobileTheme";
import { CaptainPortrait } from "./CaptainPortrait";

const PORTRAIT_SIZE = 30;
const PORTRAIT_GAP = 8;
export const REPLY_INDENT = PORTRAIT_SIZE + PORTRAIT_GAP;
export const BUBBLE_PADDING = 14;
/** What Android's cards keep from the page behind them (lib/mobileThemeVariables.ts). */
const REPLY_CONTRAST = 1.2;

/** Behind a captain's words: the theme's quiet surface, told apart from the page in light and dark. */
export function replyColorOf(theme: MobileThemeVariables): string {
  const page = theme["--color-screen"];
  return themeColorWithContrast(
    flattenThemeColor(theme["--color-subtle"], page),
    page,
    REPLY_CONTRAST,
  );
}

export const useReplyColor = () => replyColorOf(useAppearancePreferences().themeVariables);

export const Portrait = ({ face }: { readonly face: string }) => (
  <CaptainPortrait face={face} size={PORTRAIT_SIZE} radius={9} />
);

/** One text of a captain: its name above, its portrait at the lower left of the words. */
export function Said(props: {
  readonly by: Speaker;
  /** False under another text of the same speaker. */
  readonly named?: boolean;
  readonly color: string;
  readonly maxWidth?: number;
  /** A table or code needs a definite width, as in the user's own bubble. */
  readonly wide?: boolean;
  /** Makes the text a way back to answering it. */
  readonly onPress?: (() => void) | undefined;
  /** In place of the portrait, for one that can be tapped. */
  readonly portrait?: ReactNode;
  readonly children: ReactNode;
}) {
  const { by, maxWidth } = props;
  const bubble = {
    className: "min-w-0 shrink rounded-[20px] py-2.5",
    style: {
      backgroundColor: props.color,
      paddingHorizontal: BUBBLE_PADDING,
      ...(maxWidth === undefined ? null : { maxWidth }),
      ...(props.wide ? { width: maxWidth } : null),
    },
  };
  return (
    <View className="gap-1">
      {props.named === false ? null : (
        <Text
          numberOfLines={1}
          className="text-xs text-foreground-muted"
          style={{ marginLeft: REPLY_INDENT + BUBBLE_PADDING }}
        >
          {by.name}
        </Text>
      )}
      <View className="flex-row items-end" style={{ gap: PORTRAIT_GAP }}>
        <View style={{ width: PORTRAIT_SIZE }}>
          {props.portrait ?? (by.face === null ? null : <Portrait face={by.face} />)}
        </View>
        {props.onPress ? (
          <Pressable
            accessibilityRole="button"
            onPress={props.onPress}
            {...bubble}
            className={`${bubble.className} active:opacity-70`}
          >
            {props.children}
          </Pressable>
        ) : (
          <View {...bubble}>{props.children}</View>
        )}
      </View>
    </View>
  );
}

export const SaidWords = (props: { readonly text: string; readonly selectable?: boolean }) => (
  <Text selectable={props.selectable !== false} className="text-base text-foreground">
    {props.text}
  </Text>
);

/** A question of a captain and what the user answered. */
export function Exchange(props: {
  readonly by: Speaker;
  readonly question: string;
  readonly answer: string;
}) {
  const color = useReplyColor();
  return (
    <View className="gap-3.5">
      <View className="pr-4">
        <Said by={props.by} color={color}>
          <SaidWords text={props.question} />
        </Said>
      </View>
      <View className="items-end">
        <View className="max-w-[85%] rounded-[20px] bg-primary px-3.5 py-2.5">
          <Text selectable className="text-base text-primary-foreground">
            {props.answer}
          </Text>
        </View>
      </View>
    </View>
  );
}
