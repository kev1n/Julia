/**
 * Fork: the user's own web apps, each in a webview of the main window (FORK.md "Outside pages").
 * They share one partition that is no Browser profile. The user is signed in there, so nothing an
 * agent can drive may ever hold one of these pages: the Browser's code refuses what
 * `isOutsidePage` knows.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Electron from "electron";

import { parseWebExternalUrl } from "../electron/ElectronShell.ts";
import { SET_OUTSIDE_PAGE_ORIGINS_CHANNEL } from "../ipc/channels.ts";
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
/** Set once the first page was attached. */
let pagesSession: Electron.Session | null = null;

export const setOutsidePageOrigins = DesktopIpc.makeIpcMethod({
  channel: SET_OUTSIDE_PAGE_ORIGINS_CHANNEL,
  payload: Schema.Array(Schema.String),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.outsidePages.setOrigins")((list) =>
    Effect.sync(() => {
      origins = new Set(list.map(webOrigin).filter((origin) => origin !== null));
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

/** Keeps the page on the origins of the user's pages. Any other link goes to the default browser. */
export function keepOnPages(
  contents: Electron.WebContents,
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
}
