import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  cardsAddress,
  discordSendAddress,
  pageForLink,
  threadForPageLink,
} from "@t3tools/client-runtime/state/fork-pages";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

import { effectiveShortcutsForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { pagesAtom, pageThreadEnvironmentsAtom, sideThreadAtom } from "./pagesState";

/**
 * Fork: mounted once, whichever pages and cards are open: tells the desktop's main process about the
 * user's pages, and opens the links it catches in them (FORK.md "Outside pages").
 */
export function DesktopPageLinks() {
  const { pages } = useAtomValue(pagesAtom);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const environmentIds = useAtomValue(pageThreadEnvironmentsAtom);
  const navigate = useNavigate();
  const router = useRouter();
  const showBeside = useAtomSet(sideThreadAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop's main process decides which links stay in the window, and hears a page's keys
  useEffect(() => {
    void window.desktopBridge?.setOutsidePages?.({
      origins: pages.map(({ url }) => new URL(url).origin),
      cards: pages.map(cardsAddress).filter((address) => address !== null),
      discordSends: pages.map(discordSendAddress).filter((address) => address !== null),
      environmentIds,
      backShortcuts: effectiveShortcutsForCommand(keybindings, "navigation.back"),
    });
  }, [environmentIds, keybindings, pages]);
  const openLink = useEffectEvent((href: string) => {
    const thread = threadForPageLink(environmentIds, href);
    const { pageId }: { readonly pageId?: string } = router.state.matches.at(-1)?.params ?? {};
    const place = thread ? null : pageForLink(pages, href);
    // Also from a card in the chat beside the page: the page stays.
    if (thread && pageId !== undefined) showBeside({ pageId, href });
    else if (thread) void navigate({ to: "/$environmentId/$threadId", params: thread });
    else if (place)
      void navigate({
        to: "/pages/$pageId",
        params: { pageId: place.pageId },
        search: { at: place.at },
      });
    else void window.desktopBridge?.openExternal(href);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop's main process catches a page's links and hands on those that open in the app
  useEffect(() => window.desktopBridge?.onOutsidePageThreadLink?.((href) => openLink(href)), []);
  return null;
}
