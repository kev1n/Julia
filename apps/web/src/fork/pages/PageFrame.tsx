import {
  type PageLook,
  pageAddress,
  pageHeightScript,
  pageThemeMessage,
  pageThemeScript,
  readPageHeight,
} from "@t3tools/client-runtime/state/fork-pages";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { registerCommands } from "../../shortcuts/dispatcher";
import { onPageLookChange, readPageLook } from "./pageLook";

interface PageFrameProps {
  readonly url: string;
  readonly label: string;
  readonly onFailed: () => void;
  /** Once the page is drawn. */
  readonly onReady?: () => void;
  /** Hears each height of the page's document, for a frame that is as high as its page. */
  readonly onHeight?: (height: number) => void;
}

/** Hidden until the page is drawn: a browser paints an empty frame white. */
const frameClass = (ready: boolean) =>
  cn("absolute inset-0 size-full border-0", ready ? "opacity-100" : "opacity-0");

/** The look goes into the address once. A new address would reload the page and lose what is typed. */
const useFirstAddress = (url: string) => useState(() => pageAddress(url, readPageLook()))[0];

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
  const tell = (look: PageLook) =>
    frameRef.current?.contentWindow?.postMessage(pageThemeMessage(look), new URL(url).origin);
  useLookChanges(tell);
  const measured = useEffectEvent((message: MessageEvent) => {
    const { contentWindow } = frameRef.current ?? {};
    if (!contentWindow || message.source !== contentWindow) return;
    const height = message.origin === new URL(url).origin ? readPageHeight(message.data) : null;
    if (height !== null) onHeight?.(height);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page of another origin can only tell its height by a message to the window it is framed in
  useEffect(() => {
    const view = frameRef.current?.ownerDocument.defaultView;
    const listen = (message: MessageEvent) => measured(message);
    view?.addEventListener("message", listen);
    return () => view?.removeEventListener("message", listen);
  }, []);
  const ready = loaded && reachable;
  const drawn = useEffectEvent(() => onReady?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the page is drawn once two requests outside React have ended
  useEffect(() => {
    if (ready) drawn();
  }, [ready]);
  const failed = useEffectEvent(onFailed);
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
export function PageWebview({ url, label, onFailed, onReady, onHeight }: PageFrameProps) {
  const src = useFirstAddress(url);
  const viewRef = useRef<PageView | null>(null);
  const [ready, setReady] = useState(false);
  // Electron reports the end of a load twice in a row, before React renders the first.
  const finishedRef = useRef(false);
  const tell = (look: PageLook) => {
    if (finishedRef.current) void viewRef.current?.executeJavaScript(pageThemeScript(url, look));
  };
  useLookChanges(tell);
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
  const finished = useEffectEvent(() => {
    finishedRef.current = true;
    setReady(true);
    tell(readPageLook());
    onReady?.();
    void measure();
  });
  // Back in a chat leaves the chat, whatever a card in it went through.
  const goesBack = useEffectEvent(() => finishedRef.current && !onHeight);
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
    view.addEventListener("did-finish-load", onFinish);
    view.addEventListener("did-stop-loading", onStop);
    view.addEventListener("render-process-gone", onGone);
    return () => {
      unregister();
      view.removeEventListener("did-fail-load", onFail);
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
      className={frameClass(ready)}
    />
  );
}
