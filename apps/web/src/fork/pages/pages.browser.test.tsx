import { PAGE_THEME_COLORS } from "@t3tools/client-runtime/state/fork-pages";
import { createMemoryHistory } from "@tanstack/react-router";
import { type ForkPages, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// Loaded lazily by its route; its first transform would count against the test's timeout.
import "./OutsidePage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import { captainsScene } from "../../../test/captainsScene";
import { answerRpc, installFakeEnvironment, type FakeDriver } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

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
    { id: "mail", label: "Mail", icon: "mail", url: url("mail"), pinned: true },
    { id: "payouts", label: "Payouts", icon: "no-such-icon", url: url("payouts"), pinned: true },
    { id: "reports", label: "Reports", url: url("reports?view=week#top") },
    // Nothing listens on port 1, and browsers refuse to ask it.
    { id: "away", label: "Away", url: "http://127.0.0.1:1/" },
  ],
};

async function openApp(path: string) {
  await page.viewport(1440, 900);
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment(captainsScene()));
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

const row = (name: string) => page.getByTestId("sidebar-captains").getByRole("button", { name });
const frame = () => document.querySelector<HTMLIFrameElement>("main iframe")!;

it("gives pinned pages a row under Needs you and lists the others under More", async () => {
  await using app = await openApp("/needs-you");
  await expect.element(row("Payouts")).toBeVisible();
  const rows = [
    ...page.getByTestId("sidebar-captains").element().querySelectorAll("[data-sidebar-row]"),
  ].map((element) => element.getAttribute("data-sidebar-row"));
  expect(rows.slice(0, 4)).toEqual(["needs-you", "page:mail", "page:payouts", "more-pages"]);

  await userEvent.click(row("Mail"));
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe("/pages/mail"));
  await expect.element(row("Mail")).toHaveAttribute("data-active", "true");

  await userEvent.click(row("More"));
  await userEvent.click(page.getByRole("menuitem", { name: "Reports" }));
  await vi.waitFor(() => expect(app.router.state.location.pathname).toBe("/pages/reports"));
  await expect.element(row("More")).toHaveAttribute("data-active", "true");
  await expect.element(row("Mail")).not.toHaveAttribute("data-active", "true");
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

it("says so when a page cannot be loaded, and tries again", async () => {
  await using _app = await openApp("/pages/away");
  await expect.element(page.getByText("Away could not be loaded.")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Try again" }));
  await expect.element(page.getByText("Away could not be loaded.")).toBeVisible();
});
