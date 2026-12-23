import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useMatches, useNavigate } from "@tanstack/react-router";

import { SidebarMenuButton, useSidebarMobile } from "../../components/ui/sidebar";
import { PageIcon } from "./PageIcon";
import { pageLoadsAtom, pagesAtom } from "./pagesState";

/** Fork: a row for each of the user's own web apps (FORK.md "Outside pages"). */
export function SidebarPages() {
  const { pages } = useAtomValue(pagesAtom);
  const loadAgain = useAtomSet(pageLoadsAtom);
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const openId = useMatches({
    select: (matches) => matches.find((match) => match.routeId === "/_chat/pages/$pageId")?.params,
  })?.pageId;
  return pages.map(({ id, icon, label }) => (
    <SidebarMenuButton
      key={id}
      isActive={id === openId}
      data-sidebar-row={`page:${id}`}
      onClick={() => {
        if (isMobile) setOpenMobile(false);
        // A page hides its own way back, so the row of the open one is the way to its start.
        if (id === openId) loadAgain((loads) => loads + 1);
        else void navigate({ to: "/pages/$pageId", params: { pageId: id } });
      }}
    >
      <PageIcon name={icon} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </SidebarMenuButton>
  ));
}
