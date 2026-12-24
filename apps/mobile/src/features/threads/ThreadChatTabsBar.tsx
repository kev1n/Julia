import { isChatStripTab } from "@t3tools/shared/chatStrip";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { workspaceChatTabs } from "@t3tools/client-runtime/state/workspace-chat-sessions";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useEffect } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { useThreadShells } from "../../state/entities";
import { threadFamilies } from "../../state/threads";

export function useVisibleChatStripTabs(
  thread: Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "chatGroupId" | "lineage" | "settledOverride"
  > | null,
): ReadonlyArray<EnvironmentThreadShell> {
  const shells = useThreadShells();
  const settled = thread?.settledOverride === "settled" ? thread : null;
  const environmentId = settled?.environmentId;
  const threadId = settled?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the list leaves older settled threads out, so the open one keeps its strip in the thread family registry
  useEffect(() => {
    if (environmentId === undefined || threadId === undefined) return;
    return threadFamilies.mount(appAtomRegistry, environmentId, threadId);
  }, [environmentId, threadId]);
  if (!thread || !isChatStripTab(thread)) return [];
  const tabs = workspaceChatTabs(shells, thread);
  return tabs.filter((chat) => chat.id === thread.id || chat.tabClosedAt == null);
}

export function ThreadChatTabsBar(props: {
  readonly tabs: ReadonlyArray<EnvironmentThreadShell>;
  readonly activeThreadId: EnvironmentThreadShell["id"];
  readonly top: number;
  readonly onSelectTab: (tab: EnvironmentThreadShell) => void;
}) {
  const gt = useGT();
  if (props.tabs.length <= 1) return null;
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        top: props.top,
        left: 0,
        right: 0,
        zIndex: 10,
      }}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        accessibilityRole="tablist"
        accessibilityLabel={gt`Workspace chats`}
        contentContainerStyle={{ paddingHorizontal: 12, gap: 6, alignItems: "center" }}
      >
        {props.tabs.map((tab) => {
          const active = tab.id === props.activeThreadId;
          const working = isThreadWorking(tab);
          return (
            <Pressable
              key={tab.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={tab.title}
              onPress={() => {
                if (active) return;
                void Haptics.selectionAsync();
                props.onSelectTab(tab);
              }}
              className={
                active
                  ? "h-8 max-w-44 flex-row items-center gap-1.5 rounded-full border border-border bg-card px-3"
                  : "h-8 max-w-44 flex-row items-center gap-1.5 rounded-full border border-border/60 bg-screen/90 px-3"
              }
            >
              {working ? <ActivityIndicator size="small" /> : null}
              <Text
                numberOfLines={1}
                className={
                  active
                    ? "text-xs font-semibold text-foreground"
                    : "text-xs font-medium text-muted-foreground"
                }
              >
                {tab.title}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
