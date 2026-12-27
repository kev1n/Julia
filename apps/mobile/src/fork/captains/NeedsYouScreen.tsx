import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { type Ask, isAnswerable, speakerOf } from "@t3tools/client-runtime/state/asks";
import type { NeedQueue } from "@t3tools/client-runtime/state/need-queue";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { truncate } from "@t3tools/shared/String";
import { T, useGT, useMessages } from "gt-react-native";
import { type ReactNode, useRef, useState } from "react";
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  type ScrollViewInstance,
  View,
} from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";

import { useComposerBottomInset } from "../../components/ComposerSurface";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useOpenLinkedThread } from "../../features/threads/useOpenLinkedThread";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useComposerAttachmentActions } from "../../state/use-composer-attachment-actions";
import { TicketPlaceContext } from "../tickets/tickets";
import { AskBox } from "./AskBox";
import { AskQuestion, useQuestionRoom } from "./AskQuestion";
import { needText, outsideAsksAtom } from "./captainsState";
import { Exchange } from "./Texts";
import { useNeedQueue } from "./useNeedQueue";

/** Android draws a menu title with "…" on one line, and wraps any other over as many as it takes. */
const menuTitle = (text: string) => truncate(text, 60).replace(/\.{3}$/, "…");

/**
 * Keeps the end of the chat in view, or the start of what "Tell me more" added, until the user
 * scrolls. `place` names what is shown, so that the next question is not held where this one was.
 */
function useReadingPlace(place: string, told: boolean) {
  const list = useRef<ScrollViewInstance>(null);
  const askAt = useRef(0);
  const toldAt = useRef(0);
  const offset = useRef(0);
  const height = useRef(0);
  const movedAt = useRef<string | null>(null);
  const settle = () => {
    if (movedAt.current === place) return;
    if (told) list.current?.scrollTo({ y: askAt.current + toldAt.current, animated: false });
    else list.current?.scrollToEnd({ animated: false });
  };
  return {
    scrollProps: {
      ref: list,
      scrollEventThrottle: 16,
      onScrollBeginDrag: () => {
        movedAt.current = place;
      },
      onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
        offset.current = nativeEvent.contentOffset.y;
      },
      onContentSizeChange: settle,
      // The keyboard takes its room from the top, so what stood above the box still does.
      onLayout: ({ nativeEvent }: LayoutChangeEvent) => {
        const lost = height.current - nativeEvent.layout.height;
        height.current = nativeEvent.layout.height;
        if (movedAt.current !== place) settle();
        else list.current?.scrollTo({ y: Math.max(0, offset.current + lost), animated: false });
      },
    },
    onAskLayout: ({ nativeEvent }: LayoutChangeEvent) => {
      askAt.current = nativeEvent.layout.y;
    },
    onToldLayout: ({ nativeEvent }: LayoutChangeEvent) => {
      toldAt.current = nativeEvent.layout.y;
      settle();
    },
  };
}

/** An answer cannot carry a picture, so it goes to the message box of the chat that asks. */
function usePasteIntoChat(chat: EnvironmentThreadShell | null) {
  const gt = useGT();
  const openThread = useOpenLinkedThread();
  const { onNativePasteImages } = useComposerAttachmentActions({
    draftKey: chat && scopedThreadKey(chat.environmentId, chat.id),
    serverConfig: useEnvironmentServerConfig(chat?.environmentId ?? null),
  });
  return async (uris: ReadonlyArray<string>) => {
    if (chat === null) return Dialog.alert(gt`An answer cannot carry a picture.`);
    if (await onNativePasteImages(uris))
      openThread({ environmentId: String(chat.environmentId), threadId: String(chat.id) });
  };
}

function CurrentNeed(props: {
  readonly queue: NeedQueue;
  readonly ask: Ask;
  readonly errors: ReactNode;
}) {
  const { ask, queue } = props;
  const { box } = queue;
  const [toldKey, setToldKey] = useState<string | null>(null);
  const told = toldKey === ask.askKey;
  const { scrollProps, onAskLayout, onToldLayout } = useReadingPlace(`${ask.askKey}:${told}`, told);
  const keyboardOpen = useKeyboardState((keyboard) => keyboard.isVisible);
  const bottomInset = useComposerBottomInset();
  const pasteIntoChat = usePasteIntoChat(ask.chat);
  const [boxHeight, setBoxHeight] = useState(0);
  const room = useQuestionRoom(boxHeight);
  if (box === null) return null;
  const place = ask.thread ?? ask.chat;
  return (
    <TicketPlaceContext value={place}>
      <View className="flex-1">
        <ScreenScrollView
          {...scrollProps}
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: "flex-end",
            gap: 14,
            paddingHorizontal: 16,
            paddingVertical: 16,
          }}
        >
          {props.errors}
          <View className="grow" />
          {queue.answered.map((answered) => (
            <TicketPlaceContext
              key={answered.key}
              value={{ environmentId: answered.environmentId }}
            >
              <Exchange {...answered} />
            </TicketPlaceContext>
          ))}
          <View onLayout={onAskLayout}>
            <AskQuestion
              key={ask.askKey}
              ask={ask}
              box={box}
              told={told}
              onTell={() => setToldKey(ask.askKey)}
              onToldLayout={onToldLayout}
              room={isAnswerable(ask) ? room : undefined}
              onPick={box.pick}
              onSkip={queue.skip}
              onDrop={queue.drop}
              hasNext={queue.hasNext}
            />
          </View>
        </ScreenScrollView>
        {isAnswerable(ask) ? (
          <AskBox
            key={ask.askKey}
            ask={ask}
            box={box}
            autoFocus={keyboardOpen}
            bottomInset={keyboardOpen ? 0 : bottomInset}
            onHeightChange={setBoxHeight}
            onPasteImages={(uris) => void pasteIntoChat(uris)}
          />
        ) : null}
      </View>
    </TicketPlaceContext>
  );
}

function Quiet(props: { readonly title: ReactNode; readonly children?: ReactNode }) {
  return (
    <View className="flex-1 items-center justify-center gap-4 px-8">
      <Text className="text-center text-base text-foreground-muted">{props.title}</Text>
      {props.children}
    </View>
  );
}

/**
 * Fork: everything that waits on the user, over all captains, threads and machines, as a chat: one
 * question at a time, and the next once it is answered or put off (FORK.md "Captains").
 */
export function NeedsYouScreen() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const queue = useNeedQueue();
  const failed = useAtomValue(outsideAsksAtom).flatMap(({ environmentId, sources }) =>
    sources.flatMap(({ id, label, error }) =>
      error ? [{ key: `${environmentId}:${id}`, label, error }] : [],
    ),
  );
  const errors = failed.map(({ key, label, error }) => (
    <Text key={key} selectable className="text-center text-sm text-foreground-muted">
      {label}: {error}
    </Text>
  ));
  return (
    <KeyboardAvoidingView
      automaticOffset
      behavior="height"
      className={Platform.OS === "android" ? "flex-1 bg-header" : "flex-1 bg-screen"}
    >
      <AppBar
        title={gt`Needs you`}
        onBack={() => navigation.goBack()}
        hideBottomBorder
        menus={
          queue.open.length > 0
            ? [
                {
                  title: gt`All questions`,
                  icon: "list.bullet",
                  items: queue.open.map((need) => ({
                    id: need.key,
                    title: menuTitle(needText(need, m)),
                    subtitle: speakerOf(need).name,
                    onPress: () => queue.pick(need.key),
                  })),
                },
              ]
            : []
        }
      />
      <ScreenContent surface="screen">
        {queue.ask ? (
          <CurrentNeed queue={queue} ask={queue.ask} errors={errors} />
        ) : queue.open.length > 0 ? (
          <Quiet title={<T>The rest waits</T>}>
            <Button label={gt`Go through them again`} onPress={queue.goAgain} />
          </Quiet>
        ) : (
          <Quiet title={<T>Nothing needs you</T>}>{errors}</Quiet>
        )}
      </ScreenContent>
    </KeyboardAvoidingView>
  );
}
