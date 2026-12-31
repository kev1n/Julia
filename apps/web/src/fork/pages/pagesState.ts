import { createForkPagesAtom } from "@t3tools/client-runtime/state/fork-pages";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";
import { environmentSummaries } from "../../state/presentation";

/** Fork: the user's own web apps, of every machine (FORK.md "Outside pages"). */
export const pagesAtom = createForkPagesAtom(
  connectionAtomRuntime,
  environmentSummaries.environmentIdsAtom,
);

/** Fork: the machines whose threads a page's link opens in the app. */
export const pageThreadEnvironmentsAtom = environmentSummaries.environmentIdsAtom;

/**
 * The thread that stands beside a page: the one whose link was clicked there, and from then on the
 * one that belongs to what the page shows. `href` is its web address, empty while there is none.
 */
export const sideThreadAtom = Atom.make<{ readonly pageId: string; readonly href: string } | null>(
  null,
);

/** Counts the loads of the open page from its own address; raising it starts a new one. */
export const pageLoadsAtom = Atom.make(0);
