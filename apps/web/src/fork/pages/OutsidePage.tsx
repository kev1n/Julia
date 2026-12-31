import { useAtom, useAtomValue } from "@effect/atom-react";
import { pagePlace } from "@t3tools/client-runtime/state/fork-pages";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { SidebarInset } from "../../components/ui/sidebar";
import { isElectron } from "../../env";
import { PageIframe, PageWebview } from "./PageFrame";
import { PageSideThread } from "./PageSideThread";
import { pageLoadsAtom, pagesAtom, sideThreadAtom } from "./pagesState";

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
  const [side, setSide] = useAtom(sideThreadAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page left behind starts anew when the user returns, so its chat goes with it
  useEffect(() => () => setSide(null), [setSide]);
  const [failedLoad, setFailedLoad] = useState<string | null>(null);
  const frameKey = page ? `${loads} ${page.id} ${url}` : null;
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
      <div className="relative flex min-h-0 flex-1">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background">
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
              sendsDiscord={page.discordSend !== undefined}
              onFailed={() => setFailedLoad(frameKey)}
              onThread={(href) =>
                setSide((open) => (open?.pageId === page.id ? { ...open, href } : open))
              }
            />
          ) : null}
        </div>
        {side !== null && side.pageId === pageId ? (
          <PageSideThread href={side.href} onClose={() => setSide(null)} />
        ) : null}
      </div>
    </SidebarInset>
  );
}
