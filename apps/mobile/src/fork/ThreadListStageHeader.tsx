/**
 * Fork: a stage's heading in the open threads (FORK.md "Thread triage"). Tapping
 * it collapses or expands the stage's rows, as a project header does.
 */
import {
  threadTriageGroupLabel,
  type ThreadTriageGroup,
} from "@t3tools/client-runtime/state/thread-triage-order";
import { useMessages } from "gt-react-native";
import { memo } from "react";
import { Pressable } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { cn } from "../lib/cn";

export const ThreadListStageHeader = memo(function ThreadListStageHeader(props: {
  readonly stage: ThreadTriageGroup;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly pane?: "screen" | "sidebar";
}) {
  const m = useMessages();
  const sidebarPane = props.pane === "sidebar";
  const textToneClassName = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onToggle}
      className={cn("min-h-8 flex-row items-center gap-2", sidebarPane ? "px-3" : "px-5")}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <SymbolView
        name={props.expanded ? "chevron.down" : "chevron.right"}
        size={12}
        tintColorClassName={
          sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
        }
      />
      <Text
        className={cn("min-w-0 flex-1 text-xs font-t3-medium", textToneClassName)}
        numberOfLines={1}
      >
        {threadTriageGroupLabel(props.stage, m)}
      </Text>
    </Pressable>
  );
});
