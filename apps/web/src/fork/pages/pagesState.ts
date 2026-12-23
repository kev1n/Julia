import { createForkPagesAtom } from "@t3tools/client-runtime/state/fork-pages";

import { connectionAtomRuntime } from "../../connection/runtime";
import { environmentSummaries } from "../../state/presentation";

/** Fork: the user's own web apps, of every machine (FORK.md "Outside pages"). */
export const pagesAtom = createForkPagesAtom(
  connectionAtomRuntime,
  environmentSummaries.environmentIdsAtom,
);
