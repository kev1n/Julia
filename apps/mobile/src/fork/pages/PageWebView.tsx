import {
  type CardHeight,
  PAGE_HIDDEN_SCRIPT,
  PAGE_LEAVE_MS,
  PAGE_SETTLE_MS,
  PAGE_SHOWN_SCRIPT,
  type PageField,
  type PageLook,
  pageAddress,
  pageCardScript,
  pageForLink,
  pageLeaveScript,
  type PageTheme,
  pageThemeScript,
  readPageField,
  readPageHeight,
  threadForPageLink,
} from "@t3tools/client-runtime/state/fork-pages";
import { isDiscordLink } from "@t3tools/contracts/forkPages";
import { useAtomValue } from "@effect/atom-react";
import { type EventArg, type NavigationAction, useNavigation } from "@react-navigation/native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { useHtmlRenderTheme } from "../../features/threads/HtmlRenderWebView";
import { useOpenLinkedThread } from "../../features/threads/useOpenLinkedThread";
import { useHardwareBack } from "../../lib/backHandler";
import { tryOpenExternalUrl, tryOpenWebLink } from "../../lib/openExternalUrl";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { environmentIdentitiesAtom } from "../../state/presentation";
import { pagesAtom } from "./pagesState";

/** Opens what a page or a card links to: a thread, another page, Discord's app, or else the browser. */
export function useLeavePage(): (url: string) => void {
  const { pages } = useAtomValue(pagesAtom);
  const machines = useAtomValue(environmentIdentitiesAtom);
  const openThread = useOpenLinkedThread();
  const navigation = useNavigation();
  return (url) => {
    const thread = threadForPageLink(
      machines.map(({ environmentId }) => environmentId),
      url,
    );
    const place = pageForLink(pages, url);
    if (thread) openThread(thread);
    else if (place) navigation.navigate("OutsidePage", place);
    else if (isDiscordLink(url)) void tryOpenExternalUrl(url);
    else void tryOpenWebLink(url);
  };
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const isPageLeft = (message: unknown) =>
  typeof message === "object" &&
  message !== null &&
  "type" in message &&
  message.type === "page-left";

export function usePageLook(): PageLook {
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

export const originOf = (url: string) => URL.parse(url)?.origin;

/** What a card in a chat adds to a page: it is as high as its document, and only itself. */
interface CardProps {
  /** Whether the page is higher than its frame may be, and so scrolls in it. */
  readonly scrolls: boolean;
  readonly onHeight: (height: CardHeight) => void;
  readonly onField: (field: PageField) => void;
}

const pathOf = (url: string) => `${URL.parse(url)?.pathname.replace(/\/$/, "")}/`;

/** Fork: a page of the user's own web apps, on a screen of its own or as a card in a chat. */
export function PageWebView(props: {
  readonly url: string;
  readonly look: PageLook;
  readonly origins: ReadonlySet<string | undefined>;
  /** Opens a link that leaves the pages, or the card. */
  readonly onLeave: (url: string) => void;
  readonly onFailed: () => void;
  readonly onReady?: () => void;
  readonly card?: CardProps;
}) {
  const { card, look, onFailed, url } = props;
  const webView = useRef<WebView<object>>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [settled, setSettled] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits out a press that was aimed at what the page now covers
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => {
      setSettled(true);
      webView.current?.injectJavaScript(PAGE_SHOWN_SCRIPT);
    }, PAGE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [loaded]);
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
  const navigation = useNavigation();
  /** A card nobody typed in has nothing to save. */
  const inUse = useRef(card === undefined);
  const leave = useRef<(() => void) | null>(null);
  const onRemove = useEffectEvent(
    (event: EventArg<"beforeRemove", true, { readonly action: NavigationAction }>) => {
      if (!loaded || !inUse.current || leave.current || event.defaultPrevented) return;
      event.preventDefault();
      const go = () => {
        if (leave.current !== go) return;
        clearTimeout(timer);
        navigation.dispatch(event.data.action);
        leave.current = null;
      };
      const timer = setTimeout(go, PAGE_LEAVE_MS);
      leave.current = go;
      webView.current?.injectJavaScript(pageLeaveScript(url));
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the screen goes only once the page could save what is typed
  useEffect(() => navigation.addListener("beforeRemove", (event) => onRemove(event)), [navigation]);
  useHardwareBack(canGoBack && !card, () => {
    webView.current?.goBack();
    return true;
  });
  return (
    // Nobody presses what they do not see.
    <View
      style={{ flex: 1 }}
      pointerEvents={settled ? "auto" : "none"}
      accessibilityElementsHidden={!settled}
      importantForAccessibility={settled ? "auto" : "no-hide-descendants"}
    >
      <WebView<object>
        ref={webView}
        source={{ uri }}
        // Hidden until the page is drawn: an empty web view is white.
        style={{ flex: 1, backgroundColor: "transparent", opacity: loaded ? 1 : 0 }}
        originWhitelist={["*"]}
        decelerationRate={webViewDecelerationRate}
        allowsInlineMediaPlayback
        setSupportMultipleWindows={false}
        injectedJavaScriptBeforeContentLoaded={PAGE_HIDDEN_SCRIPT}
        onNavigationStateChange={(state) => setCanGoBack(state.canGoBack)}
        onMessage={({ nativeEvent }: WebViewMessageEvent) => {
          if (originOf(nativeEvent.url) !== originOf(url)) return;
          const message = parsed(nativeEvent.data);
          if (isPageLeft(message)) leave.current?.();
          const height = readPageHeight(message);
          if (height !== null) card?.onHeight(height);
          const field = readPageField(message);
          if (field === null) return;
          inUse.current = true;
          card?.onField(field);
        }}
        {...(card
          ? {
              scrollEnabled: card.scrolls,
              nestedScrollEnabled: card.scrolls,
              overScrollMode: "never",
              showsVerticalScrollIndicator: false,
              injectedJavaScript: pageCardScript(url),
              // The link instead of an error page; a page of its own shows the server's words.
              onHttpError: onFailed,
            }
          : null)}
        onShouldStartLoadWithRequest={(request) => {
          // Until it is loaded a card may be led elsewhere, to sign in say; after that a link leads away.
          const leavesCard =
            card !== undefined && loaded && !pathOf(request.url).startsWith(pathOf(url));
          if (request.isTopFrame === false) return true;
          if (!leavesCard && props.origins.has(originOf(request.url))) return true;
          props.onLeave(request.url);
          return false;
        }}
        onLoad={() => {
          setLoaded(true);
          // The next document of a page that is shown already.
          if (settled) webView.current?.injectJavaScript(PAGE_SHOWN_SCRIPT);
          tellLook();
          props.onReady?.();
        }}
        onError={onFailed}
        onContentProcessDidTerminate={onFailed}
        onRenderProcessGone={onFailed}
      />
    </View>
  );
}
