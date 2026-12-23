import {
  captainStatusLine,
  latestAt,
  type CaptainEntry,
} from "@t3tools/client-runtime/state/captains";
import type { Need } from "@t3tools/client-runtime/state/needs-you";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { AskCount, CaptainPortrait, WorkingMark } from "./CaptainPortrait";
import { needText } from "./captainsState";

export interface CaptainItemProps {
  readonly entry: CaptainEntry;
  readonly needs: ReadonlyArray<Need>;
  /** Its chat, or one of its crew's, is the open thread beside the list. */
  readonly selected: boolean;
  /** The colour behind the item, for the rim around what sits on a portrait. */
  readonly rimClassName: string;
  readonly onOpen: () => void;
}

/** One name for screen readers: who it is, what waits, and whether it is at work. */
function useItemLabel({ entry, needs }: CaptainItemProps): string {
  const gt = useGT();
  return [
    entry.captain.name,
    needs.length > 0 ? gt`Asks waiting for you: ${{ count: needs.length }}` : null,
    entry.working ? gt({ context: "thread status" })`Working` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/** One of the first three: a large portrait with the name under it. */
export function CaptainTile(props: CaptainItemProps) {
  const { entry, needs, rimClassName } = props;
  const label = useItemLabel(props);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onOpen}
      className={cn(
        "w-1/3 max-w-[136px] items-center gap-1.5 rounded-[20px] p-2 active:opacity-70",
        props.selected && "bg-thread-selected",
      )}
    >
      <View className="w-full">
        <CaptainPortrait face={entry.captain.face} size="100%" radius={18} />
        <AskCount
          count={needs.length}
          className={cn(
            "absolute -right-1.5 -top-1.5 h-[26px] min-w-[26px] border-2",
            rimClassName,
          )}
        />
        {entry.working ? (
          <View className="absolute bottom-1 right-1 size-[24px] items-center justify-center rounded-lg bg-screen">
            <WorkingMark />
          </View>
        ) : null}
      </View>
      <Text numberOfLines={1} className="max-w-full font-t3-medium text-sm text-foreground">
        {entry.captain.name}
      </Text>
    </Pressable>
  );
}

/** A captain after the first three: a small portrait, its name, the time and what matters now. */
export function CaptainRow(props: CaptainItemProps) {
  const { entry, needs, rimClassName } = props;
  const m = useMessages();
  const label = useItemLabel(props);
  const need = needs[0];
  const line = need ? needText(need, m) : captainStatusLine(entry);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[label, line].filter(Boolean).join(", ")}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onOpen}
      className={cn(
        "min-h-[60px] flex-row items-center gap-3 rounded-[20px] px-3 py-2 active:opacity-70",
        props.selected && "bg-thread-selected",
      )}
    >
      <View>
        <CaptainPortrait face={entry.captain.face} size={44} radius={12} />
        <AskCount
          count={needs.length}
          className={cn("absolute -right-1.5 -top-1.5 border-2", rimClassName)}
        />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <Text
            numberOfLines={1}
            className="min-w-0 flex-1 font-t3-medium text-base text-foreground"
          >
            {entry.captain.name}
          </Text>
          {entry.working ? (
            <WorkingMark />
          ) : (
            <Text className="text-xs tabular-nums text-foreground-muted">
              <RelativeTime timestamp={latestAt(entry.thread)} />
            </Text>
          )}
        </View>
        {line ? (
          <Text
            numberOfLines={1}
            className={cn("text-sm", need ? "text-primary-text" : "text-foreground-muted")}
          >
            {line}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
