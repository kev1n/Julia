import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  CREW_GROUPS,
  firstSentenceLine,
  latestAt,
  type CrewGroup,
  type CrewMember,
} from "@t3tools/client-runtime/state/captains";
import { visibleThreadPullRequests } from "@t3tools/client-runtime/thread-pull-requests";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, type ScrollViewProps, SectionList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { PullRequestGlyph } from "../../features/pull-requests/pullRequestGlyphs";
import { useOpenLinkedThread } from "../../features/threads/useOpenLinkedThread";
import { cn } from "../../lib/cn";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { TicketPlaceContext, TicketText } from "../tickets/tickets";
import { WorkingMark } from "./CaptainPortrait";
import { askText, useCaptainOfChat } from "./captainsState";
import { FoldingHeader } from "./FoldingHeader";

const GROUP_LABEL: Record<CrewGroup, string | Msg> = {
  needs_you: msg("Needs you"),
  running: msg({ context: "crew threads at work" })`Running`,
  open: msg({ context: "crew threads whose job is not closed" })`Open`,
  closed: msg({ context: "crew threads whose job is closed" })`Closed`,
};

/** What the row says under its title: the ask, how the job closed, or its last reply. */
function useMemberLine(member: CrewMember): { readonly text: string; readonly asks: boolean } {
  const m = useMessages();
  const ask = member.asks[0];
  if (ask) return { text: askText(ask, m), asks: true };
  if (member.job.outcome) return { text: member.job.outcome, asks: false };
  const reply = member.thread.source.latestVisibleMessage;
  return {
    text: reply?.role === "assistant" ? firstSentenceLine(reply.text) : "",
    asks: false,
  };
}

function CrewRow({ member }: { readonly member: CrewMember }) {
  const gt = useGT();
  const open = useOpenLinkedThread();
  const { thread, job } = member;
  const line = useMemberLine(member);
  const pullRequest = visibleThreadPullRequests(thread.pullRequests).at(-1);
  const state =
    job.state === "delivered"
      ? gt({ context: "a job's state" })`Delivered`
      : job.state === "dropped"
        ? gt({ context: "a job's state" })`Dropped`
        : null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() =>
        open({ environmentId: String(thread.environmentId), threadId: String(thread.id) })
      }
      className="min-h-[56px] justify-center gap-0.5 px-4 py-2 active:opacity-70"
    >
      <View className="flex-row items-center gap-2">
        <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-base text-foreground">
          <TicketText text={thread.title} />
        </Text>
        {pullRequest ? (
          <View className="flex-row items-center gap-1">
            <SymbolView
              name={PullRequestGlyph.pullRequest}
              size={14}
              tintColorClassName="accent-foreground-muted"
            />
            <Text className="text-xs tabular-nums text-foreground-muted">
              #{pullRequest.number}
            </Text>
          </View>
        ) : null}
        {member.group === "running" ? (
          <WorkingMark />
        ) : (
          <Text className="text-xs tabular-nums text-foreground-muted">
            <RelativeTime timestamp={latestAt(thread)} />
          </Text>
        )}
      </View>
      {state || line.text ? (
        <Text
          numberOfLines={2}
          className={cn("text-sm", line.asks ? "text-primary-text" : "text-foreground-muted")}
        >
          {state ? <Text className="text-sm text-foreground">{state} </Text> : null}
          <TicketText text={line.text} />
        </Text>
      ) : null}
    </Pressable>
  );
}

const renderScrollView = (props: ScrollViewProps) => <NativeScrollView {...props} />;

/** Fork: a captain's threads, what needs the user first (FORK.md "Captains"). */
export function CrewScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: string; readonly threadId: string }>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const entry = useCaptainOfChat({
    environmentId: EnvironmentId.make(route.params.environmentId),
    threadId: ThreadId.make(route.params.threadId),
  });
  const [folded, setFolded] = useState<ReadonlySet<CrewGroup>>(() => new Set(["closed"]));
  const toggle = (group: CrewGroup) =>
    setFolded((current) => {
      const next = new Set(current);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  const crew = entry?.crew ?? [];
  const sections = CREW_GROUPS.flatMap((group) => {
    const members = crew.filter((member) => member.group === group);
    return members.length === 0
      ? []
      : [{ key: group, count: members.length, data: folded.has(group) ? [] : members }];
  });
  return (
    <View className={Platform.OS === "android" ? "flex-1 bg-header" : "flex-1 bg-screen"}>
      <AppBar
        title={gt`Crew`}
        subtitle={entry?.captain.name}
        onBack={() => navigation.goBack()}
        hideBottomBorder
      />
      <ScreenContent surface="screen">
        {sections.length === 0 ? (
          <View className="flex-1 items-center justify-center px-8">
            <Text className="text-center text-base text-foreground-muted">
              <T>No crew yet</T>
            </Text>
          </View>
        ) : (
          <SectionList<CrewMember, (typeof sections)[number]>
            sections={sections}
            keyExtractor={(member) => member.key}
            renderSectionHeader={({ section }) => (
              <FoldingHeader
                title={m(GROUP_LABEL[section.key])}
                count={section.count}
                expanded={!folded.has(section.key)}
                onToggle={() => toggle(section.key)}
              />
            )}
            renderItem={({ item }) => (
              <TicketPlaceContext value={item.thread}>
                <CrewRow member={item} />
              </TicketPlaceContext>
            )}
            stickySectionHeadersEnabled
            renderScrollComponent={Platform.OS === "ios" ? renderScrollView : undefined}
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={{ paddingTop: 8, paddingBottom: Math.max(insets.bottom, 24) }}
          />
        )}
      </ScreenContent>
    </View>
  );
}
