import { useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import { pagePlace } from "@t3tools/client-runtime/state/fork-pages";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { pagesAtom } from "./pagesState";
import { originOf, PageWebView, useLeavePage, usePageLook } from "./PageWebView";

/** Fork: one of the user's own web apps, over the whole screen (FORK.md "Outside pages"). */
export function OutsidePageScreen({
  route,
}: StaticScreenProps<{
  readonly pageId: string;
  /** A place in the page that a link led to. */
  readonly at?: string;
}>) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const look = usePageLook();
  const leavePage = useLeavePage();
  const { pages, error, loading } = useAtomValue(pagesAtom);
  const page = pages.find(({ id }) => id === route.params.pageId);
  const url = page && pagePlace(page, route.params.at);
  const [attempt, setAttempt] = useState(0);
  const [failedAttempt, setFailedAttempt] = useState<string | null>(null);
  const viewKey = page ? `${attempt} ${page.id} ${url}` : null;
  const problem = page
    ? failedAttempt === viewKey
      ? gt`${{ page: page.label }} could not be loaded.`
      : null
    : loading
      ? null
      : (error ?? gt`None of your machines has this page.`);
  return (
    <KeyboardAvoidingView
      // iOS moves the page clear of the keyboard itself.
      enabled={Platform.OS === "android"}
      behavior="padding"
      style={{
        flex: 1,
        backgroundColor: look.theme.background,
        paddingTop: insets.top,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <View style={{ flex: 1, paddingBottom: insets.bottom }}>
        {problem !== null ? (
          <View className="flex-1 items-center justify-center gap-5 px-8">
            <Text className="text-center text-base text-foreground">{problem}</Text>
            {page ? (
              <Button
                tone="secondary"
                label={gt`Try again`}
                onPress={() => setAttempt((count) => count + 1)}
              />
            ) : null}
          </View>
        ) : url ? (
          <PageWebView
            key={viewKey}
            url={url}
            look={look}
            origins={new Set(pages.map(({ url }) => originOf(url)))}
            onLeave={leavePage}
            onFailed={() => setFailedAttempt(viewKey)}
          />
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}
