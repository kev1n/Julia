/* oxlint-disable t3code/no-mock-soup-in-tests -- the web view, the keyboard and the screens are native; nothing of the card itself is replaced */
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

const phone = vi.hoisted(() => ({
  webView: null as null | {
    readonly scrollEnabled?: boolean;
    readonly injectedJavaScriptBeforeContentLoaded: string;
    readonly onLoad: () => void;
    readonly onShouldStartLoadWithRequest: (request: { readonly url: string }) => boolean;
    readonly onHttpError: () => void;
    readonly onMessage: (event: { readonly nativeEvent: object }) => void;
  },
  injected: vi.fn<(code: string) => void>(),
  beforeRemove: null as null | ((event: object) => void),
  dispatch: vi.fn(),
  openApp: vi.fn(),
  openInBrowser: vi.fn(),
}));

vi.mock("react-native", () => ({
  View: (props: {
    readonly children?: ReactNode;
    readonly pointerEvents?: string;
    readonly onLayout?: (event: object) => void;
  }) => (
    <div
      data-pointer-events={props.pointerEvents}
      ref={(node) => {
        if (node) props.onLayout?.({ nativeEvent: { layout: { width: 324.4 } } });
      }}
    >
      {props.children}
    </div>
  ),
}));
vi.mock("react-native-webview", async () => {
  const { useImperativeHandle } = await import("react");
  return {
    WebView: (props: NonNullable<typeof phone.webView> & { readonly ref: never }) => {
      phone.webView = props;
      useImperativeHandle(props.ref, () => ({ injectJavaScript: phone.injected }) as never);
      return null;
    },
  };
});
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardEvents: { addListener: () => ({ remove() {} }) },
}));
vi.mock("@react-navigation/native", () => {
  const navigation = {
    dispatch: phone.dispatch,
    addListener: (_type: string, listener: (event: object) => void) => {
      phone.beforeRemove = listener;
      return () => {};
    },
  };
  return { useNavigation: () => navigation };
});
vi.mock("./pagesState", async () => {
  const { Atom } = await import("effect/reactivity");
  return { pagesAtom: Atom.make({ pages: [], error: null, loading: false }) };
});
vi.mock("../../state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentIdentitiesAtom: Atom.make([]) };
});
vi.mock("../../state/entities", () => ({ useThreadShell: () => null }));
vi.mock("../../features/threads/HtmlRenderWebView", () => ({
  useHtmlRenderTheme: () => ({ appearance: "dark", variables: {} }),
}));
vi.mock("../../features/threads/useOpenLinkedThread", () => ({
  useOpenLinkedThread: () => vi.fn(),
}));
vi.mock("../../lib/backHandler", () => ({ useHardwareBack: () => {} }));
vi.mock("../../lib/webViewDecelerationRate", () => ({ webViewDecelerationRate: 1 }));
vi.mock("../../lib/openExternalUrl", () => ({
  tryOpenExternalUrl: phone.openApp,
  tryOpenWebLink: phone.openInBrowser,
}));

import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { keptCardRowsAtom, PageCard } from "./PageCard";

const URL_OF_CARD = "https://tools.example.com/mail/card/7";

function showCard() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  phone.dispatch.mockReset();
  phone.injected.mockReset();
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const onFailed = vi.fn();
  act(() =>
    root.render(
      <RegistryContext value={registry}>
        <PageCard url={URL_OF_CARD} rowId="row" reveal={() => {}} onFailed={onFailed} />
      </RegistryContext>,
    ),
  );
  return {
    onFailed,
    takesPresses: () => container.querySelector("[data-pointer-events=none]") === null,
    heldRows: () => registry.get(keptCardRowsAtom),
    tell: (message: object) =>
      act(() =>
        phone.webView!.onMessage({
          nativeEvent: { url: URL_OF_CARD, data: JSON.stringify(message) },
        }),
      ),
  };
}

it("takes no press, key or focus until the page has been in view for a moment", () => {
  const card = showCard();
  const button = document.createElement("button");
  const onKeyDown = vi.fn();
  button.addEventListener("keydown", onKeyDown);
  document.body.append(button);
  onTestFinished(() => button.remove());
  const use = () => {
    button.focus();
    const isFocused = document.activeElement === button;
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return [isFocused, onKeyDown.mock.calls.length];
  };
  // The scripts of the page, run in this one.
  phone.injected.mockImplementation((code) => void new Function(code)());
  new Function(phone.webView!.injectedJavaScriptBeforeContentLoaded)();
  expect(card.takesPresses()).toBe(false);
  act(() => phone.webView!.onLoad());
  expect(card.takesPresses()).toBe(false);
  expect(use()).toEqual([false, 0]);
  act(() => vi.advanceTimersByTime(500));
  expect(card.takesPresses()).toBe(true);
  expect(use()).toEqual([true, 1]);
});

it("gives way to the link when the server answers with an error", () => {
  const card = showCard();
  act(() => phone.webView!.onHttpError());
  expect(card.onFailed).toHaveBeenCalledTimes(1);
});

it("leaves scrolling to the chat up to the highest frame, and holds the row once typed in", () => {
  const card = showCard();
  card.tell({ type: "page-height", height: 6_000 });
  expect(phone.webView!.scrollEnabled).toBe(false);
  card.tell({ type: "page-height", height: 6_001 });
  expect(phone.webView!.scrollEnabled).toBe(true);
  expect(card.heldRows()).toEqual([]);
  card.tell({ type: "page-field", top: 10, bottom: 40 });
  expect(card.heldRows()).toEqual(["row"]);
});

it("leaves the screen only once a page in use could save what is typed", () => {
  const card = showCard();
  act(() => phone.webView!.onLoad());
  const action = { type: "GO_BACK" };
  const remove = () => {
    const preventDefault = vi.fn();
    act(() => phone.beforeRemove!({ defaultPrevented: false, preventDefault, data: { action } }));
    return preventDefault.mock.calls.length === 1;
  };
  expect(remove()).toBe(false);
  card.tell({ type: "page-field", top: 10, bottom: 40 });
  expect(remove()).toBe(true);
  expect(phone.injected.mock.lastCall![0]).toContain("pagehide");
  expect(phone.dispatch).not.toHaveBeenCalled();
  card.tell({ type: "page-left" });
  expect(phone.dispatch).toHaveBeenCalledExactlyOnceWith(action);

  // A page that does not answer holds nobody back.
  expect(remove()).toBe(true);
  act(() => vi.advanceTimersByTime(300));
  expect(phone.dispatch).toHaveBeenCalledTimes(2);
});

it("opens a link to Discord in its app, and hands any other scheme to the browser's rule", () => {
  showCard();
  const follow = (url: string) => phone.webView!.onShouldStartLoadWithRequest({ url });
  expect(follow("discord://-/channels/@me/42")).toBe(false);
  expect(follow("slack://open")).toBe(false);
  expect(phone.openApp).toHaveBeenCalledExactlyOnceWith("discord://-/channels/@me/42");
  expect(phone.openInBrowser).toHaveBeenCalledExactlyOnceWith("slack://open");
});
