/**
 * Fork: the user's own web apps, and the look each is asked to take on so that it seems part of
 * this one (FORK.md "Outside pages"). What a page reads, its address and the message, is a contract
 * with pages built elsewhere.
 */
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ForkPage, ForkPages } from "@t3tools/contracts/forkPages";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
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

const samePages = (left: OutsidePages, right: OutsidePages) =>
  left.error === right.error &&
  left.loading === right.loading &&
  left.pages.length === right.pages.length &&
  left.pages.every((page, index) => page === right.pages[index]);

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

/** The address that asks a page for its content alone, drawn in this app's look. */
export function pageAddress(url: string, { appearance, theme }: PageLook): string {
  const [address = url, ...fragment] = url.split("#");
  const query = `shell=none&appearance=${appearance}&theme=${encodeURIComponent(JSON.stringify(theme))}`;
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
