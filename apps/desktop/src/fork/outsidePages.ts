/**
 * Fork: the user's own web apps, each in a webview of the main window (FORK.md "Outside pages").
 * They share one partition that is no Browser profile. The user is signed in there, so nothing an
 * agent can drive may ever hold one of these pages: the Browser's code refuses what
 * `isOutsidePage` knows.
 */
import { DesktopOutsidePages } from "@t3tools/contracts/forkPages";
import { matchesKeybindingShortcut } from "@t3tools/shared/keybindings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Electron from "electron";

import { parseWebExternalUrl } from "../electron/ElectronShell.ts";
import { SET_OUTSIDE_PAGES_CHANNEL } from "../ipc/channels.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";

/** Must equal PARTITION in apps/web/src/fork/pages/PageFrame.tsx. */
export const OUTSIDE_PAGES_PARTITION = "persist:fork-pages";

const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set([
  "clipboard-read",
  "clipboard-sanitized-write",
  "notifications",
]);

const webOrigin = (url: string | undefined): string | null =>
  Option.match(parseWebExternalUrl(url), {
    onNone: () => null,
    onSome: (address) => new URL(address).origin,
  });

let origins: ReadonlySet<string> = new Set();
let backShortcuts: DesktopOutsidePages["backShortcuts"] = [];
/** Set once the first page was attached. */
let pagesSession: Electron.Session | null = null;

export const setOutsidePages = DesktopIpc.makeIpcMethod({
  channel: SET_OUTSIDE_PAGES_CHANNEL,
  payload: DesktopOutsidePages,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.outsidePages.set")((pages) =>
    Effect.sync(() => {
      origins = new Set(pages.origins.map(webOrigin).filter((origin) => origin !== null));
      backShortcuts = pages.backShortcuts;
    }),
  ),
});

function openPagesSession(): Electron.Session {
  const session = Electron.session.fromPartition(OUTSIDE_PAGES_PARTITION);
  session.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(ALLOWED_PERMISSIONS.has(permission)),
  );
  session.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission));
  return session;
}

/** Whether a webview that asks for the pages' partition may have it. Settles its preferences too. */
export function allowOutsidePage(
  webPreferences: Electron.WebPreferences,
  src: string | undefined,
): boolean {
  const origin = webOrigin(src);
  if (origin === null) return false;
  // The list of origins may still be on its way from the renderer.
  origins = new Set([...origins, origin]);
  pagesSession ??= openPagesSession();
  // No script of this app runs in the page.
  delete webPreferences.preload;
  webPreferences.sandbox = true;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.contextIsolation = true;
  return true;
}

export const isOutsidePage = (contents: Electron.WebContents): boolean =>
  pagesSession !== null && contents.session === pagesSession;

/**
 * Whether a debugger command that an agent sends its own tab is about another target. Chromium lets
 * the debugger of any page list every target and attach to it, an outside page included.
 */
export const reachesPastTab = (
  method: string,
  params: Readonly<Record<string, unknown>> | undefined,
): boolean =>
  method.startsWith("Target.") &&
  method !== "Target.setAutoAttach" &&
  method !== "Target.detachFromTarget" &&
  !(method === "Target.getTargetInfo" && params?.["targetId"] === undefined);

/**
 * Keeps the page on the origins of the user's pages; any other link goes to the default browser.
 * Back, by key or mouse, goes back in the page first, and in the app once the page has no way back.
 */
export function prepareOutsidePage(
  contents: Electron.WebContents,
  platform: NodeJS.Platform,
  openExternal: (url: string) => void,
): void {
  const staysHere = (url: string) => {
    const origin = webOrigin(url);
    if (origin !== null && origins.has(origin)) return true;
    if (origin !== null) openExternal(url);
    return false;
  };
  contents.on("will-navigate", (event) => {
    if (!staysHere(event.url)) event.preventDefault();
  });
  contents.on("will-redirect", (event) => {
    if (event.isMainFrame && !staysHere(event.url)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (staysHere(url)) void contents.loadURL(url).catch(() => {});
    return { action: "deny" };
  });
  const history = contents.navigationHistory;
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const keys = {
      key: input.key,
      code: input.code,
      metaKey: input.meta,
      ctrlKey: input.control,
      shiftKey: input.shift,
      altKey: input.alt,
    };
    const matchPlatform = platform === "darwin" ? "MacIntel" : platform;
    if (!backShortcuts.some((back) => matchesKeybindingShortcut(keys, back, matchPlatform))) return;
    event.preventDefault();
    if (history.canGoBack()) history.goBack();
    else contents.hostWebContents?.navigationHistory.goBack();
  });
  contents.on("before-mouse-event", (event, mouse) => {
    // Electron's typings omit the thumb buttons. Left alone, one goes back in the app.
    const button: string | undefined = mouse.button;
    if (button !== "back" || !history.canGoBack()) return;
    event.preventDefault();
    if (mouse.type === "mouseUp") history.goBack();
  });
}
