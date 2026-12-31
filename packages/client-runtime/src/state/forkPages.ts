/**
 * Fork: the user's own web apps, and the look each is asked to take on so that it seems part of
 * this one (FORK.md "Outside pages"). What a page reads, its address and the message, is a contract
 * with pages built elsewhere.
 */
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ForkPage, ForkPages } from "@t3tools/contracts/forkPages";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isDelegatedAppThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type LoneLinkPart, splitAtLoneLinks } from "@t3tools/shared/markdownLoneLinks";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { persistQuery } from "./queryPersistence.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** A machine's file changes only when the user edits it; this is how soon a client notices. */
const PAGES_REFRESH_MS = 60_000;

export interface OutsidePages {
  readonly pages: ReadonlyArray<ForkPage>;
  /** Why a machine's list is missing from `pages`. */
  readonly error: string | null;
  /** Whether a machine has yet to say which pages it has. */
  readonly loading: boolean;
}

/** Several machines may name the same page; the first one's word counts. */
function mergePages(lists: ReadonlyArray<ForkPages | null>): OutsidePages {
  const pages = new Map<string, ForkPage>();
  for (const list of lists) {
    for (const page of list?.pages ?? []) if (!pages.has(page.id)) pages.set(page.id, page);
  }
  return {
    pages: [...pages.values()],
    error: lists.find((list) => list?.error !== undefined)?.error ?? null,
    loading: lists.includes(null),
  };
}

/** Every read makes the pages anew, and each reply in a chat looks at them. */
const samePages = (left: OutsidePages, right: OutsidePages) =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * The pages of every machine this client knows. Each list is kept on the device, so the rows are
 * there from the start and stay while a machine is away.
 */
export function createForkPagesAtom<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>,
): Atom.Atom<OutsidePages> {
  const pagesOf = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:fork-pages",
    tag: WS_METHODS.forkListPages,
    refreshIntervalMs: PAGES_REFRESH_MS,
    persistence: persistQuery(ForkPages),
  });
  return Atom.make((get) => {
    const next = mergePages(
      get(environmentIdsAtom).map((environmentId) => {
        const read = get(pagesOf({ environmentId, input: {} }));
        // A machine that cannot answer, or that knows no pages yet, has none.
        return Option.getOrElse(AsyncResult.value(read), () =>
          AsyncResult.isFailure(read) ? { pages: [] } : null,
        );
      }),
    );
    const previous = Option.getOrNull(get.self<OutsidePages>());
    return previous !== null && samePages(previous, next) ? previous : next;
  }).pipe(Atom.withLabel("fork-pages"));
}

/**
 * The page a web address belongs to: its own address, or one under it. `at` is the place in that
 * page, unset for its start. Null for any other address, another path of the same site included.
 */
export function pageForLink(
  pages: ReadonlyArray<ForkPage>,
  href: string,
): { readonly pageId: string; readonly at?: string } | null {
  const link = URL.parse(href);
  if (link === null) return null;
  let found: { readonly pageId: string; readonly home: URL; readonly path: string } | null = null;
  for (const page of pages) {
    const home = new URL(page.url);
    const path = home.pathname.replace(/\/$/, "");
    if (home.origin !== link.origin || !`${link.pathname}/`.startsWith(`${path}/`)) continue;
    if (found === null || path.length > found.path.length) found = { pageId: page.id, home, path };
  }
  if (found === null) return null;
  const { home, pageId } = found;
  return link.href === home.href
    ? { pageId }
    : { pageId, at: `${link.pathname}${link.search}${link.hash}` };
}

/** The address of a page's folder of cards, with the slash at its end. */
export function cardsAddress({ cards, url }: ForkPage): string | null {
  return cards === undefined ? null : new URL(cards.replace(/\/?$/, "/"), url).href;
}

/** The address of a page's folder for sending through Discord, without a slash at its end. */
export function discordSendAddress({ discordSend, url }: ForkPage): string | null {
  return discordSend === undefined ? null : new URL(discordSend.replace(/\/$/, ""), url).href;
}

function isCardAddress(pages: ReadonlyArray<ForkPage>, href: string): boolean {
  const link = URL.parse(href);
  // The parsed address starts with its name and password, if it has any, and so matches no folder.
  return pages.some((page) => {
    const folder = cardsAddress(page);
    if (link === null || folder === null || !link.href.startsWith(folder)) return false;
    return link.pathname.length > new URL(folder).pathname.length;
  });
}

/** Whether it is worth parsing a text for cards. */
export const mayHaveCards = (pages: ReadonlyArray<ForkPage>, text: string): boolean =>
  pages.some((page) => page.cards !== undefined && text.includes(new URL(page.url).host));

/** Whether the user talks with this thread's agent itself: it is no helper's, a captain's crew included. */
export const showsCards = ({
  crew,
  delegatedFrom,
  lineage,
}: Pick<OrchestrationV2ThreadShell, "lineage" | "crew"> & {
  readonly delegatedFrom?: OrchestrationV2ThreadShell["delegatedFrom"] | null;
}): boolean =>
  !isDelegatedAppThread({ lineage, delegatedFrom: delegatedFrom ?? undefined }) &&
  lineage.workflowStep !== true &&
  crew == null;

/**
 * What an agent's final message is drawn as: its texts, and the cards that stand alone in a
 * paragraph of it. Null for one without a card.
 */
export const cardParts = (
  pages: ReadonlyArray<ForkPage>,
  text: string,
): ReadonlyArray<LoneLinkPart> | null =>
  mayHaveCards(pages, text) ? splitAtLoneLinks(text, (url) => isCardAddress(pages, url)) : null;

/**
 * The thread a page's link names: the web address of one on a machine this client knows, whichever
 * address that machine is reached at. Null for any other link.
 */
export function threadForPageLink(
  environmentIds: ReadonlyArray<EnvironmentId>,
  href: string,
): ScopedThreadRef | null {
  const origin = URL.parse(href)?.origin;
  const link = origin === undefined ? null : parseThreadLinkHref(href, [origin]);
  const environmentId = environmentIds.find((id) => id === link?.environmentId);
  return link === null || environmentId === undefined
    ? null
    : { environmentId, threadId: link.threadId };
}

function showsAlert(page: ForkPage, place: URL): boolean {
  if (page.alerts === undefined) return false;
  const show = new URL(page.alerts.show, page.url);
  return place.origin === show.origin && place.pathname === show.pathname;
}

/** The address of a place in a page, or of its alerts; its start where `at` leads elsewhere. */
export function pagePlace(page: ForkPage, at: string | undefined): string {
  const place = at === undefined ? null : URL.parse(at, page.url);
  return place !== null && (pageForLink([page], place.href) !== null || showsAlert(page, place))
    ? place.href
    : page.url;
}

export const PAGE_THEME_COLORS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "border",
  "input",
  "ring",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
] as const;

export type PageTheme = Readonly<
  Record<(typeof PAGE_THEME_COLORS)[number] | "radius" | "font-sans", string>
>;

/** The theme this app has now, with plain colours: no variables or mixes. */
export interface PageLook {
  readonly appearance: "light" | "dark";
  readonly theme: PageTheme;
}

/**
 * The address that asks a page for its content alone, drawn in this app's look. `sendsDiscord` tells
 * it that this app can send its direct messages through Discord.
 */
export function pageAddress(
  url: string,
  { appearance, theme }: PageLook,
  sendsDiscord = false,
): string {
  const [address = url, ...fragment] = url.split("#");
  const query = `shell=none&appearance=${appearance}&theme=${encodeURIComponent(JSON.stringify(theme))}${sendsDiscord ? "&sends=discord" : ""}`;
  return [`${address}${address.includes("?") ? "&" : "?"}${query}`, ...fragment].join("#");
}

/** Tells an open page of a new theme, so that it changes without a reload. */
export const pageThemeMessage = ({ appearance, theme }: PageLook) => ({
  type: "host-theme" as const,
  appearance,
  theme,
});

/**
 * The same message where the page has no parent window to hear it from, in a desktop or phone web
 * view: run in the page, it arrives as a `message` event of `window`, from `t3code://app`.
 */
export const pageThemeScript = (url: string, look: PageLook): string =>
  `if (location.origin === ${JSON.stringify(new URL(url).origin)}) window.dispatchEvent(new MessageEvent("message", ${JSON.stringify(
    { data: pageThemeMessage(look), origin: "t3code://app" },
  )})); true;`;

const MIN_CARD_HEIGHT = 40;
/** A page higher than this scrolls in its frame. */
const MAX_CARD_HEIGHT = 6_000;
/** About what a short letter with its buttons takes, for a page that has not said yet. */
const FIRST_CARD_HEIGHT = 320;

const cardHeights = new Map<string, number>();
/** What a card takes until it says so itself: its last height, so that nothing moves when it loads again. */
export const firstCardHeight = (url: string): number => cardHeights.get(url) ?? FIRST_CARD_HEIGHT;
export const rememberCardHeight = (url: string, height: number) => {
  cardHeights.set(url, height);
};

/** The height of a card's frame, and whether its page is higher than that. */
export interface CardHeight {
  readonly height: number;
  readonly scrolls: boolean;
}

/** The height a page tells its frame, in whole CSS pixels and within bounds; null for anything else. */
export function readPageHeight(message: unknown): CardHeight | null {
  if (typeof message !== "object" || message === null) return null;
  if (!("type" in message) || message.type !== "page-height" || !("height" in message)) return null;
  const { height } = message;
  if (typeof height !== "number" || !Number.isFinite(height) || height <= 0) return null;
  const whole = Math.max(MIN_CARD_HEIGHT, Math.ceil(height));
  return { height: Math.min(MAX_CARD_HEIGHT, whole), scrolls: whole > MAX_CARD_HEIGHT };
}

/** How long a page that has just appeared takes no press: it was meant for what stood there before. */
export const PAGE_SETTLE_MS = 500;
/** How long a loaded card in view may take to say its height before it counts as an error page. */
export const CARD_ANSWER_MS = 5_000;

/** The rows that a list keeps mounted, once for each card in them that holds its row. */
export const holdRow = (rows: ReadonlyArray<string>, rowId: string): ReadonlyArray<string> => [
  ...rows,
  rowId,
];
export const letRowGo = (rows: ReadonlyArray<string>, rowId: string): ReadonlyArray<string> => {
  const index = rows.indexOf(rowId);
  return rows.filter((_, at) => at !== index);
};

/** Not `scrollHeight`, which is never less than the frame's own height, so a card would never shrink. */
const DOCUMENT_HEIGHT = "document.documentElement.offsetHeight";

/**
 * For a desktop web view, whose page has no way to call the app: run in the page, it gives a promise
 * of the document's height once that is another than `last`.
 */
export const pageHeightScript = (url: string, last: number | null): string =>
  `location.origin === ${JSON.stringify(new URL(url).origin)} ? new Promise((tell) => {
  const seen = new ResizeObserver(() => {
    const height = ${DOCUMENT_HEIGHT};
    if (height === ${last}) return;
    seen.disconnect();
    tell({ type: "page-height", height });
  });
  seen.observe(document.documentElement);
}) : null;`;

/**
 * For a desktop web view: run in the page, it gives a promise of the thread that belongs to what the
 * page shows, once that is another than `last`. The page names it as `data-thread` of its root
 * element: the thread's web address, empty for none. A page without the attribute never answers.
 */
export const pageThreadScript = (url: string, last: string | null): string =>
  `location.origin === ${JSON.stringify(new URL(url).origin)} ? new Promise((tell) => {
  const root = document.documentElement;
  const look = () => {
    const href = root.dataset.thread;
    if (href === undefined || href === ${JSON.stringify(last)}) return;
    seen.disconnect();
    tell({ type: "page-thread", href });
  };
  const seen = new MutationObserver(look);
  seen.observe(root, { attributes: true, attributeFilter: ["data-thread"] });
  look();
}) : null;`;

/** The address in such an answer, empty for none; null for anything else. */
export function readPageThread(message: unknown): string | null {
  if (typeof message !== "object" || message === null) return null;
  if (!("type" in message) || message.type !== "page-thread" || !("href" in message)) return null;
  return typeof message.href === "string" ? message.href : null;
}

/** Where in a card's document the user types, in CSS pixels from its top. */
export interface PageField {
  readonly top: number;
  readonly bottom: number;
}

/** What the phone's script says of a card's text field; null for any other message. */
export function readPageField(message: unknown): PageField | null {
  if (typeof message !== "object" || message === null) return null;
  if (!("type" in message) || message.type !== "page-field") return null;
  if (!("top" in message) || !("bottom" in message)) return null;
  const { top, bottom } = message;
  return Number.isFinite(top) && Number.isFinite(bottom)
    ? { top: top as number, bottom: bottom as number }
    : null;
}

/**
 * For a phone's web view, which hears a page that calls it: tells the document's height, and the line
 * the user types in. A text area does not say where its caret is, so that is where it was tapped, and
 * further down by as much as it grew since.
 */
export const pageCardScript = (url: string): string =>
  `if (location.origin === ${JSON.stringify(new URL(url).origin)}) (() => {
  const tell = (message) => window.ReactNativeWebView.postMessage(JSON.stringify(message));
  let height;
  new ResizeObserver(() => {
    if (height === ${DOCUMENT_HEIGHT}) return;
    height = ${DOCUMENT_HEIGHT};
    tell({ type: "page-height", height });
  }).observe(document.documentElement);
  let tapped = -1, line = 0, tall = 0;
  const tellField = (event) => {
    const field = document.activeElement;
    if (!field || !(field.isContentEditable || field.matches("textarea, input"))) return;
    const box = field.getBoundingClientRect();
    if (event.type === "input") line += box.height - tall;
    else line = tapped >= box.top && tapped <= box.bottom ? tapped : box.top + 24;
    tall = box.height;
    const caret = field.isContentEditable && getSelection().rangeCount > 0
      ? getSelection().getRangeAt(0).getBoundingClientRect() : null;
    const at = caret && caret.height > 0 ? caret.bottom : Math.min(box.bottom, line + 12);
    tell({ type: "page-field", top: Math.max(box.top, at - 36), bottom: at });
  };
  addEventListener("pointerdown", (event) => { tapped = event.clientY; }, true);
  for (const type of ["focusin", "click", "input"]) addEventListener(type, tellField, true);
})(); true;`;

/** How long leaving waits for a page that does not answer. */
export const PAGE_LEAVE_MS = 300;

/**
 * Lets a page in a desktop or phone web view save what is typed before it goes: taking such a view
 * away ends the page without the `pagehide` that a browser gives it. A phone's page tells once it had it.
 */
export const pageLeaveScript = (url: string): string =>
  `if (location.origin === ${JSON.stringify(new URL(url).origin)}) dispatchEvent(new PageTransitionEvent("pagehide")); window.ReactNativeWebView?.postMessage('{"type":"page-left"}'); true;`;

/**
 * For a phone, where a hardware keyboard reaches a page that cannot be touched yet: from its first
 * moment the page takes no focus and no key but Tab, until `PAGE_SHOWN_SCRIPT` runs in it.
 */
export const PAGE_HIDDEN_SCRIPT = `(() => {
  const hold = (event) => {
    if (event.key === "Tab") return;
    event.stopImmediatePropagation();
    if (event.type === "keydown") event.preventDefault();
    else if (event.target instanceof Element) event.target.blur();
  };
  const types = ["keydown", "focus", "focusin"];
  for (const type of types) addEventListener(type, hold, true);
  addEventListener("t3code-page-shown", () => {
    for (const type of types) removeEventListener(type, hold, true);
  });
})(); true;`;
export const PAGE_SHOWN_SCRIPT = `dispatchEvent(new Event("t3code-page-shown")); true;`;
