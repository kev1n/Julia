import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

/** Fork: a group's heading that stays at the top while its rows pass, and folds them when tapped. */
export function FoldingHeader(props: {
  readonly leading?: ReactNode;
  readonly title: string;
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly size: "large" | "small";
}) {
  const large = props.size === "large";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onToggle}
      className={cn(
        "flex-row items-center gap-3 bg-screen px-4",
        large ? "min-h-[60px] py-2" : "min-h-[44px]",
      )}
    >
      {props.leading}
      <Text
        numberOfLines={1}
        className={cn(
          "min-w-0 shrink font-t3-medium",
          large ? "text-lg text-foreground" : "text-sm text-foreground-muted",
        )}
      >
        {props.title}
      </Text>
      {props.count > 0 ? (
        <Text className={cn("tabular-nums text-foreground-muted", large ? "text-base" : "text-sm")}>
          {props.count}
        </Text>
      ) : null}
      <View className="flex-1" />
      <SymbolView
        name={props.expanded ? "chevron.down" : "chevron.right"}
        size={16}
        tintColorClassName="accent-foreground-muted"
      />
    </Pressable>
  );
}
