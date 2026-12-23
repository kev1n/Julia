import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

/**
 * Fork: the user's own words for one ask, in the page's last row, so that it stands right above the
 * keyboard. It repeats the question, which the keyboard may have pushed out of sight.
 */
export function AnswerField(props: {
  readonly question: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSend: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const empty = props.value.trim() === "";
  return (
    <View
      className="gap-1 border-t border-border bg-screen pl-4 pr-2 pt-1"
      style={{ paddingBottom: keyboardVisible ? 8 : Math.max(insets.bottom, 12) }}
    >
      <View className="flex-row items-center">
        <Text numberOfLines={2} className="min-w-0 flex-1 text-sm text-foreground-muted">
          {props.question}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Close`}
          onPress={props.onClose}
          className="size-[48px] items-center justify-center active:opacity-70"
        >
          <SymbolView name="xmark" size={18} tintColorClassName="accent-foreground-muted" />
        </Pressable>
      </View>
      <View className="flex-row items-end">
        <AppTextInput
          autoFocus
          multiline
          accessibilityLabel={gt`Your answer`}
          placeholder={gt`Your answer`}
          value={props.value}
          onChangeText={props.onChange}
          className="max-h-[144px] min-h-[48px] min-w-0 flex-1 rounded-[18px] px-4 py-3"
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Send answer`}
          accessibilityState={{ disabled: empty }}
          disabled={empty}
          onPress={props.onSend}
          className="size-[48px] items-center justify-center active:opacity-70"
        >
          <View
            className={cn(
              "size-[36px] items-center justify-center rounded-full",
              empty ? "bg-grouped-card" : "bg-primary",
            )}
          >
            <SymbolView
              name="arrow.up"
              size={20}
              tintColorClassName={empty ? "accent-foreground-muted" : "accent-primary-foreground"}
            />
          </View>
        </Pressable>
      </View>
    </View>
  );
}
