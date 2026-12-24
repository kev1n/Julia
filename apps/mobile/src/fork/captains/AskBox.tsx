import type { AskBox as AskBoxState } from "@t3tools/client-runtime/state/ask-drafts";
import type { Ask } from "@t3tools/client-runtime/state/asks";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import Animated from "react-native-reanimated";

import { ComposerEditor, type ComposerEditorHandle } from "../../components/ComposerEditor";
import {
  COMPOSER_BOTTOM_GUTTER,
  ComposerSurface,
  INLINE_EDITOR_MIN_WIDTH,
  useCompactComposerEditor,
  useComposerChrome,
  useComposerTextStyle,
} from "../../components/ComposerSurface";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { useComposerTextRole } from "../../features/settings/appearance/useScaledTextRole";
import { themeColorWithAlpha } from "../../lib/mobileTheme";

/** Before the editor's own inset, where the thread composer has its attachment button. */
const LEADING_SPACE = 6;

const endOf = (words: string) => ({ start: words.length, end: words.length });

/**
 * Fork: the message box while it answers a question: the parts and the sizes of the thread's own
 * (features/threads/ThreadComposer.tsx), without what an answer cannot carry.
 */
export function AskBox(props: {
  readonly ask: Ask;
  readonly box: AskBoxState;
  /** Makes it an ordinary message box again; it then names the question it answers. */
  readonly onLeave?: () => void;
  /** An answer carries words only, so a pasted picture goes to the message box of a chat. */
  readonly onPasteImages: (uris: ReadonlyArray<string>) => void;
  /** The keyboard is open, or the user asked for it. */
  readonly autoFocus: boolean;
  readonly bottomInset: number;
  readonly contentMaxWidth?: number | undefined;
  readonly onHeightChange?: (height: number) => void;
  readonly onFocusChange?: (focused: boolean) => void;
}) {
  const gt = useGT();
  const { ask, box, onLeave } = props;
  const { picked } = box;
  const editor = useRef<ComposerEditorHandle>(null);
  const [focused, setFocused] = useState(false);
  const chrome = useComposerChrome();
  const text = useComposerTextRole();
  const textStyle = useComposerTextStyle(text);
  const compactEditor = useCompactComposerEditor(
    text,
    box.words !== "",
    Platform.OS === "ios" && focused,
  );
  const { themeVariables } = useAppearancePreferences();
  const changeFocus = (next: boolean) => {
    setFocused(next);
    props.onFocusChange?.(next);
  };
  // What the user adds to a picked reply, or to the draft the box opens with, belongs after it.
  const [selection, setSelection] = useState(() => endOf(box.words));
  const [seenPick, setSeenPick] = useState(picked);
  if (picked !== seenPick) {
    setSeenPick(picked);
    if (picked) setSelection(endOf(box.words));
  }
  // The keyboard can still hold the last word; `send` reads the draft after it has arrived.
  const send = async () => {
    if ((await editor.current?.flushPendingInput()) !== false) box.send();
  };
  return (
    <Animated.View
      testID="ask-box"
      onLayout={(event) => props.onHeightChange?.(event.nativeEvent.layout.height)}
      className="px-[12px]"
      style={{
        paddingTop: 6,
        paddingBottom: props.bottomInset + COMPOSER_BOTTOM_GUTTER,
        backgroundColor:
          Platform.OS === "android"
            ? themeColorWithAlpha(themeVariables["--color-composer-panel"], 1)
            : undefined,
      }}
    >
      <View
        className={
          Platform.OS === "android"
            ? "hidden"
            : "absolute inset-0 bg-linear-to-b from-screen/0 via-screen/60 to-screen/90"
        }
        pointerEvents="none"
      />
      <View className="w-full self-center" style={{ maxWidth: props.contentMaxWidth }}>
        <ComposerSurface
          animateLayout={false}
          style={{
            borderRadius: chrome.borderRadius,
            borderCurve: "circular",
            overflow: "hidden",
            paddingVertical: chrome.paddingVertical,
          }}
        >
          {onLeave ? (
            <View className="-mb-1.5 flex-row items-center pl-3.5">
              <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground-muted">
                {ask.question}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Message ${{ name: ask.by.name }} instead`}
                onPress={onLeave}
                className="h-[40px] w-[44px] shrink-0 items-center justify-center active:opacity-70"
              >
                <SymbolView name="xmark" size={14} tintColorClassName="accent-foreground-muted" />
              </Pressable>
            </View>
          ) : null}
          {picked?.description ? (
            <ScrollView
              className="max-h-[120px] px-3.5 pt-1.5"
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
            >
              <Text className="text-sm text-foreground-muted">{picked.description}</Text>
            </ScrollView>
          ) : null}
          <View onLayout={compactEditor.onRowLayout}>
            <View className="flex-row items-end">
              <View style={{ width: LEADING_SPACE }} />
              <Animated.View
                className="min-w-0 flex-1"
                onLayout={compactEditor.onEditorLayout}
                style={[
                  { minWidth: compactEditor.isExpanded ? 0 : INLINE_EDITOR_MIN_WIDTH },
                  compactEditor.containerStyle,
                  compactEditor.isExpanded ? { flex: 0, width: 0 } : undefined,
                ]}
              />
              <Animated.View style={compactEditor.editorStyle}>
                <ComposerEditor
                  ref={editor}
                  multiline
                  autoFocus={props.autoFocus}
                  value={box.words}
                  selection={selection}
                  onSelectionChange={setSelection}
                  readOnly={!ask.allowWords || box.sending}
                  placeholder={onLeave ? gt`Your answer` : gt`Message ${{ name: ask.by.name }}`}
                  onChangeText={box.write}
                  onPasteImages={props.onPasteImages}
                  onFocus={() => changeFocus(true)}
                  onBlur={() => changeFocus(false)}
                  onSubmit={() => void send()}
                  submitTitle={gt`Send answer`}
                  {...compactEditor.editorProps}
                  textStyle={textStyle}
                />
              </Animated.View>
              <View
                className="min-w-0 shrink flex-row items-center"
                style={
                  compactEditor.isExpanded ? { flex: 1, justifyContent: "flex-end" } : undefined
                }
              >
                <ComposerActionButton
                  size={chrome.controlSize}
                  accessibilityLabel={
                    ask.isOver ? gt`This no longer waits for an answer.` : gt`Send answer`
                  }
                  icon="arrow.up"
                  variant="primary"
                  disabled={!box.canSend}
                  onPress={() => void send()}
                />
              </View>
            </View>
          </View>
        </ComposerSurface>
      </View>
    </Animated.View>
  );
}
