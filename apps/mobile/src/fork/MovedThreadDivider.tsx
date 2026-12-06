/**
 * Fork: a moved thread's first message, drawn as upstream draws a thread that moved machines
 * ("Thread moved · Mac A → Mac B") instead of as the long prompt the agent reads. Tapping it
 * shows the conversation the move carried.
 */
import { parseMoveMessage } from "@t3tools/client-runtime/thread-move";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Pressable, View, type ColorValue } from "react-native";

import { EnvironmentMachineSymbol } from "../components/EnvironmentMachineSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { SymbolView } from "../components/ui/AppSymbol";
import { ThreadContextDivider } from "../features/threads/thread-context-divider";
import { useEnvironments } from "../state/environments";

export function isMoveMessage(text: string): boolean {
  return text.startsWith('This thread ("') && parseMoveMessage(text) !== null;
}

function Machine({ label }: { readonly label: string }) {
  const { environments } = useEnvironments();
  const environment = environments.find((candidate) => candidate.label === label);
  return (
    <View className="max-w-full flex-row items-center gap-1.5">
      <EnvironmentMachineSymbol
        kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
        size={12}
        tintColorClassName="accent-foreground-muted"
      />
      <Text numberOfLines={1} className="shrink font-t3-medium text-xs text-foreground-muted">
        {label}
      </Text>
    </View>
  );
}

export function MovedThreadDivider(props: {
  readonly text: string;
  readonly iconColor: ColorValue;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const moved = parseMoveMessage(props.text);
  if (!moved) return null;
  return (
    <View>
      {props.expanded ? (
        <View className="mb-2 gap-3 border-l border-separator py-1 pl-3">
          {moved.messages.map((message) => (
            <View key={message.offset} className="gap-1">
              <Text className="font-t3-medium text-xs text-foreground-muted">
                {message.role === "user" ? gt("You") : gt("Agent")}
              </Text>
              <Text selectable className="text-sm text-foreground-muted">
                {message.text}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityHint={
          props.expanded ? gt("Hide the earlier conversation") : gt("Show the earlier conversation")
        }
        onPress={props.onToggle}
      >
        <ThreadContextDivider
          icon="arrow.up.right"
          iconColor={props.iconColor}
          label={gt("Thread moved")}
        >
          <View className="flex-row flex-wrap items-center justify-center gap-1.5">
            <Machine label={moved.fromMachine} />
            <SymbolView name="arrow.right" size={12} tintColor={props.iconColor} />
            <Machine label={moved.toMachine} />
          </View>
        </ThreadContextDivider>
      </Pressable>
    </View>
  );
}
