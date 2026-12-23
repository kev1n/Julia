import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { SidebarInset } from "../../components/ui/sidebar";
import { isElectron } from "../../env";
import { PageIframe, PageWebview } from "./PageFrame";
import { pagesAtom } from "./pagesState";

/** Keeps the page clear of the sidebar button and the window's own controls, where there are any. */
function ControlsStrip() {
  return (
    <div className="drag-region hidden bg-background h-(--workspace-topbar-height) shrink-0 max-md:block wco:block [[data-sidebar-state=collapsed]_&]:block" />
  );
}

/** Fork: one of the user's own web apps, over the whole main area (FORK.md "Outside pages"). */
export function OutsidePage({ pageId }: { readonly pageId: string }) {
  const gt = useGT();
  const { pages, error, loading } = useAtomValue(pagesAtom);
  const page = pages.find(({ id }) => id === pageId);
  const [attempt, setAttempt] = useState(0);
  const [failedAttempt, setFailedAttempt] = useState<string | null>(null);
  const frameKey = page ? `${attempt} ${page.id} ${page.url}` : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop's main process decides which links stay in the window
  useEffect(() => {
    void window.desktopBridge?.setOutsidePageOrigins?.(pages.map(({ url }) => new URL(url).origin));
  }, [pages]);

  const Frame = isElectron ? PageWebview : PageIframe;
  const problem = page
    ? failedAttempt === frameKey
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
                <Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>
                  <T>Try again</T>
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        ) : page ? (
          <Frame
            key={frameKey}
            url={page.url}
            label={page.label}
            onFailed={() => setFailedAttempt(frameKey)}
          />
        ) : null}
      </div>
    </SidebarInset>
  );
}
