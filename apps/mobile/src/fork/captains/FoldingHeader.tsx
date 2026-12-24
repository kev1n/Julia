import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";

/** Fork: a group's heading that stays at the top while its rows pass, and folds them when tapped. */
export function FoldingHeader(props: {
  readonly title: string;
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onToggle}
      className="min-h-[44px] flex-row items-center gap-3 bg-screen px-4"
    >
      <Text
        numberOfLines={1}
        className="min-w-0 shrink font-t3-medium text-sm text-foreground-muted"
      >
        {props.title}
      </Text>
      <Text className="text-sm tabular-nums text-foreground-muted">{props.count}</Text>
      <View className="flex-1" />
      <SymbolView
        name={props.expanded ? "chevron.down" : "chevron.right"}
        size={16}
        tintColorClassName="accent-foreground-muted"
      />
    </Pressable>
  );
}
