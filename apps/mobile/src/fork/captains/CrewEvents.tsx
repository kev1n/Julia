import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { crewReportLines, type CrewReportLine } from "@t3tools/client-runtime/state/crew-reports";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useOpenLinkedThread } from "../../features/threads/useOpenLinkedThread";
import { useQuietThreadShellSelector } from "../../state/entities";
import { TicketPlaceContext, TicketText } from "../tickets/tickets";
import { CaptainPortrait } from "./CaptainPortrait";
import { useCaptainOfSender } from "./captainsState";

const selectTitle = (shell: { readonly title: string } | null) => shell?.title ?? null;

function CrewEventLine({ line }: { readonly line: CrewReportLine }) {
  const open = useOpenLinkedThread();
  const captain = useCaptainOfSender(line.thread);
  const liveTitle = useQuietThreadShellSelector(line.thread, selectTitle);
  // Another captain speaks under its own name, a crew thread under its title.
  const title =
    captain?.key === scopedThreadKey(line.thread)
      ? captain.captain.name
      : (liveTitle ?? line.title);
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() =>
        open({
          environmentId: String(line.thread.environmentId),
          threadId: String(line.thread.threadId),
        })
      }
      className="min-h-[40px] flex-row items-center gap-2 active:opacity-70"
    >
      {captain ? (
        <CaptainPortrait face={captain.captain.face} size={20} radius={5} />
      ) : (
        <SymbolView
          name="bubble.left.and.bubble.right"
          size={18}
          tintColorClassName="accent-foreground-muted"
        />
      )}
      <Text numberOfLines={1} className="max-w-[45%] shrink-0 text-sm text-foreground">
        {title}
      </Text>
      <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground-muted">
        <TicketPlaceContext value={{ environmentId: line.thread.environmentId }}>
          <TicketText text={line.text} />
        </TicketPlaceContext>
      </Text>
      {line.more > 0 ? (
        <Text className="text-xs tabular-nums text-foreground-muted">+{line.more}</Text>
      ) : null}
    </Pressable>
  );
}

/**
 * Fork: what the crew told its captain, one line for each thread. A message without a thread behind
 * it keeps the row it has in any other chat, which `children` is.
 */
export function CrewEvents(props: {
  readonly message: Parameters<typeof crewReportLines>[0];
  readonly environmentId: EnvironmentId;
  readonly children: ReactNode;
}) {
  const lines = crewReportLines(props.message, props.environmentId);
  if (lines.length === 0) return props.children;
  return (
    <View className="mb-3 px-1">
      {lines.map((line) => (
        <CrewEventLine key={scopedThreadKey(line.thread)} line={line} />
      ))}
    </View>
  );
}
