import { RegistryContext, useAtomMount } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { pageForLink } from "@t3tools/client-runtime/state/fork-pages";
import { use } from "react";

import { pagesAtom } from "./pagesState";

/**
 * Fork: opens a link to one of the user's own web apps in this app (FORK.md "Outside pages"), and
 * says whether it did.
 */
export function useOpenPageLink(): (url: string) => boolean {
  const registry = use(RegistryContext);
  const navigation = useNavigation();
  useAtomMount(pagesAtom);
  return (url) => {
    const link = pageForLink(registry.get(pagesAtom).pages, url);
    if (link === null) return false;
    navigation.navigate("OutsidePage", link);
    return true;
  };
}
