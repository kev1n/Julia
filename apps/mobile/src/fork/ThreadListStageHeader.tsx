/**
 * Fork: a stage's heading in the open threads (FORK.md "Thread triage"), drawn
 * like the shelf headings but without a toggle.
 */
import {
  threadTriageGroupLabel,
  type ThreadTriageGroup,
} from "@t3tools/client-runtime/state/thread-triage-order";
import { useMessages } from "gt-react-native";
import { memo } from "react";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { cn } from "../lib/cn";

export const ThreadListStageHeader = memo(function ThreadListStageHeader(props: {
  readonly stage: ThreadTriageGroup;
  readonly count: number;
  readonly pane?: "screen" | "sidebar";
}) {
  const m = useMessages();
  const sidebarPane = props.pane === "sidebar";
  const textToneClassName = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  return (
    <View
      accessibilityRole="header"
      className={cn("min-h-8 flex-row items-center gap-2", sidebarPane ? "px-3" : "px-5")}
    >
      <Text
        className={cn("min-w-0 flex-1 text-xs font-t3-medium", textToneClassName)}
        numberOfLines={1}
      >
        {threadTriageGroupLabel(props.stage, m)}
      </Text>
      <Text className={cn("shrink-0 text-xs tabular-nums", textToneClassName)}>{props.count}</Text>
    </View>
  );
});
