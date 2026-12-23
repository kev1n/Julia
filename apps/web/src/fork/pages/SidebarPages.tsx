import { useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useMatches, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { SidebarMenuButton, useSidebarMobile } from "../../components/ui/sidebar";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { readLocalApi } from "../../localApi";
import { PageIcon } from "./PageIcon";
import { pagesAtom } from "./pagesState";

/** Fork: a row for each pinned page, and More with the others (FORK.md "Outside pages"). */
export function SidebarPages() {
  const gt = useGT();
  const { pages } = useAtomValue(pagesAtom);
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const openId = useMatches({
    select: (matches) => matches.find((match) => match.routeId === "/_chat/pages/$pageId")?.params,
  })?.pageId;
  const pinned = pages.filter((page) => page.pinned);
  const others = pages.filter((page) => !page.pinned);

  const open = (pageId: string) => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/pages/$pageId", params: { pageId } });
  };
  const openMore = (event: ReactMouseEvent<HTMLElement>) => {
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    const source = contextMenuSourceOf(event);
    void (async () => {
      const clicked = await settlePromise(
        async () =>
          (await readLocalApi()?.contextMenu.show(
            others.map(({ id, label }) => ({ id, label })),
            { x: left, y: bottom + 4 },
            source,
          )) ?? null,
      );
      if (clicked._tag === "Success" && clicked.value !== null) open(clicked.value);
    })();
  };

  return (
    <>
      {pinned.map(({ id, icon, label }) => (
        <SidebarMenuButton
          key={id}
          isActive={id === openId}
          data-sidebar-row={`page:${id}`}
          onClick={() => open(id)}
        >
          <PageIcon name={icon} />
          <span className="min-w-0 flex-1 truncate">{label}</span>
        </SidebarMenuButton>
      ))}
      {others.length > 0 ? (
        <SidebarMenuButton
          isActive={others.some(({ id }) => id === openId)}
          aria-haspopup="menu"
          data-sidebar-row="more-pages"
          onClick={openMore}
        >
          <EllipsisIcon />
          <span className="min-w-0 flex-1">{gt({ context: "more pages" })`More`}</span>
        </SidebarMenuButton>
      ) : null}
    </>
  );
}
