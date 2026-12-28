import { useAtom, useAtomValue } from "@effect/atom-react";
import { pagePlace, threadForPageLink } from "@t3tools/client-runtime/state/fork-pages";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { SidebarInset } from "../../components/ui/sidebar";
import { isElectron } from "../../env";
import { effectiveShortcutsForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { PageIframe, PageWebview } from "./PageFrame";
import { pageLoadsAtom, pagesAtom, pageThreadEnvironmentsAtom } from "./pagesState";

/** Keeps the page clear of the sidebar button and the window's own controls, where there are any. */
function ControlsStrip() {
  return (
    <div className="drag-region hidden bg-background h-(--workspace-topbar-height) shrink-0 max-md:block wco:block [[data-sidebar-state=collapsed]_&]:block" />
  );
}

/** Fork: one of the user's own web apps, over the whole main area (FORK.md "Outside pages"). */
export function OutsidePage(props: {
  readonly pageId: string;
  /** A place in the page that a link led to. */
  readonly at: string | undefined;
}) {
  const { pageId, at } = props;
  const gt = useGT();
  const { pages, error, loading } = useAtomValue(pagesAtom);
  const page = pages.find(({ id }) => id === pageId);
  const url = page && pagePlace(page, at);
  const [loads, setLoads] = useAtom(pageLoadsAtom);
  const [failedLoad, setFailedLoad] = useState<string | null>(null);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const environmentIds = useAtomValue(pageThreadEnvironmentsAtom);
  const navigate = useNavigate();
  const frameKey = page ? `${loads} ${page.id} ${url}` : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop's main process decides which links stay in the window, and hears a page's keys
  useEffect(() => {
    void window.desktopBridge?.setOutsidePages?.({
      origins: pages.map(({ url }) => new URL(url).origin),
      environmentIds,
      backShortcuts: effectiveShortcutsForCommand(keybindings, "navigation.back"),
    });
  }, [environmentIds, keybindings, pages]);
  const openThreadLink = useEffectEvent((href: string) => {
    const thread = threadForPageLink(environmentIds, href);
    if (thread) void navigate({ to: "/$environmentId/$threadId", params: thread });
    else void window.desktopBridge?.openExternal(href);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop's main process catches a page's links and hands on those to a thread
  useEffect(
    () => window.desktopBridge?.onOutsidePageThreadLink?.((href) => openThreadLink(href)),
    [],
  );

  const Frame = isElectron ? PageWebview : PageIframe;
  const problem = page
    ? failedLoad === frameKey
      ? gt`${{ page: page.label }} could not be loaded.`
      : null
    : loading
      ? null
      : (error ?? gt`None of your machines has this page.`);
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-none">
      <ControlsStrip />
      {/* A page has the theme's plain background; the app's grain beside it would show a seam. */}
      <div className="relative flex min-h-0 flex-1 flex-col bg-background">
        {problem !== null ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{problem}</EmptyTitle>
            </EmptyHeader>
            {page ? (
              <EmptyContent>
                <Button variant="outline" onClick={() => setLoads((count) => count + 1)}>
                  <T>Try again</T>
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        ) : page && url ? (
          <Frame
            key={frameKey}
            url={url}
            label={page.label}
            onFailed={() => setFailedLoad(frameKey)}
          />
        ) : null}
      </div>
    </SidebarInset>
  );
}
