import { useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import {
  type PageLook,
  pageAddress,
  pagePlace,
  type PageTheme,
  pageThemeScript,
  threadForPageLink,
} from "@t3tools/client-runtime/state/fork-pages";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useHtmlRenderTheme } from "../../features/threads/HtmlRenderWebView";
import { useOpenLinkedThread } from "../../features/threads/useOpenLinkedThread";
import { useHardwareBack } from "../../lib/backHandler";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { environmentIdentitiesAtom } from "../../state/presentation";
import { pagesAtom } from "./pagesState";

function usePageLook(): PageLook {
  const { appearance, variables } = useHtmlRenderTheme();
  const read = (name: string) => variables[`--${name}`] ?? "";
  const theme: PageTheme = {
    background: read("background"),
    foreground: read("foreground"),
    card: read("card"),
    "card-foreground": read("card-foreground"),
    popover: read("popover"),
    "popover-foreground": read("popover-foreground"),
    muted: read("muted"),
    "muted-foreground": read("muted-foreground"),
    // On the web `accent` is a surface; this theme calls that one accent-surface.
    accent: read("accent-surface"),
    "accent-foreground": read("accent-surface-foreground"),
    border: read("border"),
    input: read("input"),
    ring: read("ring"),
    primary: read("primary"),
    "primary-foreground": read("primary-foreground"),
    secondary: read("secondary"),
    "secondary-foreground": read("secondary-foreground"),
    radius: read("radius"),
    "font-sans": read("font-sans"),
  };
  return { appearance, theme };
}

const originOf = (url: string) => URL.parse(url)?.origin;

function PageWebView(props: {
  readonly url: string;
  readonly look: PageLook;
  readonly origins: ReadonlySet<string | undefined>;
  /** Opens a link that leaves the pages. */
  readonly onLeave: (url: string) => void;
  readonly onFailed: () => void;
}) {
  const { look, onFailed, url } = props;
  const webView = useRef<WebView<object>>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // The look goes into the address once. A new address would reload the page and lose what is typed.
  const [uri] = useState(() => pageAddress(url, look));
  const tellLook = useEffectEvent(() =>
    webView.current?.injectJavaScript(pageThemeScript(url, look)),
  );
  const lookKey = JSON.stringify(look);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the page draws itself, so it is told of each new theme
  useEffect(() => {
    if (loaded) tellLook();
  }, [
    loaded,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the theme is made anew in each render; its text says whether it changed
    lookKey,
  ]);
  useHardwareBack(canGoBack, () => {
    webView.current?.goBack();
    return true;
  });
  return (
    <WebView<object>
      ref={webView}
      source={{ uri }}
      // Hidden until the page is drawn: an empty web view is white.
      style={{ flex: 1, backgroundColor: "transparent", opacity: loaded ? 1 : 0 }}
      originWhitelist={["*"]}
      decelerationRate={webViewDecelerationRate}
      allowsInlineMediaPlayback
      setSupportMultipleWindows={false}
      onNavigationStateChange={(state) => setCanGoBack(state.canGoBack)}
      onShouldStartLoadWithRequest={(request) => {
        if (request.isTopFrame === false || props.origins.has(originOf(request.url))) return true;
        props.onLeave(request.url);
        return false;
      }}
      onLoad={() => {
        setLoaded(true);
        tellLook();
      }}
      onError={onFailed}
      onContentProcessDidTerminate={onFailed}
      onRenderProcessGone={onFailed}
    />
  );
}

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
  const { pages, error, loading } = useAtomValue(pagesAtom);
  const machines = useAtomValue(environmentIdentitiesAtom);
  const openThread = useOpenLinkedThread();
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
            onLeave={(link) => {
              const thread = threadForPageLink(
                machines.map(({ environmentId }) => environmentId),
                link,
              );
              if (thread) openThread(thread);
              else void tryOpenWebLink(link);
            }}
            onFailed={() => setFailedAttempt(viewKey)}
          />
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}
