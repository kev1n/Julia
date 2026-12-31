import { RegistryContext } from "@effect/atom-react";
import { PAGE_THEME_COLORS } from "@t3tools/client-runtime/state/fork-pages";
import { createMemoryHistory, RouterContextProvider } from "@tanstack/react-router";
import { EventId, MessageId, RunId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { type ForkPages } from "@t3tools/contracts/forkPages";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Loaded lazily by its route; its first transform would count against the test's timeout.
import "./OutsidePage";
import { DesktopPageLinks } from "./DesktopPageLinks";
import { keptCardRowsAtom } from "./PageCard";
import { PageWebview } from "./PageFrame";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import { isMacPlatform } from "~/lib/utils";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { captainsScene } from "../../../test/captainsScene";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  pushThreadEvent,
  updateFakeThread,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render, stubGlobal } from "../../../test/render";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer of a whole-app render, as in ChatView.browser.test.tsx
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

// The test page's own origin is one the test can look into.
const url = (path: string) => `${window.location.origin}/${path}`;
const PAGES: ForkPages = {
  pages: [
    { id: "mail", label: "Mail", icon: "mail", url: url("mail"), cards: "/mail/card/" },
    { id: "payouts", label: "Payouts", icon: "no-such-icon", url: url("payouts") },
    { id: "reports", label: "Reports", url: url("reports?view=week#top") },
    // Nothing listens on port 1, and browsers refuse to ask it.
    { id: "away", label: "Away", url: "http://127.0.0.1:1/", cards: "/card/" },
  ],
};

async function openApp(path: string, threads = captainsScene()) {
  await page.viewport(1440, 900);
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment(threads));
  stack.use(answerRpc(WS_METHODS.forkListOutsideAsks, () => Effect.succeed({ sources: [] })));
  stack.use(answerRpc(WS_METHODS.forkListPages, () => Effect.succeed(PAGES)));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  const resources = stack.move();
  return { router, [Symbol.asyncDispose]: () => resources.disposeAsync() };
}

const row = (name: string | RegExp) =>
  page.getByTestId("sidebar-captains").getByRole("button", { name });
const frame = () => document.querySelector<HTMLIFrameElement>("main iframe")!;

/** The desktop's word of a link it caught in a page. */
async function openLinks(router: Awaited<ReturnType<typeof openApp>>["router"]) {
  await using stack = new AsyncDisposableStack();
  let listener: (href: string) => void = () => {};
  const openExternal = vi.fn(async () => true);
  stack.use(
    stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getWindowZoomFactor: () => 1,
      openExternal,
      onOutsidePageThreadLink: (next: typeof listener) => {
        listener = next;
        return () => {};
      },
    }),
  );
  // The app has mounted its own before there was a bridge.
  stack.use(
    await render(
      <RegistryContext value={appAtomRegistry}>
        <RouterContextProvider router={router}>
          <DesktopPageLinks />
        </RouterContextProvider>
      </RegistryContext>,
      { router: false },
    ),
  );
  const resources = stack.move();
  return {
    follow: (href: string) => listener(href),
    openExternal,
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}

it("gives each page a row under Needs you, in the order of the file", async () => {
  await using app = await openApp("/needs-you");
  await expect.element(row("Payouts")).toBeVisible();
  const rows = [
    ...page.getByTestId("sidebar-captains").element().querySelectorAll("[data-sidebar-row]"),
  ].map((element) => element.getAttribute("data-sidebar-row"));
  expect(rows.slice(0, 5)).toEqual([
    "needs-you",
    "page:mail",
    "page:payouts",
    "page:reports",
    "page:away",
  ]);

  await userEvent.click(row("Mail"));
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe("/pages/mail"));
  await expect.element(row("Mail")).toHaveAttribute("data-active", "true");
  await expect.element(row("Payouts")).not.toHaveAttribute("data-active", "true");

  // Wherever the page went, its own row leads back to its start.
  const wandered = frame();
  await userEvent.click(row("Mail"));
  await vi.waitFor(() => expect(frame()).not.toBe(wandered));
  expect(new URL(frame().src).pathname).toBe("/mail");
});

it("folds the pages under Needs you, all but the open one, and stays that way", async () => {
  {
    await using _app = await openApp("/pages/mail");
    await userEvent.click(row("Hide pages"));
    await expect.element(row("Payouts")).not.toBeInTheDocument();
    await expect.element(row("Mail")).toBeVisible();
    await expect.element(row(/^Needs you/)).toBeVisible();
  }
  await using _app = await openApp("/needs-you");
  await expect.element(row("Show pages")).toBeVisible();
  await expect.element(row("Mail")).not.toBeInTheDocument();
  await userEvent.click(row("Show pages"));
  await expect.element(row("Payouts")).toBeVisible();
});

it("hands the page the theme in its address and a later one without a reload", async () => {
  setAppearanceMode("light");
  await using _app = await openApp("/pages/reports");
  await vi.waitFor(() => expect(frame()).not.toBeNull());
  const { src } = frame();
  const address = new URL(src);
  expect(address.hash).toBe("#top");
  expect(address.searchParams.get("view")).toBe("week");
  expect(address.searchParams.get("shell")).toBe("none");
  expect(address.searchParams.get("appearance")).toBe("light");
  const theme: Record<string, string> = JSON.parse(address.searchParams.get("theme")!);
  expect(Object.keys(theme)).toEqual([...PAGE_THEME_COLORS, "radius", "font-sans"]);
  for (const name of PAGE_THEME_COLORS) expect(theme[name]).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/);

  await vi.waitFor(() => expect(getComputedStyle(frame()).opacity).toBe("1"));
  const heard: unknown[] = [];
  frame().contentWindow!.addEventListener("message", ({ data }) => heard.push(data));
  setAppearanceMode("dark");
  await vi.waitFor(() =>
    expect(heard).toContainEqual({
      type: "host-theme",
      appearance: "dark",
      theme: expect.objectContaining({ background: expect.not.stringMatching(theme.background!) }),
    }),
  );
  expect(frame().src).toBe(src);
});

it("opens a chat's link to a page in the app, at its place, and leaves other links alone", async () => {
  const text = `[The reply](${url("mail?thread=7")}) and [the rest](${url("elsewhere")})`;
  const threads = captainsScene().map((thread) => ({
    ...thread,
    items: thread.items?.map((item) =>
      item.type === "assistant_message" ? { ...item, text } : item,
    ),
  }));
  await using app = await openApp(`/${ENVIRONMENT_ID}/customers`, threads);
  await expect.element(row("Mail")).toBeVisible();
  using opened = vi.spyOn(window, "open").mockReturnValue(null);
  await userEvent.click(page.getByRole("link", { name: "the rest" }));
  await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
  await userEvent.click(page.getByRole("link", { name: "The reply" }), { modifiers: ["Shift"] });
  await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(2));
  expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/customers`);

  await userEvent.click(page.getByRole("link", { name: "The reply" }));
  await vi.waitFor(() => expect(frame()).not.toBeNull());
  expect(opened).toHaveBeenCalledTimes(2);
  expect(app.router.state.location.pathname).toBe("/pages/mail");
  expect(new URL(frame().src).searchParams.get("thread")).toBe("7");

  await userEvent.click(row("Mail"));
  await vi.waitFor(() => expect(new URL(frame().src).searchParams.has("thread")).toBe(false));
  app.router.history.back();
  await expect.element(page.getByRole("link", { name: "The reply" })).toBeVisible();
});

it("opens what the desktop caught in a page: a thread, another page, and other links outside", async () => {
  await using app = await openApp("/needs-you");
  await expect.element(row("Mail")).toBeVisible();
  await using links = await openLinks(app.router);
  const { follow, openExternal } = links;
  follow("https://pc.example.com/unknown/thread");
  expect(openExternal).toHaveBeenCalledWith("https://pc.example.com/unknown/thread");
  follow(`https://pc.example.com/${ENVIRONMENT_ID}/customers`);
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/customers`),
  );
  follow(url("mail?thread=7"));
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe("/pages/mail"));
  expect(openExternal).toHaveBeenCalledTimes(1);
});

it("opens a page's link to a thread as a chat beside the page, which stays as it is", async () => {
  await using app = await openApp("/pages/mail");
  await vi.waitFor(() => expect(getComputedStyle(frame()).opacity).toBe("1"));
  const mail = frame();
  await using links = await openLinks(app.router);
  links.follow(`https://pc.example.com/${ENVIRONMENT_ID}/customers`);
  const chat = page.getByRole("heading", { name: "Customers", exact: true });
  await expect.element(chat).toBeVisible();
  const pane = document.querySelector("[data-side-chat-pane]")!;
  await vi.waitFor(() => expect(pane.querySelector("[contenteditable=true]")).not.toBeNull());
  expect(app.router.state.location.pathname).toBe("/pages/mail");
  expect(frame()).toBe(mail);
  expect(mail.getBoundingClientRect().right).toBeLessThanOrEqual(pane.getBoundingClientRect().left);

  await userEvent.click(page.getByRole("button", { name: "Close", exact: true }));
  await expect.element(chat).not.toBeInTheDocument();
  expect(frame()).toBe(mail);

  // A page that was left starts anew, without the chat.
  links.follow(`https://pc.example.com/${ENVIRONMENT_ID}/customers`);
  await expect.element(chat).toBeVisible();
  await userEvent.click(row("Payouts"));
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe("/pages/payouts"));
  await userEvent.click(row("Mail"));
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe("/pages/mail"));
  await expect.element(chat).not.toBeInTheDocument();

  links.follow(`https://pc.example.com/${ENVIRONMENT_ID}/customers`);
  await userEvent.click(page.getByRole("button", { name: "Open in main view" }));
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/customers`),
  );
});

it("hears from a desktop page which thread belongs to what it shows", async () => {
  const heard: string[] = [];
  await using screen = await render(
    <PageWebview
      url={url("mail")}
      label="Mail"
      onFailed={() => {}}
      onThread={(href) => heard.push(href)}
    />,
  );
  const view = screen.container.querySelector("webview")!;
  // This document stands in for the page's own.
  const root = document.documentElement;
  using _attribute = { [Symbol.dispose]: () => delete root.dataset.thread };
  root.dataset.thread = "";
  Object.assign(view, {
    executeJavaScript: async (code: string): Promise<unknown> => window.eval(code),
  });
  view.dispatchEvent(new Event("did-finish-load"));
  await vi.waitFor(() => expect(heard).toEqual([""]));
  root.dataset.thread = "https://pc.example.com/pc-1/a";
  await vi.waitFor(() => expect(heard).toHaveLength(2));
  root.dataset.thread = "https://pc.example.com/pc-1/a";
  root.dataset.thread = "https://pc.example.com/pc-1/b";
  await vi.waitFor(() =>
    expect(heard.slice(1)).toEqual([
      "https://pc.example.com/pc-1/a",
      "https://pc.example.com/pc-1/b",
    ]),
  );
});

it("says so when a page cannot be loaded, and tries again", async () => {
  await using _app = await openApp("/pages/away");
  await expect.element(page.getByText("Away could not be loaded.")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Try again" }));
  await expect.element(page.getByText("Away could not be loaded.")).toBeVisible();
});

it("shows a desktop page once it has loaded, and tells it the theme", async () => {
  const onFailed = vi.fn();
  await using screen = await render(
    <PageWebview url="https://tools.example.com/mail" label="Mail" onFailed={onFailed} />,
  );
  const view = screen.container.querySelector("webview")!;
  expect(view.inert).toBe(true);
  expect(new URL(view.getAttribute("src")!).searchParams.has("sends")).toBe(false);
  expect(view.getAttribute("partition")).toBe("persist:fork-pages");
  const executeJavaScript = vi.fn<(code: string) => Promise<unknown>>(async () => undefined);
  const history = { canGoBack: vi.fn(() => true), goBack: vi.fn() };
  Object.assign(view, { executeJavaScript, ...history });
  // Electron sends both in one go.
  view.dispatchEvent(new Event("did-finish-load"));
  view.dispatchEvent(new Event("did-stop-loading"));
  await vi.waitFor(() => expect(getComputedStyle(view).opacity).toBe("1"));
  expect(onFailed).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(view.inert).toBe(false));

  const back = isMacPlatform(navigator.platform) ? "{Meta>}[[{/Meta}" : "{Control>}[[{/Control}";
  await userEvent.keyboard(back);
  expect(history.goBack).toHaveBeenCalledTimes(1);

  // The code runs only in a page of the right origin, which this one is not.
  const code = executeJavaScript.mock.calls[0]![0];
  const heard: MessageEvent[] = [];
  const listen = (event: MessageEvent) => heard.push(event);
  window.addEventListener("message", listen);
  new Function(code)();
  new Function(code.replace("https://tools.example.com", window.location.origin))();
  window.removeEventListener("message", listen);
  expect(heard.map(({ origin, data }) => [origin, data.type])).toEqual([
    ["t3code://app", "host-theme"],
  ]);
});

const reply = (text: string) =>
  captainsScene().map((thread) => ({
    ...thread,
    items: thread.items?.map((item) =>
      item.type === "assistant_message" ? { ...item, text } : item,
    ),
  }));
const cards = () => [...document.querySelectorAll<HTMLElement>("[data-page-card]")];
const cardFrame = () => cards()[0]!.querySelector("iframe")!;
const heightOf = (element: Element) => Math.round(element.getBoundingClientRect().height);

/** What the page behind a card would do: it draws a field and tells its height, from its own window. */
async function drawStandIn(height: number) {
  await vi.waitFor(() => expect(cardFrame().contentDocument!.readyState).toBe("complete"));
  const inside = cardFrame().contentWindow! as Window & typeof globalThis;
  inside.document.body.innerHTML = "<textarea></textarea>";
  const tell = (next: number) =>
    inside.eval(`parent.postMessage({ type: "page-height", height: ${next} }, "*")`);
  tell(height);
  await vi.waitFor(() => expect(heightOf(cards()[0]!)).toBe(height));
  return { inside, tell, field: inside.document.querySelector("textarea")! };
}

/** Where a press in the middle of a card lands: in its page, or on the card around it. */
const pressed = () => {
  const { left, top, width, height } = cards()[0]!.getBoundingClientRect();
  return document.elementFromPoint(left + width / 2, top + height / 2)?.tagName;
};

/** A new message of the user in the Customers chat, as the server streams one. */
function say(text: string) {
  const { id, items } = captainsScene().find((thread) => thread.id === "customers")!;
  const asked = items.find((item) => item.type === "user_message")!;
  pushThreadEvent({
    id: EventId.make(`event-${text}`),
    type: "turn-item.updated",
    threadId: id,
    occurredAt: asked.updatedAt,
    payload: {
      ...asked,
      id: TurnItemId.make(text),
      messageId: MessageId.make(text),
      runId: RunId.make("customers-run-2"),
      ordinal: items.length,
      text,
    } as never,
  } as never);
}

it("draws a captain's card as the page, as high as it says, and keeps what is typed in it", async () => {
  setAppearanceMode("light");
  const card = url("mail/card/7");
  await using _app = await openApp(
    `/${ENVIRONMENT_ID}/customers`,
    reply(`The reply for Ada:\n\n${card}\n\nShall it go?`),
  );
  await expect.element(page.getByText("Shall it go?")).toBeVisible();
  await vi.waitFor(() => expect(cards()).toHaveLength(1));
  expect(new URL(cardFrame().src).pathname).toBe("/mail/card/7");
  await expect.element(page.getByRole("link", { name: card })).not.toBeInTheDocument();
  // Nobody presses a button that is not drawn yet, nor one that has just come up under the pointer.
  expect(pressed()).not.toBe("IFRAME");

  const { inside, tell, field } = await drawStandIn(500);
  expect(getComputedStyle(cardFrame()).opacity).toBe("1");
  expect(pressed()).not.toBe("IFRAME");
  await vi.waitFor(() => expect(pressed()).toBe("IFRAME"));
  field.value = "Dear Ada";

  // Only the page's own window, on the page's own origin, sets the height.
  const { origin } = window.location;
  const data = { type: "page-height", height: 900 };
  for (const forged of [
    { source: window, origin, data },
    { source: inside, origin: "https://evil.example.com", data },
    { source: inside, origin, data: { ...data, height: -1 } },
  ])
    window.dispatchEvent(new MessageEvent("message", forged));
  tell(640);
  await vi.waitFor(() => expect(heightOf(cards()[0]!)).toBe(640));

  const frameBefore = cardFrame();
  setAppearanceMode("dark");
  updateFakeThread("customers", (thread) => ({ title: `${thread.title} again` }));
  say("and the other one?");
  await expect.element(page.getByText("and the other one?")).toBeVisible();
  expect(cardFrame()).toBe(frameBefore);
  expect(cardFrame().contentDocument!.querySelector("textarea")!.value).toBe("Dear Ada");
});

it("holds a row for the card in use alone, also when another card in it turns out an error page", async () => {
  const link = url("mail/card/8");
  await using _app = await openApp(
    `/${ENVIRONMENT_ID}/customers`,
    reply(`${url("mail/card/7")}\n\n${link}`),
  );
  await vi.waitFor(() => expect(cards()).toHaveLength(2));
  const { field } = await drawStandIn(100);
  await userEvent.hover(cards()[1]!);
  await vi.waitFor(() => expect(cardFrame().inert).toBe(false));
  await userEvent.hover(cards()[0]!);
  expect(appAtomRegistry.get(keptCardRowsAtom)).toEqual([]);
  field.focus();
  await vi.waitFor(() => expect(appAtomRegistry.get(keptCardRowsAtom)).toHaveLength(1));

  // The second page answers, but never says its height.
  await vi.waitFor(() => expect(cards()).toHaveLength(1), { timeout: 10_000 });
  await expect.element(page.getByRole("link", { name: link })).toBeVisible();
  expect(appAtomRegistry.get(keptCardRowsAtom)).toHaveLength(1);
});

it("draws a card in an ordinary thread too, without a bubble around its texts", async () => {
  const card = url("mail/card/7");
  // Out of the crew it is a thread of the user's own.
  const threads = reply(`The reply:\n\n${card}`).map((thread) =>
    thread.id === "form-audit" ? { ...thread, shell: { ...thread.shell, crew: null } } : thread,
  );
  await using _app = await openApp(`/${ENVIRONMENT_ID}/form-audit`, threads);
  await expect.element(page.getByText("The reply:")).toBeVisible();
  await vi.waitFor(() => expect(cards()).toHaveLength(1));
  await drawStandIn(500);
});

it("leaves the link where a card's page cannot be loaded, and in every other text", async () => {
  const away = "http://127.0.0.1:1/card/7";
  {
    await using _app = await openApp(`/${ENVIRONMENT_ID}/customers`, reply(away));
    await expect.element(page.getByRole("link", { name: away })).toBeVisible();
    expect(cards()).toHaveLength(0);
  }
  // A captain's crew talks to its captain.
  const card = url("mail/card/7");
  await using _app = await openApp(`/${ENVIRONMENT_ID}/form-audit`, reply(card));
  await expect.element(page.getByRole("link", { name: card })).toBeVisible();
  expect(cards()).toHaveLength(0);
});

it("shows the link for a desktop card whose server answers with an error, not for a page", async () => {
  const onFailed = vi.fn();
  const props = { url: "https://tools.example.com/mail/card/7", label: "Mail", onFailed };
  const answer = (screen: { readonly container: HTMLElement }) =>
    screen.container
      .querySelector("webview")!
      .dispatchEvent(Object.assign(new Event("did-navigate"), { httpResponseCode: 500 }));
  await using full = await render(<PageWebview {...props} />);
  answer(full);
  expect(onFailed).not.toHaveBeenCalled();
  await using card = await render(<PageWebview {...props} onHeight={() => {}} />);
  answer(card);
  expect(onFailed).toHaveBeenCalledTimes(1);
});

it("leaves a desktop page only once it could save what is typed", async () => {
  await using screen = await render(
    <PageWebview url={url("mail")} label="Mail" onFailed={() => {}} />,
  );
  const view = screen.container.querySelector("webview")!;
  const saved = Promise.withResolvers<unknown>();
  const executeJavaScript = vi.fn((code: string) =>
    code.includes("pagehide") ? saved.promise : Promise.resolve(null),
  );
  Object.assign(view, { executeJavaScript });
  view.dispatchEvent(new Event("did-finish-load"));
  const router = screen.router!;
  const left = router.navigate({ to: "/", hash: "elsewhere" });
  await vi.waitFor(() => expect(executeJavaScript.mock.calls.at(-1)![0]).toContain("pagehide"));
  expect(router.history.location.hash).toBe("");
  saved.resolve(null);
  await left;
  expect(router.history.location.hash).toBe("#elsewhere");
});
