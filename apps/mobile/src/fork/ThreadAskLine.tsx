/**
 * Fork: what the agent needs from the user, under the title of a row in "Waiting on you": the
 * first ask, and how many more there are (FORK.md "Thread triage").
 */
import type { ThreadTriage } from "@t3tools/contracts/threadTriage";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { cn } from "../lib/cn";

export function ThreadAskLine(props: {
  readonly asks: NonNullable<ThreadTriage["needs"]>;
  readonly textClassName: string;
}) {
  const more = props.asks.length - 1;
  return (
    <View className="flex-row gap-1.5">
      <Text className={cn("shrink text-xs", props.textClassName)} numberOfLines={1}>
        {props.asks[0]?.text}
      </Text>
      {more > 0 ? <Text className={cn("text-xs", props.textClassName)}>+{more}</Text> : null}
    </View>
  );
}
