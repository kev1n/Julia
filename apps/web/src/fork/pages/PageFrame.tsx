import {
  CARD_ANSWER_MS,
  type CardHeight,
  PAGE_LEAVE_MS,
  PAGE_SETTLE_MS,
  type PageLook,
  pageAddress,
  pageHeightScript,
  pageLeaveScript,
  pageThemeMessage,
  pageThemeScript,
  pageThreadScript,
  readPageHeight,
  readPageThread,
} from "@t3tools/client-runtime/state/fork-pages";
import { useBlocker } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { cn, isMacPlatform } from "../../lib/utils";
import { registerCommands } from "../../shortcuts/dispatcher";
import { onPageLookChange, readPageLook } from "./pageLook";

interface PageFrameProps {
  readonly url: string;
  readonly label: string;
  /** Whether the page's server hands out messages to send through Discord. */
  readonly sendsDiscord?: boolean;
  readonly onFailed: () => void;
  /** Once the page is drawn. */
  readonly onReady?: () => void;
  /** Makes it a card: hears each height of the page's document. */
  readonly onHeight?: (height: CardHeight) => void;
  /** Hears each thread that the page names for what it shows, empty for none. The desktop app's only. */
  readonly onThread?: (href: string) => void;
}

/** Hidden until the page is drawn: a browser paints an empty frame white. */
const frameClass = (ready: boolean) =>
  cn("absolute inset-0 size-full border-0", ready ? "opacity-100" : "opacity-0");

/** False until the page has been in view for a moment, so that nobody presses what they do not see. */
function useSettled(ready: boolean): boolean {
  const [settled, setSettled] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits out a press that was aimed at what the page now covers
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => setSettled(true), PAGE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [ready]);
  return settled;
}

/** The look goes into the address once. A new address would reload the page and lose what is typed. */
const useFirstAddress = (url: string, sendsDiscord = false) =>
  useState(() => pageAddress(url, readPageLook(), sendsDiscord))[0];

function useLookChanges(tell: (look: PageLook) => void) {
  const onChange = useEffectEvent(tell);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the page draws itself, so it is told of each new theme
  useEffect(() => onPageLookChange((look) => onChange(look)), []);
}

export function PageIframe({ url, label, onFailed, onReady, onHeight }: PageFrameProps) {
  const src = useFirstAddress(url);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [reachable, setReachable] = useState(false);
  const [measured, setMeasured] = useState(false);
  const tell = (look: PageLook) =>
    frameRef.current?.contentWindow?.postMessage(pageThemeMessage(look), new URL(url).origin);
  useLookChanges(tell);
  const hear = useEffectEvent((message: MessageEvent) => {
    const { contentWindow } = frameRef.current ?? {};
    if (!contentWindow || message.source !== contentWindow) return;
    const height = message.origin === new URL(url).origin ? readPageHeight(message.data) : null;
    if (height === null || !onHeight) return;
    setMeasured(true);
    onHeight(height);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page of another origin can only tell its height by a message to the window it is framed in
  useEffect(() => {
    const view = frameRef.current?.ownerDocument.defaultView;
    const listen = (message: MessageEvent) => hear(message);
    view?.addEventListener("message", listen);
    return () => view?.removeEventListener("message", listen);
  }, []);
  const isCard = onHeight !== undefined;
  // A browser does not tell an error page from the page itself; only the page says its height.
  const ready = isCard ? measured : loaded && reachable;
  const settled = useSettled(ready);
  const drawn = useEffectEvent(() => onReady?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the page is drawn once two requests outside React have ended
  useEffect(() => {
    if (ready) drawn();
  }, [ready]);
  // Never once the page is drawn: something may be typed in it.
  const failed = useEffectEvent(() => {
    if (!ready) onFailed();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an error page is known only by its silence, and a browser halts a page that is out of view or in a hidden tab
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !isCard || !loaded || ready) return;
    const { ownerDocument } = frame;
    let inView = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      clearTimeout(timer);
      if (inView && !ownerDocument.hidden) timer = setTimeout(() => failed(), CARD_ANSWER_MS);
    };
    const observer = new IntersectionObserver((entries) => {
      inView = entries.at(-1)?.isIntersecting === true;
      wait();
    });
    observer.observe(frame);
    ownerDocument.addEventListener("visibilitychange", wait);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      ownerDocument.removeEventListener("visibilitychange", wait);
    };
  }, [isCard, loaded, ready]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a frame of another origin reports an unreachable page as loaded, so the server is asked beside it
  useEffect(() => {
    const abort = new AbortController();
    fetch(url, { method: "HEAD", mode: "no-cors", signal: abort.signal }).then(
      () => setReachable(true),
      () => {
        if (!abort.signal.aborted) failed();
      },
    );
    return () => abort.abort();
  }, [url]);
  return (
    <iframe
      ref={frameRef}
      src={src}
      title={label}
      // oxlint-disable-next-line react/iframe-missing-sandbox -- the user's own page, on its own origin, needs both to keep its login
      sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
      allow="clipboard-read; clipboard-write"
      inert={!settled}
      className={frameClass(ready)}
      onLoad={() => {
        setLoaded(true);
        tell(readPageLook());
      }}
    />
  );
}

type PageView = HTMLElementTagNameMap["webview"] & {
  readonly canGoBack: () => boolean;
  readonly goBack: () => void;
};

/** Must equal OUTSIDE_PAGES_PARTITION in apps/desktop/src/fork/outsidePages.ts, or it is refused. */
const PARTITION = "persist:fork-pages";

/** The desktop app's own origin is no web site, so a page in an iframe there would lose its login. */
export function PageWebview(props: PageFrameProps) {
  const { url, label, onFailed, onReady, onHeight, onThread } = props;
  // Only a Mac lets the app type into another one (apps/desktop/src/fork/discordSend.ts).
  const src = useFirstAddress(url, props.sendsDiscord && isMacPlatform(navigator.platform));
  const viewRef = useRef<PageView | null>(null);
  const [ready, setReady] = useState(false);
  const settled = useSettled(ready);
  // Electron reports the end of a load twice in a row, before React renders the first.
  const finishedRef = useRef(false);
  const tell = (look: PageLook) => {
    if (finishedRef.current) void viewRef.current?.executeJavaScript(pageThemeScript(url, look));
  };
  useLookChanges(tell);
  useBlocker({
    shouldBlockFn: async () => {
      if (finishedRef.current)
        await Promise.race([
          viewRef.current?.executeJavaScript(pageLeaveScript(url)).catch(() => null),
          new Promise((resolve) => setTimeout(resolve, PAGE_LEAVE_MS)),
        ]);
      return false;
    },
    enableBeforeUnload: false,
  });
  const loadRef = useRef(0);
  const measure = async () => {
    const load = (loadRef.current += 1);
    let last: number | null = null;
    while (onHeight) {
      const message: unknown = await viewRef.current
        ?.executeJavaScript(pageHeightScript(url, last))
        .catch(() => null);
      const height = readPageHeight(message);
      if (height === null || load !== loadRef.current) return;
      last = (message as { readonly height: number }).height;
      onHeight(height);
    }
  };
  const followThread = async () => {
    const load = loadRef.current;
    let last: string | null = null;
    while (onThread) {
      const message: unknown = await viewRef.current
        ?.executeJavaScript(pageThreadScript(url, last))
        .catch(() => null);
      last = readPageThread(message);
      if (last === null || load !== loadRef.current) return;
      onThread(last);
    }
  };
  const finished = useEffectEvent(() => {
    finishedRef.current = true;
    setReady(true);
    tell(readPageLook());
    onReady?.();
    void measure();
    void followThread();
  });
  // Back in a chat leaves the chat, whatever a card in it went through.
  const goesBack = useEffectEvent(() => finishedRef.current && !onHeight);
  // A page over the whole window shows the server's own words for it.
  const answeredWithError = useEffectEvent(() => {
    if (onHeight) onFailed();
  });
  const stopped = useEffectEvent(() => {
    if (!finishedRef.current) onFailed();
  });
  const failed = useEffectEvent(onFailed);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a webview reports its loading only through DOM events of its own
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const onFail = (event: Event) => {
      const { errorCode, isMainFrame } = event as Event & {
        readonly errorCode: number;
        readonly isMainFrame: boolean;
      };
      // -3: another navigation took over.
      if (isMainFrame && errorCode !== -3) failed();
    };
    const onNavigate = (event: Event) => {
      const { httpResponseCode } = event as Event & { readonly httpResponseCode: number };
      if (httpResponseCode >= 400) answeredWithError();
    };
    const onFinish = () => finished();
    const onStop = () => stopped();
    const onGone = () => failed();
    // While the app has the keyboard; the desktop hears it while the page does (outsidePages.ts).
    const unregister = registerCommands(
      {
        "navigation.back": (event) => {
          if (!goesBack() || !view.canGoBack()) return false;
          event.preventDefault();
          event.stopPropagation();
          view.goBack();
          return true;
        },
      },
      { capture: true },
    );
    view.addEventListener("did-fail-load", onFail);
    view.addEventListener("did-navigate", onNavigate);
    view.addEventListener("did-finish-load", onFinish);
    view.addEventListener("did-stop-loading", onStop);
    view.addEventListener("render-process-gone", onGone);
    return () => {
      unregister();
      view.removeEventListener("did-fail-load", onFail);
      view.removeEventListener("did-navigate", onNavigate);
      view.removeEventListener("did-finish-load", onFinish);
      view.removeEventListener("did-stop-loading", onStop);
      view.removeEventListener("render-process-gone", onGone);
    };
  }, []);
  return (
    <webview
      ref={(node: HTMLElement | null) => {
        viewRef.current = node as PageView | null;
      }}
      // Electron asks the main process about a new window only with this set (outsidePages.ts).
      {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
      src={src}
      partition={PARTITION}
      aria-label={label}
      inert={!settled}
      className={frameClass(ready)}
    />
  );
}
