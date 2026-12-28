import { PAGE_THEME_COLORS } from "@t3tools/client-runtime/state/fork-pages";
import { createMemoryHistory } from "@tanstack/react-router";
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
import { PageWebview } from "./PageFrame";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import { isMacPlatform } from "~/lib/utils";
import { getRouter } from "~/router";
import { captainsScene } from "../../../test/captainsScene";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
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
    { id: "mail", label: "Mail", icon: "mail", url: url("mail") },
    { id: "payouts", label: "Payouts", icon: "no-such-icon", url: url("payouts") },
    { id: "reports", label: "Reports", url: url("reports?view=week#top") },
    // Nothing listens on port 1, and browsers refuse to ask it.
    { id: "away", label: "Away", url: "http://127.0.0.1:1/" },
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

it("opens a thread that the desktop caught a page's link to, and other links outside", async () => {
  await using app = await openApp("/needs-you");
  await expect.element(row("Mail")).toBeVisible();
  let follow: (href: string) => void = () => {};
  const openExternal = vi.fn(async () => true);
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => true,
    openExternal,
    onOutsidePageThreadLink: (listener: typeof follow) => {
      follow = listener;
      return () => {};
    },
  });
  await userEvent.click(row("Mail"));
  await vi.waitFor(() => expect(frame()).not.toBeNull());
  follow("https://pc.example.com/unknown/thread");
  expect(openExternal).toHaveBeenCalledWith("https://pc.example.com/unknown/thread");
  follow(`https://pc.example.com/${ENVIRONMENT_ID}/customers`);
  await vi.waitFor(() =>
    expect(app.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/customers`),
  );
  expect(openExternal).toHaveBeenCalledTimes(1);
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
  expect(view.getAttribute("partition")).toBe("persist:fork-pages");
  const executeJavaScript = vi.fn<(code: string) => Promise<unknown>>(async () => undefined);
  const history = { canGoBack: vi.fn(() => true), goBack: vi.fn() };
  Object.assign(view, { executeJavaScript, ...history });
  // Electron sends both in one go.
  view.dispatchEvent(new Event("did-finish-load"));
  view.dispatchEvent(new Event("did-stop-loading"));
  await vi.waitFor(() => expect(getComputedStyle(view).opacity).toBe("1"));
  expect(onFailed).not.toHaveBeenCalled();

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
