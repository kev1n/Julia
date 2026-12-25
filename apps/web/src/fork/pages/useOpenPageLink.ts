import { RegistryContext, useAtomMount } from "@effect/atom-react";
import { pageForLink } from "@t3tools/client-runtime/state/fork-pages";
import { useNavigate } from "@tanstack/react-router";
import { type MouseEvent, use } from "react";

import { pagesAtom } from "./pagesState";

/**
 * Fork: opens a link to one of the user's own web apps in this app (FORK.md "Outside pages"), and
 * says whether it did. A click with a key held goes to the browser, as for any link.
 */
export function useOpenPageLink(): (event: MouseEvent, href: string) => boolean {
  const registry = use(RegistryContext);
  const navigate = useNavigate();
  useAtomMount(pagesAtom);
  return (event, href) => {
    if (event.defaultPrevented) return false;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
    const link = pageForLink(registry.get(pagesAtom).pages, href);
    if (link === null) return false;
    event.preventDefault();
    event.stopPropagation();
    const { pageId, at } = link;
    void navigate({ to: "/pages/$pageId", params: { pageId }, search: { at } });
    return true;
  };
}
