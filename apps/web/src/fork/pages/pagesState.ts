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

/** Counts the loads of the open page from its own address; raising it starts a new one. */
export const pageLoadsAtom = Atom.make(0);
