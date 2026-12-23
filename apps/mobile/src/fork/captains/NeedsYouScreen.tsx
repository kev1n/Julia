import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { truncate } from "@t3tools/shared/String";
import { T, useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Platform, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { needsYouAtom, needText, outsideAsksAtom } from "./captainsState";
import { NeedChat, speakerOf } from "./NeedChat";
import { Replied, Said, useReplyColor } from "./Texts";
import { useAskDrafts } from "./useAskDrafts";
import { type Answered, useNeedQueue } from "./useNeedQueue";

/** Android draws a menu title with "…" on one line, and wraps any other over as many as it takes. */
const menuTitle = (text: string) => truncate(text, 60).replace(/\.{3}$/, "…");

function AnsweredText({ by, question, answer }: Answered) {
  const color = useReplyColor();
  return (
    <View className="gap-3.5">
      <View className="pr-4">
        <Said by={by} color={color}>
          <Text selectable className="text-base text-foreground">
            {question}
          </Text>
        </Said>
      </View>
      <Replied answer={answer} />
    </View>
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
 * question at a time, and the next once it is answered or put off (FORK.md "Captains"). `captain` is
 * the key of the one whose chat it was opened from.
 */
export function NeedsYouScreen({
  route,
}: StaticScreenProps<{ readonly captain?: string } | undefined>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const needs = useAtomValue(needsYouAtom);
  const queue = useNeedQueue(needs, route.params?.captain);
  const drafts = useAskDrafts(needs);
  const { current } = queue;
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
        {current ? (
          <NeedChat
            need={current}
            earlier={
              <>
                {errors}
                <View className="grow" />
                {queue.answered.map((answered) => (
                  <AnsweredText {...answered} key={answered.key} />
                ))}
              </>
            }
            drafts={drafts}
            onAnswered={(said) => queue.onAnswered(current, { by: speakerOf(current), ...said })}
            onSkip={() => queue.onSkip(current)}
          />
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
